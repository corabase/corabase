/**
 * Where `cora migrate supabase` reads from: a live database, or a
 * `supabase/migrations` folder loaded into a Postgres that exists only in this
 * process.
 *
 * The live database is only ever read: one `REPEATABLE READ, READ ONLY`
 * transaction, rolled back, holding nothing but `SELECT`s.
 */
import fs from "node:fs";
import path from "node:path";

import type { SupabaseCatalogue } from "@corabase/server-postgres/supabase";
import { readSupabaseConfig, type SupabaseConfig } from "./config-toml";

/** A source that could not be read, said in words the command prints as they are. */
export class SupabaseSourceError extends Error {
    constructor(message: string, readonly hint?: string) {
        super(message);
        this.name = "SupabaseSourceError";
    }
}

/** What was read, and from where. */
export interface SupabaseSource {
    catalogue: SupabaseCatalogue;
    /** For the report: the host, or the folder. Never the credentials. */
    label: string;
    kind: "database" | "migrations";
    /** `[api] schemas` of the folder's `config.toml`. */
    exposedSchemas?: string[];
    /** The folder's edge functions. */
    edgeFunctions: string[];
}

const CONNECT_TIMEOUT_MS = 15_000;
const QUERY_TIMEOUT_MS = 60_000;

const isUrl = (source: string): boolean => /^postgres(?:ql)?:\/\//i.test(source);

/** libpq's other form, `host=… password=…`. */
const isKeywordString = (source: string): boolean => /(?:^|\s)(?:host|hostaddr|dbname|user|password|service)\s*=/i.test(source) && !fs.existsSync(source);

/** Read a source: a connection string, a `supabase` folder, or its `migrations`. */
export async function readSupabaseSource(source: string): Promise<SupabaseSource> {
    if (isUrl(source)) return readDatabase(source);
    if (isKeywordString(source)) {
        throw new SupabaseSourceError("The connection string is a list of keywords, and this command takes a URL.", "Write it as postgresql://user:password@host:5432/database.");
    }
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(source)) {
        throw new SupabaseSourceError(`${source.slice(0, source.indexOf(":"))}:// is not a database this reads.`, "A connection string starts with postgresql://.");
    }
    return readFolder(path.resolve(source));
}

/** Whether the connection stays on this machine: loopback, or a socket. */
function isLocal(url: URL): boolean {
    const host = (url.searchParams.get("host") ?? url.searchParams.get("hostaddr") ?? url.hostname).replace(/^\[(.+)\]$/, "$1");
    return host === "" || host.startsWith("/") || host === "localhost" || host === "::1" || /^127(?:\.\d{1,3}){3}$/.test(host);
}

/**
 * How to connect: encrypted to any other machine, unless the URL says
 * `sslmode=disable`. Supabase signs its certificates itself, so one is checked
 * only when the URL asks (`verify-full`, with `sslrootcert`), which
 * node-postgres reads itself.
 */
export function connectionFor(connectionString: string): { connectionString: string; ssl?: false | { rejectUnauthorized: false } } {
    const url = new URL(connectionString);
    const mode = url.searchParams.get("sslmode")?.toLowerCase() ?? { "false": "disable", "0": "disable", "true": "require", "1": "require" }[url.searchParams.get("ssl") ?? ""];
    if (mode === "verify-ca" || mode === "verify-full" || (mode === undefined && isLocal(url))) return { connectionString };
    // node-postgres lets the URL's own parameter override the option.
    url.searchParams.delete("sslmode");
    url.searchParams.delete("ssl");
    return { connectionString: url.toString(), ssl: mode === "disable" ? false : { rejectUnauthorized: false } };
}

async function readDatabase(connectionString: string): Promise<SupabaseSource> {
    let host: string;
    try {
        host = new URL(connectionString).hostname;
    } catch {
        throw new SupabaseSourceError("The connection string is not a valid URL.", "Percent-encode special characters in the password: @ is %40, # is %23.");
    }
    const { readSupabaseCatalogue } = await import("@corabase/server-postgres/supabase");
    const { Client } = await import("pg");
    const client = new Client({ ...connectionFor(connectionString), connectionTimeoutMillis: CONNECT_TIMEOUT_MS, query_timeout: QUERY_TIMEOUT_MS });
    client.on("error", () => undefined);
    try {
        await client.connect();
    } catch (error) {
        if (/does not support SSL/i.test(messageOf(error))) {
            throw new SupabaseSourceError(`${host} takes no encrypted connection.`,
                "Add ?sslmode=disable to the connection string to connect without encryption. The password and everything read then cross the network in the clear.");
        }
        throw new SupabaseSourceError(`Could not connect to ${host}: ${messageOf(error)}`,
            "Use the connection string from the Supabase dashboard (Connect), as the postgres role. The direct one needs IPv6; the session pooler does not.");
    }
    try {
        // Says so to the server, which then refuses any write whatever is sent.
        await client.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
        // Decides which names Postgres prints without a schema.
        await client.query("SET LOCAL search_path = public");
        return { catalogue: await readSupabaseCatalogue(client), label: host, kind: "database", edgeFunctions: [] };
    } catch (error) {
        throw error instanceof SupabaseSourceError ? error : new SupabaseSourceError(`Could not read ${host}: ${messageOf(error)}`);
    } finally {
        await client.query("ROLLBACK").catch(() => undefined);
        await client.end().catch(() => undefined);
    }
}

const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error);

/** Extensions a migration may enable that PGlite ships, and the module of each. */
const LOADABLE_EXTENSIONS: ReadonlyMap<string, { module: string; name: string }> = new Map([
    ["vector", { module: "@electric-sql/pglite-pgvector", name: "vector" }],
    ...["btree_gin", "btree_gist", "citext", "cube", "earthdistance", "fuzzystrmatch", "hstore", "intarray", "isn", "ltree",
        "moddatetime", "pg_trgm", "pgcrypto", "seg", "tablefunc", "unaccent"]
        .map((name): [string, { module: string; name: string }] => [name, { module: `@electric-sql/pglite/contrib/${name}`, name }]),
    ["uuid-ossp", { module: "@electric-sql/pglite/contrib/uuid_ossp", name: "uuid_ossp" }]
]);

/** Extensions every Supabase project starts with, in the `extensions` schema. */
const PREINSTALLED: readonly string[] = ["uuid-ossp", "pgcrypto"];

interface Folder {
    root: string;
    migrations: string;
}

/** `supabase/`, `supabase/migrations` or the project that holds them. */
function findFolder(given: string): Folder {
    if (!fs.existsSync(given)) throw new SupabaseSourceError(`${given} does not exist.`, "Pass a connection string, or a supabase/ or supabase/migrations folder.");
    const candidates: Folder[] = [
        { root: given, migrations: path.join(given, "migrations") },
        { root: path.join(given, "supabase"), migrations: path.join(given, "supabase", "migrations") },
        // Last: supabase/ itself holds a seed.sql, which is not a migration.
        { root: path.dirname(given), migrations: given }
    ];
    const found = candidates.find(candidate => sqlFiles(candidate.migrations).length > 0);
    if (!found) {
        throw new SupabaseSourceError(`No .sql migrations in ${given}.`,
            "Pass the supabase/migrations folder. A project with none keeps its schema only in the database: run `supabase db pull`, or pass the connection string.");
    }
    return found;
}

function sqlFiles(dir: string): string[] {
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return [];
    return fs.readdirSync(dir).filter(name => name.endsWith(".sql") && fs.statSync(path.join(dir, name)).isFile()).sort();
}

/** The line and the text at a 1-based character offset. */
function lineAt(sql: string, position: number): { line: number; text: string } {
    const before = [...sql].slice(0, Math.max(0, position - 1)).join("");
    const line = before.split("\n").length;
    return { line, text: (sql.split("\n")[line - 1] ?? "").trim() };
}

async function readFolder(given: string): Promise<SupabaseSource> {
    const { root, migrations } = findFolder(given);
    const { readSupabaseCatalogue, prepareSupabaseMigration, supabaseBaseSql, SUPABASE_SESSION_SQL } = await import("@corabase/server-postgres/supabase");
    const configFile = path.join(root, "config.toml");
    const config: SupabaseConfig = fs.existsSync(configFile)
        ? readSupabaseConfig(fs.readFileSync(configFile, "utf8")) : { exposeNewTables: true, buckets: [] };

    const available = new Set(LOADABLE_EXTENSIONS.keys());
    const files = sqlFiles(migrations).map(name => {
        const sql = fs.readFileSync(path.join(migrations, name), "utf8").replace(/^\uFEFF/, "");
        return { name, sql, prepared: prepareSupabaseMigration(sql, available) };
    });
    const wanted = new Set([...PREINSTALLED, ...files.flatMap(file => file.prepared.enabled)]);
    const missing = [...new Set(files.flatMap(file => file.prepared.missing))];

    const { PGlite } = await import("@electric-sql/pglite").catch((error: unknown) => {
        throw new SupabaseSourceError(`Loading a migrations folder needs @electric-sql/pglite, which is not installed: ${messageOf(error)}`,
            "It is an optional dependency of @corabase/cli: reinstall it, or pass the database's connection string instead.");
    });
    const db = await PGlite.create({ extensions: await loadBundles(wanted) });
    try {
        await db.exec(supabaseBaseSql({ exposeNewTables: config.exposeNewTables }));
        for (const extension of PREINSTALLED) await db.exec(`CREATE EXTENSION IF NOT EXISTS "${extension}" WITH SCHEMA extensions`);
        for (const file of files) {
            await db.exec(SUPABASE_SESSION_SQL);
            try {
                await db.exec(file.prepared.sql);
            } catch (error) {
                throw migrationError(path.join(migrations, file.name), file.sql, error, missing);
            }
        }
        for (const bucket of config.buckets) {
            await db.query(
                "INSERT INTO storage.buckets (id, name, public, allowed_mime_types) VALUES ($1, $1, $2, $3) ON CONFLICT (id) DO NOTHING",
                [bucket.id, bucket.public, bucket.allowedMimeTypes]);
        }
        await db.exec("RESET ALL; SET search_path = public");
        const catalogue = await readSupabaseCatalogue({
            query: async <R>(text: string, values?: unknown[]) => ({ rows: (await db.query<R>(text, values)).rows })
        });
        const functionsDir = path.join(root, "functions");
        return {
            // An empty auth.users or storage.objects is this copy's, not the project's.
            catalogue: { ...catalogue, users: null, accountExceptions: null, buckets: catalogue.buckets.map(bucket => ({ ...bucket, publicKeys: null })), extensions: [...catalogue.extensions, ...missing.map(name => ({ name, schema: "extensions" }))] },
            label: path.relative(process.cwd(), migrations) || ".",
            kind: "migrations",
            ...(config.exposedSchemas ? { exposedSchemas: config.exposedSchemas } : {}),
            edgeFunctions: fs.existsSync(functionsDir)
                ? fs.readdirSync(functionsDir, { withFileTypes: true }).filter(entry => entry.isDirectory() && !entry.name.startsWith("_") && !entry.name.startsWith(".")).map(entry => entry.name).sort()
                : []
        };
    } finally {
        await db.close();
    }
}

async function loadBundles(names: ReadonlySet<string>): Promise<Record<string, import("@electric-sql/pglite").Extension>> {
    const bundles: Record<string, import("@electric-sql/pglite").Extension> = {};
    for (const name of names) {
        const source = LOADABLE_EXTENSIONS.get(name);
        if (!source) continue;
        const module: unknown = await import(source.module);
        const bundle: unknown = typeof module === "object" && module !== null ? Reflect.get(module, source.name) : undefined;
        if (!isExtension(bundle)) throw new SupabaseSourceError(`${source.module} does not hold the ${name} extension this release expects.`, "Pass the database's connection string instead.");
        bundles[source.name] = bundle;
    }
    return bundles;
}

const isExtension = (value: unknown): value is import("@electric-sql/pglite").Extension =>
    typeof value === "object" && value !== null && "name" in value && "setup" in value;

function migrationError(file: string, sql: string, error: unknown, missing: readonly string[]): SupabaseSourceError {
    const position = typeof error === "object" && error !== null ? Number(Reflect.get(error, "position")) : Number.NaN;
    const where = Number.isFinite(position) && position > 0 ? lineAt(sql, position) : undefined;
    return new SupabaseSourceError(
        `${path.relative(process.cwd(), file)}${where ? `:${where.line}` : ""} did not run: ${messageOf(error)}${where?.text ? `\n    ${where.text.slice(0, 160)}` : ""}`,
        `The folder is loaded into a Postgres in this process${missing.length > 0 ? `, which does not have ${missing.join(", ")}` : ""}. If the project's own database has this schema, pass its connection string instead.`
    );
}
