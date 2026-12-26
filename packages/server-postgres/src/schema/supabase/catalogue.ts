/**
 * What `cora migrate supabase` reads from the source database beyond what
 * introspection reads: grants to Supabase's roles, functions, triggers, views,
 * types, extensions, the realtime publication and storage.
 *
 * Only `SELECT`s, each scoped to the project's own schemas. Nothing here is
 * caught and turned into an empty list: a catalogue query that fails must fail
 * the migration, because "no policies were found" and "the policies could not
 * be read" would otherwise produce the same project.
 */
import type { SchemaMetadata } from "../introspect-db-logic";
import { readSchemaMetadata, type QueryableClient } from "../introspect-db-queries";

/** Schemas Supabase and Postgres own. Everything else in the database is the project's. */
export const MANAGED_SCHEMAS: ReadonlySet<string> = new Set([
    "auth", "storage", "extensions", "realtime", "_realtime", "vault", "graphql", "graphql_public", "pgbouncer",
    "pgsodium", "pgsodium_masks", "supabase_functions", "supabase_migrations", "net", "cron", "pgmq", "pgtle",
    "_analytics", "_supavisor", "information_schema", "pg_catalog", "pg_toast", "cora", "rebase"
]);

/** The two roles a Supabase API request runs as. */
export type ApiRole = "anon" | "authenticated";
export const API_ROLES: readonly ApiRole[] = ["anon", "authenticated"];

/** A table command an RLS policy covers. */
export type Command = "select" | "insert" | "update" | "delete";
export const COMMANDS: readonly Command[] = ["select", "insert", "update", "delete"];

/** What a role may do on a table by GRANT: the whole table, some columns only, or nothing. */
export type Grant = "table" | "columns" | "none";

export interface TableGrants {
    schema: string;
    table: string;
    /** By role and command. */
    grants: Record<ApiRole, Record<Command, Grant>>;
}

export interface SourceFunction {
    schema: string;
    name: string;
    /** `pg_get_function_identity_arguments`. */
    args: string;
    result: string;
    language: string;
    kind: "function" | "procedure" | "aggregate" | "window";
    securityDefiner: boolean;
    /** Its owner skips row-level security, as Supabase's `postgres` does. */
    ownerBypassesRls: boolean;
    /** `pg_get_functiondef`; `null` for an aggregate. */
    definition: string | null;
    /** Which API roles hold EXECUTE. */
    callableBy: ApiRole[];
}

export interface SourceTrigger {
    schema: string;
    table: string;
    name: string;
    /** `pg_get_triggerdef`. */
    definition: string;
    functionSchema: string;
    functionName: string;
    /** The commands that fire it. `truncate` is left out: the API has no truncate. */
    commands: Command[];
    /** When it fires: `replica` only while rows are replicated, `always` then too. */
    enabled: "origin" | "always" | "replica" | "disabled";
    /** The trigger's arguments, as text. */
    args: string[];
}

export interface SourceView {
    schema: string;
    name: string;
    materialized: boolean;
    /** `security_invoker`: its reader's own row-level security applies. */
    securityInvoker: boolean;
    definition: string;
}

export interface SourceType {
    schema: string;
    name: string;
    kind: "enum" | "domain" | "composite" | "range";
    /** Whether a column of a table uses it. */
    usedByColumn: boolean;
    labels: string[];
}

export interface SourceSequence {
    schema: string;
    name: string;
    /** The table column whose default draws from it, when one does and the sequence is not a key's own. */
    definition: string;
}

export interface StoragePolicy {
    name: string;
    table: string;
    permissive: boolean;
    roles: string[];
    cmd: string;
    qual: string | null;
    withCheck: string | null;
}

export interface SourceBucket {
    id: string;
    name: string;
    public: boolean;
    fileSizeLimit: number | null;
    allowedMimeTypes: string[] | null;
    /** How many of its files have a key under `public/`. `null` when they could not be read. */
    publicKeys: number | null;
}

/** Extensions a Corabase database can always enable, the managed development database included. */
export const AVAILABLE_EXTENSIONS: ReadonlySet<string> = new Set(["vector", "pg_trgm", "unaccent"]);

/** A foreign key, with what its columns alone do not say. */
export interface SourceForeignKey {
    schema: string;
    table: string;
    name: string;
    /** `pg_get_constraintdef`. */
    definition: string;
    columns: number;
    /** `schema.table`. */
    target: string;
    onUpdate: "no action" | "restrict" | "cascade" | "set null" | "set default";
    /** What a relation has no option for, each a clause that reads after "it": "is deferrable". */
    undeclarable: string[];
}

/**
 * What an index is behind and no index definition says: an `EXCLUDE`
 * constraint, or one that needs an extension's operator class, which Postgres
 * does not print when it is the default for the type.
 */
export interface SourceIndexObject {
    schema: string;
    table: string;
    name: string;
    kind: "index" | "constraint";
    definition: string;
    extensions: string[];
}

/** Accounts an import does not carry whole. */
export interface AccountExceptions {
    banned: number;
    deleted: number;
    withoutEmail: number;
    guests: number;
    /** With a verified second factor. */
    secondFactor: number;
}

/** Everything read from the source. */
export interface SupabaseCatalogue {
    /** The project's schemas, `public` first. */
    schemas: SchemaMetadata[];
    grants: TableGrants[];
    functions: SourceFunction[];
    triggers: SourceTrigger[];
    views: SourceView[];
    types: SourceType[];
    sequences: SourceSequence[];
    /** Installed extensions, `plpgsql` left out. */
    extensions: { name: string; schema: string }[];
    /** A function, type or operator class an extension owns, by unqualified name. `builtin` when `pg_catalog` has one of that name too. */
    extensionObjects: { kind: "function" | "type" | "operator class"; name: string; extension: string; builtin: boolean }[];
    /** Tables an extension owns (PostGIS's `spatial_ref_sys`): `schema.table`. */
    extensionTables: string[];
    /** For each role a policy names: which API roles are members of it. */
    roleMembers: Map<string, ApiRole[]>;
    /** Tables in Supabase's realtime publication, `schema.table`. */
    realtimeTables: string[];
    buckets: SourceBucket[];
    storagePolicies: StoragePolicy[];
    /** Every policy in the database, `cron`'s own aside: what the report is checked against. */
    allPolicies: { schema: string; table: string; name: string }[];
    /** pg_cron's jobs. */
    cronJobs: { name: string; schedule: string; command: string }[];
    /** Accounts in `auth.users`. `null` when the table cannot be read. */
    users: number | null;
    /** Those among them an import leaves out or changes. `null` when they were not counted. */
    accountExceptions: AccountExceptions | null;
    foreignKeys: SourceForeignKey[];
    /** Left out of the schemas' `indexDefinitions`. */
    indexObjects: SourceIndexObject[];
    /** The schemas PostgREST serves, when the database says so. */
    exposedSchemas: string[] | null;
}

const API_ROLES_SQL = "(VALUES ('anon'), ('authenticated')) AS r(role)";

const list = (names: readonly string[]): string => names.map(name => `'${name.replace(/'/g, "''")}'`).join(", ");

const asRoles = (roles: readonly string[]): ApiRole[] => API_ROLES.filter(role => roles.includes(role));

/** node-postgres and PGlite give a `text[]` as an array; nothing else is accepted. */
function stringArray(value: unknown): string[] {
    return Array.isArray(value) ? value.map(String) : [];
}

const UPDATE_ACTIONS: Readonly<Record<string, SourceForeignKey["onUpdate"]>> = { a: "no action", r: "restrict", c: "cascade", n: "set null", d: "set default" };

const TRIGGER_BITS: readonly (readonly [Command, number])[] = [["insert", 4], ["delete", 8], ["update", 16]];

/** A trigger's arguments: `tgargs` is each one, NUL-terminated, read here as `encode(…, 'hex')`. */
function triggerArgs(hex: string): string[] {
    const text = Buffer.from(hex, "hex").toString("utf8");
    return text === "" ? [] : text.replace(/\0$/, "").split("\0");
}

/**
 * Read the whole catalogue. The session's `search_path` must be `public`: it
 * decides which names Postgres prints unqualified.
 */
export async function readSupabaseCatalogue(client: QueryableClient): Promise<SupabaseCatalogue> {
    const all = async <R>(sql: string): Promise<R[]> => (await client.query<R>(sql)).rows;
    // A default or a policy is read in the session's spelling, and `'03.02.2026'`
    // is another day in the database it is written to. Loaded here: this entry
    // needs no driver otherwise.
    const { VALUE_FORMATS_LOCAL } = await import("../../connection");
    await all(VALUE_FORMATS_LOCAL);

    const namespaces = await all<{ name: string }>(`
        SELECT n.nspname::text AS name
        FROM pg_namespace n
        WHERE n.nspname NOT LIKE 'pg\\_%' AND n.nspname <> 'information_schema'
          AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_namespace'::regclass AND d.objid = n.oid AND d.deptype = 'e')
        ORDER BY n.nspname <> 'public', n.nspname`);
    const names = namespaces.map(row => row.name).filter(name => !MANAGED_SCHEMAS.has(name));
    if (names.length === 0) throw new Error("The source database has no schema of its own to migrate (not even \"public\").");
    const own = list(names);

    const roles = new Set((await all<{ name: string }>("SELECT rolname::text AS name FROM pg_roles")).map(row => row.name));
    if (!API_ROLES.every(role => roles.has(role))) {
        throw new Error("The source is not a Supabase database: it has no \"anon\" and \"authenticated\" roles, so who a policy or a grant is for cannot be read.");
    }

    const schemas: SchemaMetadata[] = [];
    for (const name of names) schemas.push(await readSchemaMetadata(client, name, { forGeneration: true }));

    // `information_schema.columns` leaves out what this role holds no privilege
    // on, and a table missing a column would migrate without a word.
    const hidden = await all<{ name: string }>(`
        SELECT n.nspname || '.' || c.relname AS name
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace JOIN pg_attribute a ON a.attrelid = c.oid
        WHERE c.relkind IN ('r', 'p') AND n.nspname IN (${own}) AND a.attnum > 0 AND NOT a.attisdropped
          AND NOT (pg_has_role(c.relowner, 'USAGE') OR has_column_privilege(c.oid, a.attnum, 'SELECT, INSERT, UPDATE, REFERENCES'))
        GROUP BY 1 ORDER BY 1`);
    if (hidden.length > 0) {
        throw new Error(`This role cannot see every column of ${hidden.map(row => row.name).join(", ")}. Connect as the project's \"postgres\" role.`);
    }

    const grantRows = await all<{ schema: string; table: string; role: ApiRole } & Record<Command, Grant>>(`
        SELECT n.nspname::text AS schema, c.relname::text AS table, r.role,
               ${COMMANDS.map(command => `CASE
                   WHEN NOT has_schema_privilege(r.role, n.oid, 'USAGE') THEN 'none'
                   WHEN has_table_privilege(r.role, c.oid, '${command.toUpperCase()}') THEN 'table'
                   ${command === "delete" ? "" : `WHEN has_any_column_privilege(r.role, c.oid, '${command.toUpperCase()}') THEN 'columns'`}
                   ELSE 'none' END AS ${command}`).join(", ")}
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace CROSS JOIN ${API_ROLES_SQL}
        WHERE c.relkind IN ('r', 'p') AND n.nspname IN (${own})
        ORDER BY 1, 2, 3`);
    const grants = new Map<string, TableGrants>();
    for (const row of grantRows) {
        const none: Record<Command, Grant> = { select: "none", insert: "none", update: "none", delete: "none" };
        const key = `${row.schema}.${row.table}`;
        const entry = grants.get(key) ?? { schema: row.schema, table: row.table, grants: { anon: { ...none }, authenticated: { ...none } } };
        entry.grants[row.role] = { select: row.select, insert: row.insert, update: row.update, delete: row.delete };
        grants.set(key, entry);
    }

    const functionRows = await all<{
        schema: string; name: string; args: string; result: string | null; language: string; kind: string;
        definer: boolean; bypasses: boolean; definition: string | null; callable: unknown;
    }>(`
        SELECT n.nspname::text AS schema, p.proname::text AS name, pg_get_function_identity_arguments(p.oid) AS args,
               pg_get_function_result(p.oid) AS result, l.lanname::text AS language, p.prokind::text AS kind,
               p.prosecdef AS definer,
               (o.rolsuper OR o.rolbypassrls OR o.rolname = 'postgres') AS bypasses,
               CASE WHEN p.prokind IN ('f', 'p') THEN pg_get_functiondef(p.oid) END AS definition,
               ARRAY(SELECT r.role::text FROM ${API_ROLES_SQL}
                     WHERE has_function_privilege(r.role, p.oid, 'EXECUTE')) AS callable
        FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        JOIN pg_language l ON l.oid = p.prolang JOIN pg_roles o ON o.oid = p.proowner
        WHERE n.nspname IN (${own})
          AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
        ORDER BY 1, 2, 3`);

    const triggerRows = await all<{
        schema: string; table: string; name: string; definition: string; fnschema: string; fnname: string;
        type: number; enabled: string; args: string;
    }>(`
        SELECT n.nspname::text AS schema, c.relname::text AS table, t.tgname::text AS name, pg_get_triggerdef(t.oid) AS definition,
               fn.nspname::text AS fnschema, f.proname::text AS fnname, t.tgtype::int AS type, t.tgenabled::text AS enabled,
               encode(t.tgargs, 'hex') AS args
        FROM pg_trigger t
        JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
        JOIN pg_proc f ON f.oid = t.tgfoid JOIN pg_namespace fn ON fn.oid = f.pronamespace
        WHERE NOT t.tgisinternal AND t.tgparentid = 0
          AND (n.nspname IN (${own}) OR (n.nspname IN ('auth', 'storage') AND fn.nspname IN (${own})))
        ORDER BY 1, 2, 3`);

    const foreignKeys = await all<{
        schema: string; table: string; name: string; definition: string; columns: number; target: string; update: string;
        deferrable: boolean; full: boolean; some: boolean; valid: boolean;
    }>(`
        SELECT n.nspname::text AS schema, c.relname::text AS table, con.conname::text AS name, pg_get_constraintdef(con.oid) AS definition,
               cardinality(con.conkey) AS columns, tn.nspname || '.' || t.relname AS target, con.confupdtype::text AS update,
               con.condeferrable AS deferrable, con.confmatchtype = 'f' AS full, con.convalidated AS valid,
               COALESCE(to_jsonb(con) -> 'confdelsetcols', 'null'::jsonb) <> 'null'::jsonb AS some
        FROM pg_constraint con JOIN pg_class c ON c.oid = con.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace
        JOIN pg_class t ON t.oid = con.confrelid JOIN pg_namespace tn ON tn.oid = t.relnamespace
        WHERE con.contype = 'f' AND con.conparentid = 0 AND n.nspname IN (${own})
        ORDER BY 1, 2, 3`);
    const indexObjects = (await all<{ schema: string; table: string; name: string; exclusion: string | null; definition: string; extensions: unknown }>(`
        SELECT n.nspname::text AS schema, t.relname::text AS table, ic.relname::text AS name,
               pg_get_constraintdef(con.oid) AS exclusion, pg_get_indexdef(i.indexrelid) AS definition,
               ARRAY(SELECT DISTINCT e.extname::text FROM unnest(i.indclass::oid[]) AS k(class)
                     JOIN pg_depend d ON d.classid = 'pg_opclass'::regclass AND d.objid = k.class AND d.deptype = 'e' AND d.refclassid = 'pg_extension'::regclass
                     JOIN pg_extension e ON e.oid = d.refobjid) AS extensions
        FROM pg_index i JOIN pg_class t ON t.oid = i.indrelid JOIN pg_class ic ON ic.oid = i.indexrelid JOIN pg_namespace n ON n.oid = t.relnamespace
        LEFT JOIN pg_constraint con ON con.conindid = i.indexrelid AND con.contype = 'x'
        WHERE n.nspname IN (${own}) AND NOT t.relispartition AND NOT i.indisprimary
        ORDER BY 1, 2, 3`)).map((row): SourceIndexObject => ({
        schema: row.schema, table: row.table, name: row.name, kind: row.exclusion === null ? "index" : "constraint",
        definition: row.exclusion ?? row.definition, extensions: stringArray(row.extensions)
    })).filter(row => row.kind === "constraint" || row.extensions.some(extension => !AVAILABLE_EXTENSIONS.has(extension)));
    const apart = new Set(indexObjects.map(row => `${row.schema}.${row.name}`));

    const views = await all<{ schema: string; name: string; materialized: boolean; invoker: boolean; definition: string }>(`
        SELECT n.nspname::text AS schema, c.relname::text AS name, c.relkind = 'm' AS materialized,
               COALESCE((SELECT o.option_value::boolean FROM pg_options_to_table(c.reloptions) o WHERE o.option_name = 'security_invoker'), false) AS invoker,
               pg_get_viewdef(c.oid) AS definition
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE c.relkind IN ('v', 'm') AND n.nspname IN (${own})
          AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e')
        ORDER BY 1, 2`);

    const types = await all<{ schema: string; name: string; type: string; used: boolean; labels: unknown }>(`
        SELECT n.nspname::text AS schema, t.typname::text AS name, t.typtype::text AS type,
               EXISTS (SELECT 1 FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
                       WHERE a.atttypid IN (t.oid, t.typarray) AND a.attnum > 0 AND NOT a.attisdropped AND c.relkind IN ('r', 'p')) AS used,
               ARRAY(SELECT e.enumlabel::text FROM pg_enum e WHERE e.enumtypid = t.oid ORDER BY e.enumsortorder) AS labels
        FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
        LEFT JOIN pg_class r ON r.oid = t.typrelid
        WHERE n.nspname IN (${own}) AND (t.typtype IN ('e', 'd', 'r') OR (t.typtype = 'c' AND r.relkind = 'c'))
          AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_type'::regclass AND d.objid = t.oid AND d.deptype = 'e')
        ORDER BY 1, 2`);

    const sequences = await all<{ schema: string; name: string; type: string; start: string; increment: string }>(`
        SELECT n.nspname::text AS schema, c.relname::text AS name, format_type(s.seqtypid, NULL) AS type,
               s.seqstart::text AS start, s.seqincrement::text AS increment
        FROM pg_sequence s JOIN pg_class c ON c.oid = s.seqrelid JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname IN (${own})
          AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype IN ('i', 'e'))
        ORDER BY 1, 2`);

    const extensions = await all<{ name: string; schema: string }>(`
        SELECT e.extname::text AS name, n.nspname::text AS schema
        FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace WHERE e.extname <> 'plpgsql' ORDER BY 1`);
    const extensionObjects = await all<{ kind: "function" | "type" | "operator class"; name: string; extension: string; builtin: boolean }>(`
        SELECT DISTINCT 'function' AS kind, p.proname::text AS name, e.extname::text AS extension,
               EXISTS (SELECT 1 FROM pg_proc b WHERE b.proname = p.proname AND b.pronamespace = 'pg_catalog'::regnamespace) AS builtin
        FROM pg_depend d JOIN pg_extension e ON e.oid = d.refobjid JOIN pg_proc p ON p.oid = d.objid
        WHERE d.classid = 'pg_proc'::regclass AND d.refclassid = 'pg_extension'::regclass AND d.deptype = 'e' AND e.extname <> 'plpgsql'
        UNION ALL
        SELECT DISTINCT 'type', t.typname::text, e.extname::text, false
        FROM pg_depend d JOIN pg_extension e ON e.oid = d.refobjid JOIN pg_type t ON t.oid = d.objid
        WHERE d.classid = 'pg_type'::regclass AND d.refclassid = 'pg_extension'::regclass AND d.deptype = 'e' AND t.typname NOT LIKE '\\_%'
        UNION ALL
        SELECT DISTINCT 'operator class', o.opcname::text, e.extname::text, false
        FROM pg_depend d JOIN pg_extension e ON e.oid = d.refobjid JOIN pg_opclass o ON o.oid = d.objid
        WHERE d.classid = 'pg_opclass'::regclass AND d.refclassid = 'pg_extension'::regclass AND d.deptype = 'e'`);
    const extensionTables = await all<{ name: string }>(`
        SELECT n.nspname || '.' || c.relname AS name
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE c.relkind IN ('r', 'p') AND n.nspname IN (${own})
          AND EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e')`);

    const realtime = await all<{ name: string }>(`
        SELECT schemaname || '.' || tablename AS name FROM pg_publication_tables
        WHERE pubname = 'supabase_realtime' AND schemaname IN (${own}) ORDER BY 1`);

    const storage = await readStorage(client);
    const roleNames = new Set([...schemas.flatMap(schema => (schema.policies ?? []).flatMap(policy => policy.roles)), ...storage.policies.flatMap(policy => policy.roles)]);
    const roleMembers = new Map<string, ApiRole[]>();
    for (const name of roleNames) {
        if (name === "public") {
            roleMembers.set(name, [...API_ROLES]);
            continue;
        }
        if (!roles.has(name)) continue;
        const members = await client.query<{ role: string }>(
            `SELECT r.role FROM ${API_ROLES_SQL} WHERE pg_has_role(r.role, $1::name, 'USAGE')`, [name]);
        roleMembers.set(name, asRoles(members.rows.map(row => row.role)));
    }

    return {
        schemas: schemas.map(schema => ({ ...schema, indexDefinitions: schema.indexDefinitions?.filter(index => !apart.has(`${schema.schema}.${index.index_name}`)) })),
        grants: [...grants.values()],
        foreignKeys: foreignKeys.map(row => ({
            schema: row.schema, table: row.table, name: row.name, definition: row.definition, columns: row.columns, target: row.target,
            onUpdate: UPDATE_ACTIONS[row.update] ?? "no action",
            undeclarable: [
                ...(row.deferrable ? ["is deferrable: a transaction could break it until it ended"] : []),
                ...(row.full ? ["is MATCH FULL"] : []),
                ...(row.some ? ["clears only some of its columns on delete"] : []),
                ...(row.valid ? [] : ["is NOT VALID: rows already there may break it, and will not load"])
            ]
        })),
        indexObjects,
        functions: functionRows.map(row => ({
            schema: row.schema,
            name: row.name,
            args: row.args,
            result: row.result ?? "void",
            language: row.language,
            kind: row.kind === "p" ? "procedure" : row.kind === "a" ? "aggregate" : row.kind === "w" ? "window" : "function",
            securityDefiner: row.definer,
            ownerBypassesRls: row.bypasses,
            definition: row.definition,
            callableBy: asRoles(stringArray(row.callable))
        })),
        triggers: triggerRows.map(row => ({
            schema: row.schema,
            table: row.table,
            name: row.name,
            definition: row.definition,
            functionSchema: row.fnschema,
            functionName: row.fnname,
            commands: TRIGGER_BITS.filter(([, bit]) => (row.type & bit) !== 0).map(([command]) => command),
            enabled: row.enabled === "D" ? "disabled" : row.enabled === "R" ? "replica" : row.enabled === "A" ? "always" : "origin",
            args: triggerArgs(row.args)
        })),
        views: views.map(view => ({ schema: view.schema, name: view.name, materialized: view.materialized, securityInvoker: view.invoker, definition: view.definition })),
        types: types.map(type => ({
            schema: type.schema,
            name: type.name,
            kind: type.type === "e" ? "enum" : type.type === "d" ? "domain" : type.type === "r" ? "range" : "composite",
            usedByColumn: type.used,
            labels: stringArray(type.labels)
        })),
        sequences: sequences.map(row => ({
            schema: row.schema,
            name: row.name,
            definition: `AS ${row.type} INCREMENT BY ${row.increment} START WITH ${row.start}`
        })),
        extensions,
        extensionObjects,
        extensionTables: extensionTables.map(row => row.name),
        roleMembers,
        realtimeTables: realtime.map(row => row.name),
        buckets: storage.buckets,
        storagePolicies: storage.policies,
        allPolicies: await all<{ schema: string; table: string; name: string }>(`
            SELECT schemaname::text AS schema, tablename::text AS table, policyname::text AS name
            FROM pg_policies WHERE schemaname <> 'cron' ORDER BY 1, 2, 3`),
        cronJobs: await readCronJobs(client),
        users: await countUsers(client),
        accountExceptions: await countAccountExceptions(client),
        exposedSchemas: await readExposedSchemas(client)
    };
}

async function relationExists(client: QueryableClient, name: string): Promise<boolean> {
    const { rows } = await client.query<{ present: boolean }>("SELECT to_regclass($1) IS NOT NULL AS present", [name]);
    return rows[0]?.present === true;
}

async function readStorage(client: QueryableClient): Promise<{ buckets: SourceBucket[]; policies: StoragePolicy[] }> {
    if (!(await relationExists(client, "storage.buckets"))) return { buckets: [], policies: [] };
    // Read as JSON: the columns differ between Supabase releases.
    const buckets = await client.query<{ row: unknown }>("SELECT to_jsonb(b) AS row FROM storage.buckets b ORDER BY b.id");
    // Row-level security would make this a count of the rows it shows.
    const { rows: [access] } = await client.query<{ readable: boolean }>(
        "SELECT to_regclass('storage.objects') IS NOT NULL AND has_table_privilege(to_regclass('storage.objects'), 'SELECT') AND NOT row_security_active(to_regclass('storage.objects')) AS readable");
    const publicKeys = access?.readable === true
        ? new Map((await client.query<{ bucket: string; count: string }>(
            "SELECT bucket_id::text AS bucket, count(*)::text AS count FROM storage.objects WHERE name LIKE 'public/%' GROUP BY 1")).rows.map(row => [row.bucket, Number(row.count)]))
        : null;
    const policies = await client.query<{ name: string; table: string; permissive: string; roles: unknown; cmd: string; qual: string | null; with_check: string | null }>(`
        SELECT policyname::text AS name, tablename::text AS table, permissive, roles::text[] AS roles, cmd, qual, with_check
        FROM pg_policies WHERE schemaname = 'storage' ORDER BY tablename, policyname`);
    return {
        buckets: buckets.rows.map(({ row }) => {
            const read = (key: string): unknown => typeof row === "object" && row !== null ? Reflect.get(row, key) : undefined;
            const limit = read("file_size_limit");
            const mimes = read("allowed_mime_types");
            return {
                id: String(read("id")),
                name: String(read("name") ?? read("id")),
                public: read("public") === true,
                fileSizeLimit: typeof limit === "number" ? limit : null,
                allowedMimeTypes: Array.isArray(mimes) ? mimes.map(String) : null,
                publicKeys: publicKeys ? publicKeys.get(String(read("id"))) ?? 0 : null
            };
        }),
        policies: policies.rows.map(row => ({
            name: row.name,
            table: row.table,
            permissive: row.permissive !== "RESTRICTIVE",
            roles: stringArray(row.roles),
            cmd: row.cmd,
            qual: row.qual,
            withCheck: row.with_check
        }))
    };
}

/** pg_cron's jobs, when the extension is there and this role may read them. */
async function readCronJobs(client: QueryableClient): Promise<SupabaseCatalogue["cronJobs"]> {
    const { rows } = await client.query<{ readable: boolean }>(
        "SELECT CASE WHEN to_regclass('cron.job') IS NULL THEN false ELSE has_schema_privilege('cron', 'USAGE') AND has_table_privilege(to_regclass('cron.job'), 'SELECT') END AS readable");
    if (rows[0]?.readable !== true) return [];
    const jobs = await client.query<{ name: string; schedule: string; command: string }>(
        "SELECT COALESCE(jobname, 'job ' || jobid)::text AS name, schedule::text AS schedule, command::text AS command FROM cron.job ORDER BY jobid");
    return jobs.rows;
}

/** How many accounts there are to import. `null` when this role may not read the table: a number for the report, nothing depends on it. */
async function countUsers(client: QueryableClient): Promise<number | null> {
    const { rows } = await client.query<{ readable: boolean }>(
        "SELECT CASE WHEN to_regclass('auth.users') IS NULL THEN false ELSE has_schema_privilege('auth', 'USAGE') AND has_table_privilege(to_regclass('auth.users'), 'SELECT') END AS readable");
    if (rows[0]?.readable !== true) return null;
    const counted = await client.query<{ count: string }>("SELECT count(*)::text AS count FROM auth.users");
    return Number(counted.rows[0]?.count ?? 0);
}

async function countAccountExceptions(client: QueryableClient): Promise<AccountExceptions | null> {
    const { rows } = await client.query<{ readable: boolean }>(
        "SELECT CASE WHEN to_regclass('auth.users') IS NULL THEN false ELSE has_schema_privilege('auth', 'USAGE') AND has_table_privilege(to_regclass('auth.users'), 'SELECT') AND NOT row_security_active(to_regclass('auth.users')) END AS readable");
    if (rows[0]?.readable !== true) return null;
    const { rows: columns } = await client.query<{ name: string }>(
        "SELECT attname::text AS name FROM pg_attribute WHERE attrelid = to_regclass('auth.users') AND attnum > 0 AND NOT attisdropped");
    const has = new Set(columns.map(column => column.name));
    // A column an older project does not have counts nobody.
    const test = (column: string, condition: string): string => has.has(column) ? condition : "false";
    const guest = test("is_anonymous", "is_anonymous");
    const { rows: [counts] } = await client.query<Record<"banned" | "deleted" | "nomail" | "guests", string>>(`
        SELECT count(*) FILTER (WHERE ${test("banned_until", "banned_until > now()")})::text AS banned,
               count(*) FILTER (WHERE ${test("deleted_at", "deleted_at IS NOT NULL")})::text AS deleted,
               count(*) FILTER (WHERE COALESCE(email, '') = '' AND NOT ${guest})::text AS nomail,
               count(*) FILTER (WHERE ${guest})::text AS guests
        FROM auth.users`);
    const { rows: [mfa] } = await client.query<{ readable: boolean }>(
        "SELECT CASE WHEN to_regclass('auth.mfa_factors') IS NULL THEN false ELSE has_table_privilege(to_regclass('auth.mfa_factors'), 'SELECT') END AS readable");
    const factors = mfa?.readable === true
        ? await client.query<{ count: string }>("SELECT count(DISTINCT user_id)::text AS count FROM auth.mfa_factors WHERE status::text = 'verified'") : { rows: [] };
    return {
        banned: Number(counts?.banned ?? 0), deleted: Number(counts?.deleted ?? 0), withoutEmail: Number(counts?.nomail ?? 0),
        guests: Number(counts?.guests ?? 0), secondFactor: Number(factors.rows[0]?.count ?? 0)
    };
}

/** `pgrst.db_schemas` on the `authenticator` role, which is where a hosted project keeps the exposed schemas when it keeps them in the database. */
async function readExposedSchemas(client: QueryableClient): Promise<string[] | null> {
    const { rows } = await client.query<{ setting: string }>(`
        SELECT s.setting FROM pg_db_role_setting d JOIN pg_roles r ON r.oid = d.setrole CROSS JOIN LATERAL unnest(d.setconfig) AS s(setting)
        WHERE r.rolname = 'authenticator' AND s.setting LIKE 'pgrst.db\\_schemas=%'`);
    const value = rows[0]?.setting.split("=").slice(1).join("=");
    return value ? value.replace(/"/g, "").split(",").map(name => name.trim()).filter(Boolean) : null;
}
