/**
 * A Supabase database as a Corabase project: every file to write, and a
 * report of what became what, what needs a person and what did not come.
 *
 * Pure. The one promise everything here keeps: no table ends up more open than
 * it was. A policy that is not carried exactly closes its table
 * (`"admin-only"`: the server's own code and administrators), and says so.
 */
import { printIndexModule, tableIdentifier } from "@corabase/common";
import type { ColumnDescriptor, RelationDescriptor, SecurityRule, TableCheck, TableDescriptor } from "@corabase/types";
import { firstFreeKey, toWireKey } from "@corabase/utils";
import { generateSchemaModules, type ForeignKeyRow, type SchemaMetadata } from "../introspect-db-logic";
import type { TableClassification } from "../introspect-db-structure";
import { isUsableFileName } from "../introspect-db-queries";
import { isAuthUsersReference, isCallerIdDefault } from "../introspect-foreign";
import { API_ROLES, AVAILABLE_EXTENSIONS, type Command, type SourceForeignKey, type SupabaseCatalogue, type TableGrants } from "./catalogue";
import { helperSql, HELPER_SCHEMA, redactSecrets, SqlAnalyser, type Helper } from "./analyse";
import { firesOnWrites, functionSql, translateFunctions, triggerSql, triggerSwitchSql, type TranslatedFunctions } from "./functions";
import { translatePolicy, type TranslatedPolicy } from "./policies";
import { planStorage, printResources, printStorageAuthorize, type BucketPlan } from "./storage";
import { quoteName, rewriteNames } from "./sql-tokens";

/** How a thing in the source fared. */
export type MigrationOutcome = "converted" | "needs-a-person" | "not-carried";

/** One line of the report. */
export interface MigrationItem {
    outcome: MigrationOutcome;
    kind: "table" | "policy" | "function" | "trigger" | "view" | "type" | "extension" | "index" | "constraint" | "default"
        | "bucket" | "storage policy" | "accounts" | "realtime" | "scheduled job" | "edge function" | "access";
    /** `public.posts`, or `"policy name" on public.posts`. */
    name: string;
    /** What happened, or what to do, as a sentence. */
    detail: string;
    /** The source's own SQL, for something a person has to rewrite. */
    sql?: string;
    /** It follows from another item (a policy of a table that is listed as closed), so a short summary can leave it out. */
    follows?: true;
}

/** What {@link planSupabaseMigration} takes besides the catalogue. */
export interface SupabaseMigrationOptions {
    /**
     * The schemas Supabase's API served. A table anywhere else was out of
     * every request's reach, so it is carried closed. Default: what the
     * database says, else `public`.
     */
    exposedSchemas?: readonly string[];
}

/** What {@link planSupabaseMigration} returns. */
export interface SupabaseMigration {
    /** Path in the project → contents. */
    files: Map<string, string>;
    items: MigrationItem[];
    /** The accounts table `auth.users` becomes. */
    accounts: { table: string; identifier: string; file: string; count: number | null };
    /** The schemas whose tables requests may reach. */
    exposedSchemas: string[];
    /** For copying the rows: the schemas with a carried table, and the tables in them that are not carried. */
    rows: { schemas: string[]; exclude: string[] };
}

/** Everything known about one source table. */
interface TablePlan {
    schema: SchemaMetadata;
    name: string;
    /** `schema.name`. */
    id: string;
    rlsOn: boolean;
    exposed: boolean;
    policies: TranslatedPolicy[];
    /** Why the table is closed; empty for one whose policies were all carried. */
    closed: string[];
    /** A row a caller could read in the source cannot be read here, or the reverse of an error: another policy must not depend on it. */
    readsDiffer: boolean;
    /** Write commands kept from callers because a trigger that guards them is not carried. */
    heldCommands: Map<Command, string[]>;
}

const RULE_COMMANDS: readonly Command[] = ["select", "insert", "update", "delete"];

/** The write commands of a rule narrowed to those not in `held`, or `null` when nothing is left. */
function withoutCommands(rule: SecurityRule, held: ReadonlySet<Command>): SecurityRule | null {
    const named = rule.operations ?? [rule.operation ?? "all"];
    const covered = RULE_COMMANDS.filter(command => named.includes("all") || named.includes(command));
    const kept = covered.filter(command => !held.has(command));
    if (kept.length === covered.length) return rule;
    if (kept.length === 0) return null;
    const { operation: _operation, operations: _operations, ...rest } = rule;
    return kept.length === 1 ? { ...rest, operation: kept[0] } : { ...rest, operations: kept };
}

/** `CHECK ((price > 0))` → `(price > 0)`; `undefined` for anything else after it but `NOT VALID`. */
function checkExpression(definition: string): string | undefined {
    const match = /^CHECK\s*(\([\s\S]*\))(?:\s+NO INHERIT)?(?:\s+NOT VALID)?$/i.exec(definition.trim());
    return match?.[1].slice(1, -1).trim();
}

/** The name a declared check takes: the constraint's, without the `<table>_` and `_check` that are added back. */
function checkName(table: string, constraint: string, taken: Set<string>): string {
    const base = constraint.toLowerCase().replace(new RegExp(`^${table.toLowerCase().replace(/[^a-z0-9_]/g, "")}_`), "")
        .replace(/_check\d*$/, "").replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "") || "rule";
    let name = base;
    for (let i = 2; taken.has(name); i++) name = `${base}_${i}`;
    taken.add(name);
    return name;
}

/** The accounts table's module: auth's own columns, keyed by uuid as `auth.users` is. */
function accountsModule(table: string, identifier: string): string {
    return `import { defineAuthTable, col, json } from "@corabase/server/schema";

/**
 * The accounts, which were Supabase's \`auth.users\`. The key is a uuid as it was
 * there, so every account keeps its id and the foreign keys to it keep their
 * type. Import the accounts before the rows that point at them:
 * \`cora users import\`.
 */
export const ${identifier} = defineAuthTable(${JSON.stringify(table)}, {
    schema: "cora",
    columns: {
        id: col.uuid().primaryKey().defaultRandom(),
        email: col.text().notNull(),
        displayName: col.text(),
        photoURL: col.text().validate({ url: true }),
        roles: col.text({ enum: ["admin"] }).array().notNull().default([]),
        passwordHash: col.text().private(),
        emailVerified: col.boolean().notNull().default(false),
        emailVerificationToken: col.text().private(),
        emailVerificationSentAt: col.timestamp({ withTimezone: true }),
        isAnonymous: col.boolean().notNull().default(false),
        metadata: col.jsonb(json.object({}, { additional: true })).notNull().default({}),
        tokensValidAfter: col.timestamp({ withTimezone: true }),
        disabledAt: col.timestamp({ withTimezone: true }),
        pendingEmail: col.text(),
        emailChangeToken: col.text().private(),
        emailChangeSentAt: col.timestamp({ withTimezone: true }),
        createdAt: col.timestamp({ withTimezone: true }).notNull().onCreateNow(),
        updatedAt: col.timestamp({ withTimezone: true }).notNull().onUpdateNow()
    },
    rls: [
        { operation: "select", roles: ["admin"] },
        { operations: ["insert", "update", "delete"], roles: ["admin"] }
    ]
});
`;
}

const sentence = (problems: readonly string[]): string => problems.map(problem => `It ${problem}.`).join(" ");
const comment = (text: string): string => text.split(/\r?\n/).map(line => `-- ${line}`.trimEnd()).join("\n");
const qualified = (schema: string, name: string): string => `${quoteName(schema)}.${quoteName(name)}`;

/** Plan the project a Supabase database becomes. */
export function planSupabaseMigration(catalogue: SupabaseCatalogue, options: SupabaseMigrationOptions = {}): SupabaseMigration {
    const items: MigrationItem[] = [];
    const files = new Map<string, string>();
    const report = (outcome: MigrationOutcome, kind: MigrationItem["kind"], name: string, detail: string, sql?: string): void => {
        items.push({ outcome, kind, name: redactSecrets(name), detail: redactSecrets(detail), ...(sql !== undefined ? { sql: redactSecrets(sql) } : {}) });
    };
    const follows = (): void => {
        const last = items[items.length - 1];
        if (last) last.follows = true;
    };
    const exposedSchemas = [...(options.exposedSchemas ?? catalogue.exposedSchemas ?? ["public"])];
    const analyser = new SqlAnalyser(catalogue);
    const extensionTables = new Set(catalogue.extensionTables);

    // ── Accounts ────────────────────────────────────────────────────────────
    const tableNames = new Map<string, string[]>();
    for (const schema of catalogue.schemas) {
        for (const table of schema.tables) {
            if (extensionTables.has(`${schema.schema}.${table.table_name}`)) continue;
            tableNames.set(table.table_name, [...(tableNames.get(table.table_name) ?? []), schema.schema]);
        }
    }
    // Compared as files are on macOS and Windows, where case tells no two apart.
    const lowerNames = new Set([...tableNames.keys()].map(name => name.toLowerCase()));
    const accountsTable = ["users", "auth_users", "corabase_users"].find(name => !lowerNames.has(name)) ?? "corabase_accounts";
    const accountsIdentifier = tableIdentifier(accountsTable);
    const accountsSqlName = `cora.${quoteName(accountsTable)}`;

    // ── Which tables can be declared ────────────────────────────────────────
    const leaveOut = new Map<string, string>();
    const claimed = new Map<string, string>([["index", ""]]);
    const customTypes = new Map(catalogue.types.filter(type => type.kind !== "enum").map(type => [type.name, type]));
    for (const schema of catalogue.schemas) {
        const homeEnums = new Set(schema.enumValues.map(value => value.enum_name));
        for (const { table_name: name } of schema.tables) {
            const id = `${schema.schema}.${name}`;
            if (extensionTables.has(id)) continue;
            const others = (tableNames.get(name) ?? []).filter(other => other !== schema.schema);
            const file = name.toLowerCase();
            const identifier = tableIdentifier(name);
            const holder = claimed.get(file) ?? claimed.get(`=${identifier}`);
            if (!isUsableFileName(name)) leaveOut.set(id, "its name cannot be a file name, and a table is declared in a file of its own");
            else if (others.length > 0 && schema.schema !== (tableNames.get(name) ?? [])[0]) {
                leaveOut.set(id, `the schema "${others[0]}" has a table of the same name, and a project holds one table per name. Rename one and run this again`);
            } else if (holder !== undefined) {
                leaveOut.set(id, holder === "" ? "its file would be backend/schema/index.ts, which lists the tables. Rename it and run this again"
                    : `its name makes the same file or export as ${holder}'s. Rename one and run this again`);
            } else if (!schema.pks.some(pk => pk.table_name === name)) {
                leaveOut.set(id, "it has no primary key, and a row is addressed by its key. Add one and run this again");
            } else {
                claimed.set(file, id).set(`=${identifier}`, id);
                for (const column of schema.columns.filter(col => col.table_name === name)) {
                    const type = column.udt_name.replace(/^_/, "");
                    const custom = customTypes.get(type);
                    const extension = catalogue.extensionObjects.find(object => object.kind === "type" && object.name === type);
                    if (custom) leaveOut.set(id, `"${column.column_name}" has the ${custom.kind} type "${type}", which a push does not create`);
                    else if (extension && extension.extension !== "vector") {
                        leaveOut.set(id, `"${column.column_name}" has the type "${type}" from the ${extension.extension} extension, which a push does not enable`);
                    } else if (column.data_type === "USER-DEFINED" && !extension && !homeEnums.has(type)) {
                        leaveOut.set(id, `"${column.column_name}" has the type "${type}" from another schema`);
                    }
                    if (column.is_generated === "ALWAYS" && column.generation_expression) {
                        const read = analyser.analyse(column.generation_expression, "policy");
                        if (read.problems.length > 0 || read.functions.size > 0) {
                            leaveOut.set(id, `"${column.column_name}" is generated by an expression that calls a function a push creates later`);
                        }
                    }
                }
            }
        }
    }

    // The generator refuses some shapes of its own (a key on a timestamp);
    // what it would print is asked first, so the policies know what exists.
    const classifications = (schema: SchemaMetadata): Map<string, TableClassification> =>
        new Map(schema.tables.map(table => [table.table_name, { table: table.table_name, role: "entity", reason: "" }]));
    const leftOutOf = (schema: SchemaMetadata): Set<string> => new Set(schema.tables.map(table => table.table_name)
        .filter(name => leaveOut.has(`${schema.schema}.${name}`) || extensionTables.has(`${schema.schema}.${name}`)));
    for (const schema of catalogue.schemas) {
        const trial = generateSchemaModules({ metadata: schema, classifications: classifications(schema), leaveOut: leftOutOf(schema) });
        for (const failure of trial.failed) leaveOut.set(`${schema.schema}.${failure.table}`, failure.reason);
    }

    const grants = new Map(catalogue.grants.map(entry => [`${entry.schema}.${entry.table}`, entry]));
    const tables = new Map<string, TablePlan>();
    for (const schema of catalogue.schemas) {
        for (const row of schema.tables) {
            const id = `${schema.schema}.${row.table_name}`;
            if (leaveOut.has(id) || extensionTables.has(id)) continue;
            tables.set(id, {
                schema,
                name: row.table_name,
                id,
                rlsOn: row.rls_enabled === true,
                exposed: exposedSchemas.includes(schema.schema),
                policies: [],
                closed: [],
                readsDiffer: false,
                heldCommands: new Map()
            });
        }
    }

    // ── Functions, triggers, policies ───────────────────────────────────────
    const code = translateFunctions(catalogue, analyser, relation => tables.has(relation));
    for (const table of tables.values()) {
        const rows = (table.schema.policies ?? []).filter(policy => policy.table_name === table.name);
        const uuidKey = uuidKeys(table.schema, table.name);
        table.policies = rows.map(row => translatePolicy(row, {
            schema: table.schema.schema,
            analyser,
            grants: grants.get(table.id),
            roleMembers: catalogue.roleMembers,
            uuidKey,
            updatable: rows.some(other => other !== row && other.permissive.toUpperCase() !== "RESTRICTIVE" && other.qual !== null && ["ALL", "UPDATE"].includes(other.cmd.toUpperCase()))
        }));
    }
    closeTables([...tables.values()], code, grants);
    for (const trigger of code.triggers) {
        const table = tables.get(`${trigger.source.schema}.${trigger.source.table}`);
        if (!table || trigger.problems.length === 0 || !firesOnWrites(trigger.source)) continue;
        for (const command of trigger.source.commands) {
            table.heldCommands.set(command, [...(table.heldCommands.get(command) ?? []), trigger.source.name]);
        }
    }

    const helpers = new Set<Helper>();
    const extensions = new Set<string>();
    const rulesOf = new Map<string, SecurityRule[]>();
    for (const table of tables.values()) {
        if (table.closed.length > 0) continue;
        const held = new Set(table.heldCommands.keys());
        const rules: SecurityRule[] = [];
        for (const policy of table.policies) {
            for (const rule of policy.rules) {
                const kept = rule.mode === "restrictive" ? rule : withoutCommands(rule, held);
                if (kept) rules.push(kept);
            }
            for (const helper of policy.helpers) helpers.add(helper);
            for (const extension of policy.extensions) extensions.add(extension);
        }
        // Restrictive rules alone grant nothing.
        if (rules.some(rule => rule.mode !== "restrictive")) rulesOf.set(table.id, uniqueNames(rules));
    }

    // ── Tables ──────────────────────────────────────────────────────────────
    const lateSql: string[] = [];
    // After every index: a foreign key needs the unique index it points at.
    const lateForeignKeys: string[] = [];
    const foreignKeys = new Map(catalogue.foreignKeys.map(fk => [`${fk.schema}.${fk.table}: ${fk.name}`, fk]));
    const indexEntries: { identifier: string; importPath: string }[] = [];
    for (const schema of catalogue.schemas) {
        const generation = generateSchemaModules({
            metadata: schema,
            classifications: classifications(schema),
            leaveOut: leftOutOf(schema),
            adjust: descriptor => adjustTable(descriptor)
        });
        for (const failure of generation.failed) leaveOut.set(`${schema.schema}.${failure.table}`, failure.reason);
        for (const generated of generation.tables) {
            files.set(`backend/schema/${generated.table}.ts`, redactSecrets(generated.schemaModule));
            indexEntries.push({ identifier: generated.identifier, importPath: `./${generated.table}` });
        }
        for (const left of generation.leftBehind) {
            if (left.kind !== "index" && left.kind !== "foreign key") continue;
            if (left.sql === undefined) {
                report("needs-a-person", "constraint", `${schema.schema}.${left.table ?? ""}: ${left.name}`, left.why);
                continue;
            }
            if (left.kind === "index") lateObject("index", `${schema.schema}.${left.table ?? ""}: ${left.name}`, left.sql, indexSql(left.sql));
        }
        // `describeTables` leaves unique indexes over several columns to its reader.
        for (const index of schema.indexDefinitions ?? []) {
            if (!index.unique || index.predicate || !Array.isArray(index.column_names) || index.column_names.length < 2) continue;
            if (!tables.has(`${schema.schema}.${index.table_name}`)) continue;
            const sql = `${index.definition};`;
            lateObject("index", `${schema.schema}.${index.table_name}: ${index.index_name}`, sql, indexSql(sql));
        }
    }
    for (const object of catalogue.indexObjects) {
        if (!tables.has(`${object.schema}.${object.table}`)) continue;
        const sql = object.kind === "index" ? `${object.definition};`
            : `ALTER TABLE ${qualified(object.schema, object.table)} ADD CONSTRAINT ${quoteName(object.name)} ${object.definition};`;
        lateObject(object.kind, `${object.schema}.${object.table}: ${object.name}`, sql,
            object.kind === "index" ? indexSql(sql) : constraintSql(object.schema, object.table, object.name, sql), { needs: object.extensions });
    }
    for (const [label, fk] of foreignKeys) {
        if (!tables.has(`${fk.schema}.${fk.table}`)) continue;
        if (fk.columns > 1) {
            const sql = `ALTER TABLE ${qualified(fk.schema, fk.table)} ADD CONSTRAINT ${quoteName(fk.name)} ${fk.definition};`;
            if (!tables.has(fk.target)) {
                report("needs-a-person", "constraint", label, `Not created. It points at ${fk.target}, which is not carried over.`, sql);
                continue;
            }
            lateObject("constraint", label, sql, constraintSql(fk.schema, fk.table, fk.name, sql), { into: lateForeignKeys });
        } else if (fk.undeclarable.length > 0 && !items.some(item => item.kind === "constraint" && item.name === label)) {
            report("needs-a-person", "constraint", label, `Declared as a relation, without what a relation cannot say. ${sentence(fk.undeclarable)}`,
                `ALTER TABLE ${qualified(fk.schema, fk.table)} ADD CONSTRAINT ${quoteName(fk.name)} ${fk.definition};`);
        }
    }

    /** SQL a push runs after the tables: checked like a function, since it may call one. */
    function lateObject(kind: MigrationItem["kind"], name: string, original: string, sql: string,
        { how = "Kept as SQL in backend/sql/30-constraints.sql.", needs = [], into = lateSql }: { how?: string; needs?: readonly string[]; into?: string[] } = {}): boolean {
        const read = analyser.analyse(sql, "function");
        const held = [...read.functions].filter(key => (code.functions.get(key)?.problems.length ?? 0) > 0).map(key => `calls ${key}, which is held back`);
        const unavailable = needs.filter(extension => !AVAILABLE_EXTENSIONS.has(extension)).map(extension => `needs the ${extension} extension, which a push does not enable`);
        const problems = [...read.problems, ...held, ...unavailable];
        if (problems.length > 0) {
            report("needs-a-person", kind, name, `Not created. ${sentence(problems)}`, original);
            return false;
        }
        for (const extension of [...read.extensions, ...needs]) extensions.add(extension);
        for (const helper of read.helpers) helpers.add(helper);
        into.push(read.sql);
        report("converted", kind, name, how);
        return true;
    }

    function adjustTable(descriptor: TableDescriptor): TableDescriptor {
        const id = `${descriptor.schema}.${descriptor.table}`;
        const table = tables.get(id);
        if (!table) return descriptor;
        const { schema } = table;
        const taken = new Set([...descriptor.columns.map(column => column.key), ...descriptor.relations.map(relation => relation.name)]);
        const columns = descriptor.columns.map((column): ColumnDescriptor => adjustColumn(column, table));

        const relations: RelationDescriptor[] = [...descriptor.relations];
        for (const fk of singleColumn((schema.externalFks ?? []).filter(row => row.table_name === table.name))) {
            const at = columns.findIndex(candidate => candidate.column === fk.column_name);
            if (at === -1) continue;
            const column = columns[at];
            const target = isAuthUsersReference(fk) ? accountsTable : tables.get(`${fk.foreign_schema}.${fk.foreign_table_name}`)?.name;
            const label = `${id}: ${fk.constraint_name ?? fk.column_name}`;
            const targetKeys = isAuthUsersReference(fk) ? ["id"]
                : tables.get(`${fk.foreign_schema}.${fk.foreign_table_name}`)?.schema.pks.filter(pk => pk.table_name === fk.foreign_table_name).map(pk => pk.column_name) ?? [];
            if (target === undefined || targetKeys.length !== 1 || targetKeys[0] !== fk.foreign_column_name || column.foreignKeyOf !== undefined) {
                report("needs-a-person", "constraint", label,
                    `The foreign key to ${fk.foreign_schema}.${fk.foreign_table_name}(${fk.foreign_column_name}) is not declared: what it points at is not carried over under a one-column key.`);
                continue;
            }
            const stripped = toWireKey(fk.column_name.replace(/_id$/, ""));
            const preferred = column.primaryKey && isAuthUsersReference(fk) ? "authUser" : stripped;
            const name = firstFreeKey([preferred, `${preferred}Relation`, `${preferred}Account`], taken);
            taken.add(name);
            const rule = fk.delete_rule?.toLowerCase();
            relations.push({
                name,
                kind: "belongsTo",
                target,
                cardinality: "one",
                localKey: fk.column_name,
                localField: column.key,
                onDelete: rule === "cascade" || rule === "restrict" || rule === "set null" || rule === "set default" ? rule : "no action",
                index: false,
                constraint: true
            });
            columns[at] = { ...column, foreignKeyOf: name };
        }

        relations.forEach((relation, at) => {
            if (relation.kind !== "belongsTo") return;
            const fk = foreignKeyOn(schema, table.name, relation.localKey);
            if (fk && fk.onUpdate !== "no action") relations[at] = { ...relation, onUpdate: fk.onUpdate };
        });

        const checks: TableCheck[] = [];
        const names = new Set<string>();
        for (const row of schema.checks.filter(check => check.table_name === table.name)) {
            const condition = checkExpression(row.definition);
            const label = `${id}: ${row.constraint_name}`;
            const read = condition === undefined ? undefined : analyser.analyse(condition, "policy");
            if (condition !== undefined && read && read.problems.length === 0 && read.functions.size === 0 && read.helpers.size === 0) {
                checks.push({ name: checkName(table.name, row.constraint_name, names), condition: { kind: "raw", sql: condition } });
                report("converted", "constraint", label, "A declared check on the table.");
            } else {
                const original = `ALTER TABLE ${qualified(schema.schema, table.name)} ADD CONSTRAINT ${quoteName(row.constraint_name)} ${row.definition};`;
                lateObject("constraint", label, original, constraintSql(schema.schema, table.name, row.constraint_name, original));
            }
        }

        const rules = rulesOf.get(id);
        return {
            ...descriptor,
            columns,
            relations,
            ...(checks.length > 0 ? { checks } : {}),
            rls: rules
                ? { posture: "rules", rules, defaultPolicies: true, declaredDefaultPolicies: true }
                : { posture: "admin-only", rules: [], defaultPolicies: true }
        };
    }

    /** The foreign key of one column, when it is the column's own. */
    function foreignKeyOn(schema: SchemaMetadata, table: string, column: string): SourceForeignKey | undefined {
        const row = singleColumn([...schema.fks, ...(schema.externalFks ?? [])].filter(fk => fk.table_name === table)).find(fk => fk.column_name === column);
        return row && foreignKeys.get(`${schema.schema}.${table}: ${row.constraint_name ?? ""}`);
    }

    function adjustColumn(column: ColumnDescriptor, table: TablePlan): ColumnDescriptor {
        const { schema } = table;
        const row = schema.columns.find(candidate => candidate.table_name === table.name && candidate.column_name === column.column);
        if (column.type.kind === "vector") extensions.add("vector");
        let out = column.type.kind === "vector" ? { ...column, vectorIndex: false as const } : column;
        const userId = (schema.externalFks ?? []).some(fk => fk.table_name === table.name && fk.column_name === column.column && isAuthUsersReference(fk));
        if ((userId || isCallerIdDefault(row?.column_default)) && !column.primaryKey && (column.type.kind === "uuid" || column.type.kind === "text")) {
            out = { ...out, semantic: "user" };
        }
        const fallback = row?.column_default?.trim();
        if (!fallback || column.default === undefined || column.default.kind === "identity" || column.default.kind === "literal") return out;
        const target = `${qualified(schema.schema, table.name)} ALTER COLUMN ${quoteName(column.column)}`;
        const label = `${table.id}.${column.column}`;
        if (column.default.kind === "database") {
            const sequence = catalogue.sequences.find(candidate => [`${candidate.schema}.${candidate.name}`, candidate.name]
                .some(name => fallback.replace(/"/g, "").startsWith(`nextval('${name}'`)));
            if (sequence) {
                lateSql.push(`CREATE SEQUENCE IF NOT EXISTS ${qualified(sequence.schema, sequence.name)} ${sequence.definition};`);
                lateSql.push(`ALTER TABLE ${target} SET DEFAULT ${fallback};`);
                report("converted", "default", label, "Its sequence and default are kept as SQL in backend/sql/30-constraints.sql. Set the sequence past the highest value after copying the rows.");
            } else report("needs-a-person", "default", label, "Its default draws from a sequence that was not read; give the column a default.", fallback);
            return out;
        }
        const read = analyser.analyse(fallback, "policy");
        if (read.problems.length === 0 && read.functions.size === 0 && read.helpers.size === 0) {
            if (read.sql === fallback) return out;
            return { ...out, default: column.type.kind === "uuid" && /^\(*gen_random_uuid\(\)\)*$/.test(read.sql) ? { kind: "random-uuid" } : { kind: "sql", expression: read.sql } };
        }
        // It calls a function a push creates after the tables, and a push
        // cannot plan against a column whose DEFAULT does. A trigger that runs
        // before the table's others fills the column instead.
        const name = `00_default_${column.column}`;
        const fill = `${qualified(schema.schema, `${table.name}_default_${column.column}`)}()`;
        const asTrigger = [
            `CREATE OR REPLACE FUNCTION ${fill} RETURNS trigger LANGUAGE plpgsql AS $default$`,
            "BEGIN",
            `    IF NEW.${quoteName(column.column)} IS NULL THEN NEW.${quoteName(column.column)} := ${fallback}; END IF;`,
            "    RETURN NEW;",
            "END",
            "$default$;",
            `CREATE OR REPLACE TRIGGER ${quoteName(name)} BEFORE INSERT ON ${qualified(schema.schema, table.name)} FOR EACH ROW EXECUTE FUNCTION ${fill};`
        ].join("\n");
        if (lateObject("default", label, fallback, asTrigger, { how: "Filled by a trigger in backend/sql/30-constraints.sql, which also fills an explicit NULL." })) return { ...out, default: { kind: "database" } };
        const { default: _default, ...without } = out;
        return without;
    }

    // ── The report on tables and policies ───────────────────────────────────
    for (const [id, reason] of leaveOut) {
        report("not-carried", "table", id, `${reason.charAt(0).toUpperCase()}${reason.slice(1).replace(/\.$/, "")}.`);
        const [schemaName] = id.split(".");
        const schema = catalogue.schemas.find(candidate => candidate.schema === schemaName);
        for (const row of schema?.policies ?? []) {
            if (`${schemaName}.${row.table_name}` === id) report("not-carried", "policy", `"${row.policy_name}" on ${id}`, "Its table is not carried over.");
        }
    }
    for (const table of tables.values()) reportTable(table);

    function reportTable(table: TablePlan): void {
        const open = rulesOf.has(table.id);
        const serving = table.policies.filter(policy => policy.rules.length > 0 || policy.problems.length > 0);
        if (open) report("converted", "table", table.id, `Its policies are rules in backend/schema/${table.name}.ts.`);
        else if (table.closed.length > 0) report("needs-a-person", "table", table.id, `Closed to everyone but administrators and the server's own code. ${table.closed.join(" ")}`);
        else report("converted", "table", table.id, "Closed, as it was: no policy admitted an API request. Administrators and the server's own code reach it.");
        for (const policy of table.policies) {
            const name = `"${policy.name}" on ${table.id}`;
            if (policy.problems.length > 0) report("needs-a-person", "policy", name, `Not translated, so its table is closed. ${sentence(policy.problems)}`, policy.original);
            else if (policy.rules.length === 0) report("converted", "policy", name, `No rule needed: it ${policy.note ?? "admitted nobody"}.`);
            else if (table.closed.length > 0) {
                report("needs-a-person", "policy", name, "Could be translated, but its table is closed. Its rule, for when the table opens again:", policy.rules.map(rule => ruleText(rule)).join(",\n"));
                follows();
            } else if (!open) report("needs-a-person", "policy", name, "Not written: every command it allowed is held back by a trigger that is not carried over.", policy.original);
            else report("converted", "policy", name, "A rule on the table.");
        }
        if (serving.length > 0 && table.closed.length === 0) {
            for (const [command, triggers] of table.heldCommands) {
                report("needs-a-person", "access", table.id,
                    `Only administrators may ${command}: ${triggers.map(name => `"${name}"`).join(", ")} ran on every ${command} and is not carried over. Port it, then add ${command} back to the rules.`);
            }
            const may = (command: "select" | "insert"): Set<string> => new Set(table.heldCommands.has(command) ? [] : table.policies
                .filter(policy => policy.rules.some(rule => rule.mode !== "restrictive" && [rule.operation, ...(rule.operations ?? [])].some(own => own === "all" || own === command)))
                .flatMap(policy => policy.callers));
            const readers = may("select");
            if ([...may("insert")].some(role => !readers.has(role))) {
                report("needs-a-person", "access", table.id,
                    "Somebody may add rows here and not read them. Add them with `returning: false` (`Prefer: return=minimal`): asked for the new row, the API refuses the insert, because the caller may not read it. On Supabase that is `.insert()` without `.select()`.");
            }
        }
    }

    // ── SQL ─────────────────────────────────────────────────────────────────
    const accountTriggerFunctions = new Set(code.triggers.filter(trigger => trigger.source.schema === "auth").map(trigger => `${trigger.source.functionSchema}.${trigger.source.functionName}()`));
    const otherwiseUsed = new Set(code.triggers.filter(trigger => trigger.source.schema !== "auth").map(trigger => `${trigger.source.functionSchema}.${trigger.source.functionName}()`));
    const carried = [...code.functions].filter(([key, fn]) => fn.problems.length === 0 && !(accountTriggerFunctions.has(key) && !otherwiseUsed.has(key)));
    const drafted = [...code.functions].filter(([key]) => !carried.some(([other]) => other === key));
    const functionParts: string[] = [];
    for (const type of catalogue.types) {
        if (type.kind === "enum" && !type.usedByColumn) {
            functionParts.push(`DO $$ BEGIN\n    CREATE TYPE ${qualified(type.schema, type.name)} AS ENUM (${type.labels.map(label => `'${label.replace(/'/g, "''")}'`).join(", ")});\n` +
                "EXCEPTION WHEN duplicate_object THEN NULL;\nEND $$;");
            report("converted", "type", `${type.schema}.${type.name}`, "Created in backend/sql/10-functions.sql, for the functions that use it.");
        } else if (type.kind !== "enum") {
            report("needs-a-person", "type", `${type.schema}.${type.name}`, `A ${type.kind} type, which is not carried over. Create it in SQL if something still uses it.`);
        }
    }
    for (const [key, fn] of carried) {
        for (const helper of fn.analysed.helpers) helpers.add(helper);
        for (const extension of fn.analysed.extensions) extensions.add(extension);
        functionParts.push(functionSql(fn));
        report("converted", "function", key, "Kept as SQL in backend/sql/10-functions.sql.");
        const returnsTrigger = fn.source.result === "trigger";
        if (!returnsTrigger && fn.source.callableBy.length > 0 && exposedSchemas.includes(fn.source.schema)) {
            const who = fn.source.callableBy.length === API_ROLES.length ? "Anyone" : fn.source.callableBy[0] === "anon" ? "Signed-out visitors" : "Signed-in users";
            report("needs-a-person", "access", key, `${who} could call it as an RPC. Nothing here exposes it: write a \`defineRpc\` for it if the app calls it.`);
            follows();
        }
        if (!fn.source.securityDefiner) {
            const closed = [...code.asCaller(key).relations].filter(relation => (tables.get(relation)?.closed.length ?? 0) > 0);
            if (closed.length > 0) report("needs-a-person", "function", key, `It runs with its caller's rights and uses ${closed.join(", ")}, now closed to callers. What calls it will see no rows there, or fail.`);
        }
    }
    const triggerParts: string[] = [];
    const carriedTriggers: TranslatedFunctions["triggers"] = [];
    const draftParts: string[] = [];
    const draft = (title: string, problems: readonly string[], sql: string): void => {
        draftParts.push(`${comment(redactSecrets(title))}\n${problems.map(problem => comment(redactSecrets(`It ${problem}.`))).join("\n")}\n${comment(redactSecrets(forAccounts(sql).trim()))}`);
    };
    /** The new spelling of what a draft names, as far as it is known: the accounts table and its metadata. */
    const forAccounts = (sql: string): string => rewriteNames(sql, (schema, name) =>
        schema === "auth" && name === "users" ? accountsSqlName : name === "raw_user_meta_data" ? (schema === undefined ? "metadata" : `${schema}.metadata`) : undefined);
    for (const [key, fn] of drafted) {
        const problems = fn.problems.length > 0 ? fn.problems : ["runs only from a trigger on auth.users"];
        draft(`function ${key}`, problems, fn.source.definition === null ? "" : `${fn.analysed.sql.trim().replace(/;$/, "")};`);
        report("needs-a-person", "function", key, `Held in backend/sql/_drafts.sql, which a push does not run. ${sentence(problems)}`);
    }
    for (const trigger of code.triggers) {
        const name = `${trigger.source.name} on ${trigger.source.schema}.${trigger.source.table}`;
        if (trigger.problems.length === 0 && firesOnWrites(trigger.source)) {
            triggerParts.push(triggerSql(trigger));
            carriedTriggers.push(trigger);
            for (const helper of trigger.analysed.helpers) helpers.add(helper);
            for (const extension of trigger.analysed.extensions) extensions.add(extension);
            report("converted", "trigger", name, "Kept as SQL in backend/sql/20-triggers.sql.");
            continue;
        }
        const problems = trigger.problems.length > 0 ? trigger.problems : [trigger.source.enabled === "replica" ? "fires only while rows are replicated (ENABLE REPLICA)" : "was disabled"];
        draft(`trigger ${name}`, problems, `${trigger.source.definition};`);
        report("needs-a-person", "trigger", name, trigger.source.schema === "auth"
            ? `Held in backend/sql/_drafts.sql, rewritten for ${accountsSqlName}. Turn it on after the accounts are imported, or the import runs it for each one; or write it as the \`afterUserCreate\` auth hook.`
            : `Held in backend/sql/_drafts.sql, which a push does not run. ${sentence(problems)}`);
    }
    for (const view of catalogue.views) {
        const name = `${view.schema}.${view.name}`;
        const kind = view.materialized ? "materialized view" : "view";
        draft(`${kind} ${name}`, [view.securityInvoker ? "is a view, declared with `defineView`" : "ran as its owner, past the row-level security of the tables it reads"],
            `CREATE ${kind.toUpperCase()} ${qualified(view.schema, view.name)} AS\n${view.definition}`);
        report("needs-a-person", "view", name, `Its SQL is in backend/sql/_drafts.sql. Declare it with \`defineView\`${view.securityInvoker ? "" : ", where its readers' own rules apply; in the source it skipped them"}.`);
    }

    if (helpers.size > 0) {
        files.set("backend/sql/00-supabase.sql", `${comment(`Supabase's caller functions, for the policies and functions carried over: auth.uid() is ${HELPER_SCHEMA}.uid().\nApplied by every \`cora db push\`, and by the server at boot, before the policies.`)}\n\n${helperSql(helpers, accountsSqlName)}`);
    }
    if (functionParts.length > 0) {
        const schemas = [...new Set(carried.map(([, fn]) => fn.source.schema))].filter(schema => schema !== "public");
        files.set("backend/sql/10-functions.sql", redactSecrets(`${[
            comment("Functions carried over from Supabase. Safe to run again: every push does, when the file changes."),
            "-- Bodies may name functions further down.\nSET LOCAL check_function_bodies = off;",
            ...schemas.map(schema => `CREATE SCHEMA IF NOT EXISTS ${quoteName(schema)};\nGRANT USAGE ON SCHEMA ${quoteName(schema)} TO PUBLIC;`),
            ...functionParts
        ].join("\n\n")}\n`));
    }
    if (triggerParts.length > 0) {
        files.set("backend/sql/20-triggers.sql", redactSecrets(`${[comment("Triggers carried over from Supabase."), ...triggerParts].join("\n\n")}\n`));
    }
    if (carriedTriggers.length > 0) {
        for (const [name, on, about] of [
            ["before-rows.sql", false, "Run before the rows are loaded: they were written once already, and these triggers would run again for each."],
            ["after-rows.sql", true, "Run once the rows are loaded: turns the triggers on again."]
        ] as const) {
            // Not in backend/sql: a push offers a draft there to be renamed and run every time.
            files.set(`scripts/${name}`, `${comment(`${about}\nA push does not run it.`)}\n\n${carriedTriggers.map(trigger => triggerSwitchSql(trigger, on)).join("\n")}\n`);
        }
    }
    lateSql.push(...lateForeignKeys);
    if (lateSql.length > 0) {
        files.set("backend/sql/30-constraints.sql", redactSecrets(`${[comment("Indexes, constraints and defaults a table definition does not state."), ...lateSql].join("\n\n")}\n`));
    }
    if (draftParts.length > 0) {
        files.set("backend/sql/_drafts.sql", `${[
            comment("What needs a person. A file whose name starts with _ is not applied; everything is commented out as well.\nPort one, move it to another file here, and the next push runs it."),
            ...draftParts
        ].join("\n\n")}\n`);
    }

    // ── Storage, accounts, the rest ─────────────────────────────────────────
    let buckets: readonly BucketPlan[] = [];
    if (catalogue.buckets.length > 0 || catalogue.storagePolicies.length > 0) {
        const storage = planStorage(catalogue);
        buckets = storage.buckets;
        files.set("backend/storage.ts", printStorageAuthorize(storage));
        for (const bucket of storage.buckets) {
            report("converted", "bucket", bucket.bucket.id, `\`${bucket.identifier}\` in backend/resources.ts. Its files are not copied.`);
            for (const note of bucket.notes) report("needs-a-person", "bucket", bucket.bucket.id, `${note.charAt(0).toUpperCase()}${note.slice(1)}.`);
        }
        for (const name of storage.translated) report("converted", "storage policy", `"${name}"`, "Read into the hook in backend/storage.ts.");
        for (const policy of storage.untranslated) {
            report("needs-a-person", "storage policy", `"${policy.name}"`, `Not carried, so what it allowed is for administrators only: ${policy.why}.`, policy.original);
        }
    }
    files.set(`backend/schema/${accountsTable}.ts`, accountsModule(accountsTable, accountsIdentifier));
    files.set("backend/schema/index.ts", printIndexModule([{ identifier: accountsIdentifier, importPath: `./${accountsTable}` }, ...indexEntries]));
    report("needs-a-person", "accounts", "auth.users",
        `${catalogue.users === null || catalogue.users === 0 ? "The accounts go" : catalogue.users === 1 ? "The one account goes" : `The ${catalogue.users} accounts go`} into ${accountsSqlName} with their ids. Import them before any row that points at them. Nobody is made an administrator.`);
    const exceptions = catalogue.accountExceptions;
    const some = (count: number | undefined, one: string, many: string, unread: string): string[] =>
        count === undefined ? [unread] : count === 0 ? [] : [`${count} ${count === 1 ? one : many}`];
    const left = [
        ...some(exceptions?.banned, "is banned", "are banned", "banned"),
        ...some(exceptions?.deleted, "is deleted", "are deleted", "deleted"),
        ...some(exceptions?.withoutEmail, "has no email, only a phone number or a provider", "have no email, only a phone number or a provider", "without an email (phone sign-in)"),
        ...some(exceptions?.guests, "is a guest", "are guests", "guests")
    ].join(", ");
    if (left !== "") {
        report("needs-a-person", "accounts", "accounts left out",
            `${exceptions ? `Of the accounts, ${left}` : `Check for accounts that are ${left}`}. An import would let a banned or deleted one sign in again and cannot hold one with no email, so the next steps bring these in switched off, for the rows that point at them. ` +
            "One with no email gets a placeholder address. `cora users update <id> --enable` switches one on, once it has an email of its own; a ban that had an end date does not end by itself here.");
    }
    if (exceptions === null || exceptions.secondFactor > 0) {
        report("needs-a-person", "accounts", "second factors",
            `${exceptions === null ? "An account with a second factor" : `${exceptions.secondFactor} ${exceptions.secondFactor === 1 ? "has a second factor, and" : "have a second factor, and each"}`} signs in without it after the import, until its owner sets it up again. Tell them, or keep those accounts out until they do.`);
    }
    if (catalogue.realtimeTables.length > 0) {
        report("converted", "realtime", catalogue.realtimeTables.join(", "), "Nothing to declare: every table a caller may read can be subscribed to.");
    }
    for (const job of catalogue.cronJobs) {
        report("needs-a-person", "scheduled job", job.name, `Runs at "${job.schedule}". Write it as backend/crons/<name>.ts.`, job.command);
    }
    // Whatever introspection does not describe (a partition, a tool's own
    // table) or Supabase owns: named, so nothing is missing without a word.
    for (const entry of catalogue.grants) {
        const id = `${entry.schema}.${entry.table}`;
        if (tables.has(id) || leaveOut.has(id)) continue;
        report("not-carried", "table", id, extensionTables.has(id) ? "It belongs to an extension." : "It is a partition of another table, or a migration tool's own bookkeeping.");
    }
    const spoken = new Set(items.filter(item => item.kind === "policy").map(item => item.name));
    for (const policy of catalogue.allPolicies) {
        const name = `"${policy.name}" on ${policy.schema}.${policy.table}`;
        if (policy.schema === "storage" || spoken.has(name)) continue;
        report("not-carried", "policy", name, policy.schema === "realtime"
            ? "It authorizes realtime channels. Write the same rule as the channel's authorization."
            : "It is on a table that is not carried over.");
    }
    const builtIn = new Set(["uuid-ossp", "pgcrypto", "pg_graphql", "pg_stat_statements", "pgsodium", "supabase_vault", "pgjwt"]);
    for (const extension of catalogue.extensions) {
        if (extensions.has(extension.name)) report("converted", "extension", extension.name, "Declared on the database in backend/resources.ts, and enabled by a push.");
        else if (!builtIn.has(extension.name)) report("needs-a-person", "extension", extension.name, "Not enabled: nothing carried over uses it.");
    }
    if (buckets.length > 0 || extensions.size > 0) files.set("backend/resources.ts", printResources(buckets, [...extensions].sort()));
    const filled = new Set([...tables.values()].map(table => table.schema.schema));
    const rows = {
        schemas: [...filled],
        exclude: catalogue.grants.filter(entry => filled.has(entry.schema) && !tables.has(`${entry.schema}.${entry.table}`)).map(entry => `${entry.schema}.${entry.table}`)
    };
    return { files, items, accounts: { table: accountsTable, identifier: accountsIdentifier, file: `backend/schema/${accountsTable}.ts`, count: catalogue.users }, exposedSchemas, rows };
}

/** The row key of each uuid column of a table. */
function uuidKeys(schema: SchemaMetadata, table: string): (column: string) => string | undefined {
    const keys = new Map(generateKeys(schema, table));
    return column => keys.get(column);
}

/** Column → row key, for the uuid columns, as `describeTables` names them. */
function generateKeys(schema: SchemaMetadata, table: string): [string, string][] {
    const taken = new Set<string>();
    const out: [string, string][] = [];
    for (const column of schema.columns.filter(candidate => candidate.table_name === table)) {
        const key = toWireKey(column.column_name);
        // Two columns that share a key are told apart by the generator; neither is named here.
        if (taken.has(key)) return [];
        taken.add(key);
        if (column.udt_name === "uuid") out.push([column.column_name, key]);
    }
    return out;
}

/** The foreign keys that span one column. */
function singleColumn(rows: readonly ForeignKeyRow[]): ForeignKeyRow[] {
    const counts = new Map<string, number>();
    for (const row of rows) counts.set(row.constraint_name ?? row.column_name, (counts.get(row.constraint_name ?? row.column_name) ?? 0) + 1);
    return rows.filter(row => counts.get(row.constraint_name ?? row.column_name) === 1);
}

/** Policy names are unique per table, and a split policy may have taken another's. */
function uniqueNames(rules: readonly SecurityRule[]): SecurityRule[] {
    const taken = new Set<string>();
    return rules.map(rule => {
        const base = rule.name ?? "policy";
        let name = base;
        for (let i = 2; taken.has(name); i++) name = `${base} ${i}`;
        taken.add(name);
        return name === rule.name ? rule : { ...rule, name };
    });
}

const indexSql = (sql: string): string =>
    sql.replace(/^CREATE (UNIQUE )?INDEX (?:CONCURRENTLY )?(?:IF NOT EXISTS )?/i, (_match, unique: string | undefined) => `CREATE ${unique ?? ""}INDEX IF NOT EXISTS `);

const constraintSql = (schema: string, table: string, name: string, sql: string): string =>
    `ALTER TABLE ${qualified(schema, table)} DROP CONSTRAINT IF EXISTS ${quoteName(name)};\n${sql}`;

/** A rule as it would be written in the table's `rls`. */
const ruleText = (rule: SecurityRule): string => JSON.stringify(rule, null, 4).replace(/^(\s*)"([A-Za-z]\w*)":/gm, "$1$2:");

/**
 * Decide which tables are closed, and why.
 *
 * Closing one can make another's policy mean something else: a policy that
 * says "no row in `bans`" admits everyone once `bans` reads as empty. So a
 * policy that reads, with its caller's rights, a table whose rows that caller
 * no longer sees the same way cannot be carried either, and this repeats until
 * nothing changes.
 */
function closeTables(tables: readonly TablePlan[], code: TranslatedFunctions, grants: ReadonlyMap<string, TableGrants>): void {
    const byId = new Map(tables.map(table => [table.id, table]));
    const canRead = (id: string, role: "anon" | "authenticated"): boolean => grants.get(id)?.grants[role].select === "table";
    for (const table of tables) {
        for (const policy of table.policies) {
            if (policy.problems.length > 0) continue;
            for (const key of policy.functions) {
                const fn = code.functions.get(key);
                if (fn && fn.problems.length > 0) policy.problems.push(`calls ${key}, which is held back`);
            }
            for (const key of [...policy.functions].flatMap(name => [...code.asCaller(name).functions])) {
                const callable = code.functions.get(key)?.source.callableBy ?? [];
                const refused = policy.callers.filter(role => !callable.includes(role));
                if (refused.length > 0) policy.problems.push(`calls ${key}, which ${refused.join(" and ")} may not execute, so in the source it fails for them`);
            }
        }
    }
    const blocks = (table: TablePlan): string[] => {
        const reasons: string[] = [];
        const failed = table.policies.filter(policy => policy.problems.length > 0);
        if (failed.length > 0) reasons.push(`${failed.map(policy => `"${policy.name}"`).join(", ")} could not be translated.`);
        if (!table.exposed && (!table.rlsOn || table.policies.some(policy => policy.rules.length > 0))) {
            reasons.push(`The schema "${table.schema.schema}" was not served by the API, so no request reached the table directly.`);
        }
        if (!table.rlsOn) {
            const open = API_ROLES.filter(role => Object.values(grants.get(table.id)?.grants[role] ?? {}).some(grant => grant !== "none"));
            reasons.push(open.length > 0 && table.exposed
                ? "Row-level security was off, so anyone with the project's public key could reach every row. Write the rules it should have."
                : "Row-level security was off.");
        }
        return reasons;
    };
    const differs = (table: TablePlan): boolean => {
        if (table.closed.length === 0) return false;
        // Row-level security on, and nothing that let a caller select: empty there, empty here.
        const selects = table.policies.some(policy => policy.problems.length > 0 || policy.callers.length > 0);
        return !table.rlsOn || selects;
    };
    for (let changed = true; changed;) {
        changed = false;
        for (const table of tables) {
            table.closed = blocks(table);
            const now = differs(table);
            if (now !== table.readsDiffer) {
                table.readsDiffer = now;
                changed = true;
            }
        }
        for (const table of tables) {
            for (const policy of table.policies) {
                if (policy.problems.length > 0) continue;
                const read = new Set([...policy.relations, ...[...policy.functions].flatMap(key => [...code.asCaller(key).relations])]);
                for (const id of read) {
                    const other = byId.get(id);
                    if (!other) policy.problems.push(`reads ${id}, which is not carried over`);
                    else if (other !== table && other.readsDiffer) policy.problems.push(`reads ${id}, whose rows its callers no longer see (the table is closed)`);
                    else if (other !== table && policy.callers.some(role => !canRead(id, role))) policy.problems.push(`reads ${id}, which its callers held no privilege to select, so in the source it fails for them`);
                    else continue;
                    changed = true;
                    break;
                }
            }
        }
    }
}
