/**
 * Supabase Storage as Corabase's: buckets as `bucket(…)` declarations, and the
 * `storage.objects` policies as a `storageAuthorize` hook.
 *
 * Object storage has no row-level security here, so a policy is only carried
 * when it is one of the two shapes the hook can state exactly: a whole bucket,
 * or the folder named after the caller. Everything else is refused to
 * everybody but an administrator, and reported.
 */
import { API_ROLES, type ApiRole, type SourceBucket, type SupabaseCatalogue } from "./catalogue";
import { normalizeSql, quoteName, stripParens, tokenizeSql } from "./sql-tokens";

/** Who a bucket operation is for, besides an administrator. */
export type StorageGrant = "signed-in" | "own-folder";

/** What a Supabase policy grants on a bucket's objects. */
type ObjectCommand = "select" | "insert" | "update" | "delete";
const OBJECT_COMMANDS: readonly ObjectCommand[] = ["select", "insert", "update", "delete"];

export interface BucketPlan {
    bucket: SourceBucket;
    /** The key `backend/resources.ts` declares it under. */
    key: string;
    /** What it exports. */
    identifier: string;
    read?: StorageGrant;
    /** Apart from `read`: a public bucket's files are readable by URL, and not listed. */
    list?: StorageGrant;
    write?: StorageGrant;
    delete?: StorageGrant;
    /** What the bucket's policies granted that the hook does not. */
    notes: string[];
}

export interface StoragePlan {
    buckets: BucketPlan[];
    /** Policies on `storage.*` that are not carried, each with why. */
    untranslated: { name: string; original: string; why: string }[];
    translated: string[];
}

const CALLER = String.raw`(?:\( select auth \. uid \( \)(?: as uid)? \)|auth \. uid \( \))`;
const FOLDER = String.raw`\( storage \. foldername \( (?:objects \. )?name \) \) \[ 1 \]`;
const CALLER_TEXT = String.raw`(?:\( ${CALLER} \) : : text|${CALLER} : : text)`;
const BUCKET_TERM = /^(?:objects \. )?bucket_id = '((?:[^']|'')*)'(?: : : text)?$/;
const OWN_FOLDER_TERM = new RegExp(`^(?:${CALLER_TEXT} = ${FOLDER}|${FOLDER} = ${CALLER_TEXT})$`);
const SIGNED_IN_TERM = new RegExp(String.raw`^(?:auth \. role \( \) = 'authenticated'(?: : : text)?|\( select auth \. role \( \)(?: as role)? \) = 'authenticated'(?: : : text)?|${CALLER} is not null)$`);

/** The terms of a conjunction, each without its own parentheses. */
function conjuncts(sql: string): string[] {
    const text = stripParens(sql);
    const parts: string[] = [];
    let depth = 0;
    let current = "";
    for (const token of tokenizeSql(text)) {
        if (token.text === "(" || token.text === "[") depth++;
        if (token.text === ")" || token.text === "]") depth--;
        if (depth === 0 && token.kind === "name" && token.name === "and" && !token.text.startsWith("\"")) {
            parts.push(current);
            current = "";
            continue;
        }
        current += token.text;
    }
    parts.push(current);
    return parts.length === 1 ? parts : parts.flatMap(conjuncts);
}

/** The bucket and the grant one clause states, or `undefined` when it says anything else. */
function readClause(sql: string): { bucket: string; grant: StorageGrant; signedInOnly: boolean } | undefined {
    let bucket: string | undefined;
    let grant: StorageGrant = "signed-in";
    let signedInOnly = false;
    for (const term of conjuncts(sql)) {
        const text = normalizeSql(stripParens(term));
        const named = BUCKET_TERM.exec(text);
        if (named && bucket === undefined) bucket = named[1].replace(/''/g, "'");
        else if (OWN_FOLDER_TERM.test(text)) grant = "own-folder";
        else if (SIGNED_IN_TERM.test(text)) signedInOnly = true;
        else return undefined;
    }
    return bucket === undefined ? undefined : { bucket, grant, signedInOnly };
}

/** `My Bucket` → `my-bucket`: the resource key, which is also the tail of the variables that bind it. */
const keyOf = (id: string): string => id.toLowerCase().replace(/[^a-z0-9_]+/g, "-").replace(/^-+|-+$/g, "") || "bucket";
const identifierOf = (key: string): string => {
    const name = key.replace(/[-_]+(\w)/g, (_match, letter: string) => letter.toUpperCase()).replace(/[-_]+$/g, "");
    return /^[a-z]/.test(name) && !["main", "database", "bucket"].includes(name) ? name : `bucket${name.charAt(0).toUpperCase()}${name.slice(1)}`;
};

/** The wider of two grants on one operation: permissive policies add up. */
const widest = (a: StorageGrant | undefined, b: StorageGrant): StorageGrant => a === "signed-in" || b === "signed-in" ? "signed-in" : b;
/** The narrower of two grants an operation needs both of; `undefined` when either is missing. */
const both = (a: StorageGrant | undefined, b: StorageGrant | undefined): StorageGrant | undefined =>
    a === undefined || b === undefined ? undefined : a === "own-folder" || b === "own-folder" ? "own-folder" : "signed-in";

const limitsOf = (bucket: SourceBucket): string[] => [
    ...(bucket.fileSizeLimit !== null ? [`files of up to ${bucket.fileSizeLimit} bytes`] : []),
    ...(bucket.allowedMimeTypes ? [`only ${bucket.allowedMimeTypes.join(", ")}`] : [])
];

/** The server opens `public/` in every bucket, before it asks the hook. */
function publicKeysWarning({ publicKeys }: SourceBucket): string {
    const rule = "a file whose key starts with public/ is served to anyone here, signed in or not, whatever its bucket";
    const files = publicKeys === 1 ? "1 file has such a key" : `${publicKeys} files have such keys`;
    return `it was private, and ${rule}. ` + (publicKeys === null ? "Check its files for such keys before copying them, and copy those to another folder"
        : publicKeys > 0 ? `${files} in this bucket: copy ${publicKeys === 1 ? "it" : "them"} to another folder, or ${publicKeys === 1 ? "it becomes" : "they become"} public`
            : "None of its files has such a key today; check again before copying them") + ". The hook refuses new uploads there";
}

/** Plan the buckets and what the hook grants on each. */
export function planStorage(catalogue: SupabaseCatalogue): StoragePlan {
    const keys = new Set<string>();
    const plans = new Map<string, BucketPlan>();
    const granted = new Map<string, Partial<Record<ObjectCommand, StorageGrant>>>();
    for (const bucket of catalogue.buckets) {
        const base = keyOf(bucket.id);
        let key = base;
        // `a-b` and `a_b` would be bound by the same variable.
        for (let i = 2; keys.has(key.replace(/-/g, "_")); i++) key = `${base}-${i}`;
        keys.add(key.replace(/-/g, "_"));
        plans.set(bucket.id, { bucket, key, identifier: identifierOf(key), notes: [] });
        granted.set(bucket.id, {});
    }

    const untranslated: StoragePlan["untranslated"] = [];
    const translated: string[] = [];
    let restricted = false;
    for (const row of catalogue.storagePolicies) {
        const original = `CREATE POLICY ${quoteName(row.name)} ON storage.${quoteName(row.table)}${row.permissive ? "" : " AS RESTRICTIVE"} FOR ${row.cmd} ` +
            `TO ${row.roles.join(", ")}${row.qual !== null ? ` USING (${row.qual})` : ""}${row.withCheck !== null ? ` WITH CHECK (${row.withCheck})` : ""};`;
        const leave = (why: string): void => { untranslated.push({ name: row.name, original, why }); };
        const reached = API_ROLES.filter((role: ApiRole) => row.roles.some(name => catalogue.roleMembers.get(name)?.includes(role)));
        if (row.table !== "objects") {
            leave(`it is on storage.${row.table}, and only files have rules here`);
            continue;
        }
        if (row.qual === null && row.withCheck === null) {
            leave(`it has neither a USING nor a WITH CHECK clause, so it ${row.permissive ? "admitted nobody" : "restricted nothing"}`);
            continue;
        }
        if (!row.permissive) {
            restricted = true;
            leave("it is restrictive, so no rule on a file can be stated without it");
            continue;
        }
        if (!reached.includes("authenticated")) {
            leave(reached.length === 0 ? "no API request runs as its roles" : "it is for signed-out visitors, who only reach keys that start with public/");
            continue;
        }
        const clauses = [row.qual, row.withCheck].filter((clause): clause is string => clause !== null).map(readClause);
        const [first] = clauses;
        if (!first || clauses.some(clause => clause === undefined || clause.bucket !== first.bucket)) {
            leave("it tests something other than the bucket and a folder named after the caller");
            continue;
        }
        const grants = granted.get(first.bucket);
        const plan = plans.get(first.bucket);
        if (!grants || !plan) {
            leave(`it names the bucket "${first.bucket}", which does not exist in the source`);
            continue;
        }
        const grant: StorageGrant = clauses.some(clause => clause?.grant === "own-folder") ? "own-folder" : "signed-in";
        const cmd = row.cmd.toLowerCase();
        // Without a USING it shows no file to read, replace or delete.
        const covered = OBJECT_COMMANDS.filter(command => (cmd === "all" || cmd === command) && (command === "insert" || row.qual !== null));
        if (covered.length === 0) {
            leave("it has no USING clause, so it admitted nobody");
            continue;
        }
        for (const command of covered) grants[command] = widest(grants[command], grant);
        if (reached.includes("anon") && grant === "signed-in" && !clauses.every(clause => clause?.signedInOnly)) {
            plan.notes.push(`"${row.name}" also let signed-out visitors in; only keys that start with public/ are open to them here`);
        }
        translated.push(row.name);
    }

    for (const [id, plan] of plans) {
        const grants = granted.get(id) ?? {};
        if (!plan.bucket.public) plan.notes.push(publicKeysWarning(plan.bucket));
        const limits = limitsOf(plan.bucket);
        if (limits.length > 0) plan.notes.push(`it took ${limits.join(", ")}, and a bucket here has no such limits: set them on the columns that upload to it`);
        if (restricted) {
            plan.notes.push("a restrictive policy on storage.objects was not translated, so only an administrator reaches this bucket");
            continue;
        }
        const read = plan.bucket.public ? "signed-in" : grants.select;
        const write = both(grants.insert, grants.update);
        const remove = both(grants.select, grants.delete);
        if (read) plan.read = read;
        if (grants.select) plan.list = grants.select;
        if (write) plan.write = write;
        if (remove) plan.delete = remove;
        if (grants.insert && !write) plan.notes.push("its policies allow uploading but not overwriting; one \"write\" covers both here, so uploads are closed");
        if (grants.delete && !remove) plan.notes.push("its policies allow deleting but not reading, which Supabase needs for a delete; deletes are closed");
        if (plan.bucket.public) plan.notes.push("it is public: anyone with a file's URL could read it. Here a signed-in user reads it, and a signed-out visitor only keys that start with public/");
    }
    return { buckets: [...plans.values()], untranslated, translated };
}

/** `backend/resources.ts`: the database with the extensions it needs, and the buckets. */
export function printResources(buckets: readonly BucketPlan[], extensions: readonly string[]): string {
    const lines = [
        "/**",
        ...(buckets.length > 0 ? [
            " * What this project needs from wherever it runs: its database, and the buckets",
            " * the Supabase project had. Each bucket is bound by its key, upper-cased:",
            ` * \`S3_BUCKET__${buckets[0].key.toUpperCase().replace(/-/g, "_")}\`. Unbound, it is a local directory in development.`
        ] : [" * What this project needs from wherever it runs: its database."]),
        " */",
        `import { ${buckets.length > 0 ? "bucket, " : ""}database } from "@corabase/types";`,
        "",
        "/** The project's database, bound from `DATABASE_URL`. */",
        `export const main = database(${extensions.length > 0 ? `{ extensions: [${extensions.map(name => JSON.stringify(name)).join(", ")}] }` : ""});`
    ];
    for (const plan of buckets) {
        const limits = limitsOf(plan.bucket);
        lines.push("", `/** Supabase's bucket ${JSON.stringify(plan.bucket.id).replace(/\*\//g, "")}${limits.length > 0 ? `. It took ${limits.join(", ")}: set those limits on the columns that upload to it` : ""}. */`.replace(/\.\. \*\/$/, ". */"));
        lines.push(`export const ${plan.identifier} = bucket(${JSON.stringify(plan.key)}, { engine: "s3" });`);
    }
    return `${lines.join("\n")}\n`;
}

/** `backend/storage.ts`: the hook. */
export function printStorageAuthorize(plan: StoragePlan): string {
    const rules = plan.buckets.map(bucket => {
        const grants = ([["read", bucket.read], ["list", bucket.list], ["write", bucket.write], ["delete", bucket.delete]] as const)
            .flatMap(([operation, grant]) => grant ? [`${operation}: ${JSON.stringify(grant)}`] : []);
        if (bucket.bucket.public && bucket.read) grants.unshift("public: true");
        return `    ${JSON.stringify(bucket.key)}: {${grants.length > 0 ? ` ${grants.join(", ")} ` : ""}}`;
    });
    return `${[
        "import type { StorageAuthorize } from \"@corabase/types\";",
        "",
        "/** Who an operation on a bucket is for: any signed-in user, or a user in the folder named after their id. */",
        "type Grant = \"signed-in\" | \"own-folder\";",
        "",
        "/**",
        " * What the Supabase project's storage policies granted, by bucket. What is not",
        " * listed is for administrators only.",
        " */",
        `const BUCKETS: Record<string, { public?: true; read?: Grant; list?: Grant; write?: Grant; delete?: Grant }> = {${rules.length > 0 ? `\n${rules.join(",\n")}\n` : ""}};`,
        "",
        "/**",
        " * Who may do what to files in storage. Storage is not under row-level",
        " * security: this hook is its whole authorization.",
        " */",
        "export const storageAuthorize: StorageAuthorize = ({ key, user, operation, storageId }) => {",
        "    const rules = storageId !== undefined && Object.hasOwn(BUCKETS, storageId) ? BUCKETS[storageId] : undefined;",
        "    // A public bucket: signed-out visitors read the keys under public/.",
        "    if (operation === \"read\" && rules?.public && key.startsWith(\"public/\")) return true;",
        "    // The server serves public/ to everyone, so a private bucket takes no file there.",
        "    if (operation === \"write\" && rules && !rules.public && key.startsWith(\"public/\")) return false;",
        "    if (!user) return false;",
        "    if (user.roles?.includes(\"admin\")) return true;",
        "    const grant = rules?.[operation];",
        "    if (grant === \"signed-in\") return true;",
        "    return grant === \"own-folder\" && key.startsWith(`${user.uid}/`);",
        "};"
    ].join("\n")}\n`;
}
