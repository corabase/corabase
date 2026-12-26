import {
    type ColumnType,
    type RlsDescriptor,
    type SecurityRule,
    type TableDescriptor,
    type TenantDescriptor
} from "@corabase/types";
import { deriveEnumTypeName } from "../../schema/derive-names";
import { isIntegerFamilyType } from "../../table/column-types";

/**
 * The Postgres type a text claim is cast to before it is compared with a
 * column. `"text"` is the no-cast case: a claim already is text, and a text
 * column compares with it directly and keeps using its index. An enum names
 * its type, which is one per column.
 *
 * @group Policies
 */
export type ClaimCastType =
    | "text" | "uuid" | "bigint" | "numeric" | "real" | "double precision" | "boolean"
    | "timestamptz" | "timestamp" | "date" | "time"
    | { enum: { schema: string; name: string } };

/**
 * A column a rule can name: its SQL name, and the cast a claim compared with
 * it needs.
 *
 * @group Policies
 */
export interface PolicyColumn {
    /** The SQL column, unquoted. */
    column: string;
    /** What a text claim compared with the column is cast to. */
    claimCast: ClaimCastType;
}

/**
 * What the policy compiler reads of a table: the small view of a
 * `TableDescriptor` that rules compile against.
 *
 * A rule names a row by key (`ownerField: "authorId"`, `policy.field("org")`);
 * the compiler needs that key's SQL column and the cast a claim compared with
 * it needs, the table's qualified name (for `outerField` inside an
 * `existsIn`), the rules and posture (for the injected baseline), and the
 * database the table lives in (whose declaration picks the policy shape).
 * Nothing else. Built from a descriptor by {@link policyTableFromDescriptor},
 * and for a junction by `junctionPolicyTable`.
 *
 * @group Policies
 */
export interface PolicyTable {
    /** The API slug: what `existsIn({ table })` and the junction rules name. */
    slug: string;
    /** The SQL table, unqualified. Policy names derive from it. */
    table: string;
    /**
     * The Postgres schema the table is declared in. Absent when it was not
     * stated: the table lives in `public`.
     */
    schema?: string;
    /** The key of the database the table lives in, when not the default one. */
    database?: string;
    /** Every key a rule may name, by key: the table's columns. */
    columns: Readonly<Record<string, PolicyColumn>>;
    /**
     * The `belongsTo` relations, by relation name, each addressing its foreign
     * key column: `ownerField: "org"` compares `org_id`.
     */
    links: Readonly<Record<string, PolicyColumn>>;
    /** The key of the row id: the first primary-key column. */
    idKey: string;
    /** The table's RLS posture when known. `"external"` and `"unmanaged"` emit no Corabase policies. */
    posture?: RlsDescriptor["posture"];
    /** The declared rules, exactly as written (policy names hash them). */
    rules: readonly SecurityRule[];
    /**
     * `false` when the table switched the injected admin baseline off,
     * `true` when it switched it on regardless of its database's declaration,
     * absent when the database declaration (`rls.defaultPolicies`) decides.
     */
    defaultPolicies?: boolean;
    /** The auth table: gets the self-read rule and the admin write gate. */
    auth: boolean;
    /** Rows are scoped to a tenant. */
    tenant?: TenantDescriptor;
}

/**
 * Resolve a table by slug, for `existsIn` joins and relation targets.
 *
 * @group Policies
 */
export type ResolvePolicyTable = (slug: string) => PolicyTable | undefined;

/** `timestamp` without a time zone, as `format_type` or a person spells it: served, not created, so an `other` type. */
const PLAIN_TIMESTAMP = /^timestamp\s*(\(\s*\d\s*\))?(\s+without\s+time\s+zone)?$/i;

/**
 * What a claim compared with a column of `type` is cast to: the column's own
 * type, integers of every width as `bigint` (the guard caps the digits at 18).
 *
 * `"text"`, no cast, for the text types — and for the kinds no text can be
 * checked to be a value of before the cast (a document, a vector, an array, a
 * type Corabase does not create), which would raise on every read instead of
 * denying. A claim has no comparison with most of those, so `CREATE POLICY`
 * refuses the rule and the boot names it.
 *
 * @param site where the column lands: an enum type the column does not name is
 *   `<table>_<column>`.
 *
 * @group Policies
 */
export function claimCastOf(type: ColumnType, site: { schema: string; table: string; column: string }): ClaimCastType {
    if (isIntegerFamilyType(type)) return "bigint";
    switch (type.kind) {
        case "uuid":
        case "numeric":
        case "real":
        case "boolean":
        case "timestamptz":
        case "date":
        case "time":
            return type.kind;
        case "doublePrecision":
            return "double precision";
        case "enum":
            return { enum: { schema: site.schema, name: deriveEnumTypeName(type, site.table, site.column) } };
        case "other":
            return PLAIN_TIMESTAMP.test(type.sqlType.trim()) ? "timestamp" : "text";
        default:
            return "text";
    }
}

/**
 * The policy compiler's view of a compiled table.
 *
 * A `belongsTo` link addresses its foreign key column (`localKey`), cast as
 * that column is — its type is the target's key type, so no lookup through
 * the target is needed. The baseline follows the database's declaration unless
 * the table wrote `defaultPolicies` (`false` drops it, `true` keeps it). A view has no rules of its own
 * (`posture: "view"`), and gets none here.
 *
 * @group Policies
 */
export function policyTableFromDescriptor(descriptor: TableDescriptor): PolicyTable {
    const columns: Record<string, PolicyColumn> = {};
    const site = { schema: descriptor.schema, table: descriptor.table };
    for (const column of descriptor.columns) {
        columns[column.key] = { column: column.column, claimCast: claimCastOf(column.type, { ...site, column: column.column }) };
    }
    const links: Record<string, PolicyColumn> = {};
    for (const relation of descriptor.relations) {
        if (relation.kind !== "belongsTo") continue;
        links[relation.name] = {
            column: relation.localKey,
            claimCast: columns[relation.localField]?.claimCast ?? "text"
        };
    }
    return {
        slug: descriptor.slug,
        table: descriptor.table,
        // `public` is where a table that states no schema lives.
        ...(descriptor.schema !== "public" ? { schema: descriptor.schema } : {}),
        ...(descriptor.database !== undefined ? { database: descriptor.database } : {}),
        columns,
        links,
        idKey: descriptor.primaryKey[0] ?? "id",
        posture: descriptor.rls.posture,
        rules: descriptor.rls.posture === "rules" ? descriptor.rls.rules : [],
        ...(descriptor.rls.posture === "view" || descriptor.rls.posture === "external" || descriptor.rls.posture === "unmanaged"
            ? { defaultPolicies: false }
            : !descriptor.rls.defaultPolicies ? { defaultPolicies: false }
                : descriptor.rls.declaredDefaultPolicies ? { defaultPolicies: true } : {}),
        auth: descriptor.auth !== undefined,
        ...(descriptor.tenant ? { tenant: descriptor.tenant } : {})
    };
}

/**
 * A resolver over compiled tables, by slug or SQL table name (an `existsIn`
 * may name either). Each table's view is built once.
 *
 * A name that is no slug and is the SQL name of several tables, in different
 * schemas, is refused: whichever answered would decide who reads what.
 *
 * @group Policies
 */
export function policyTableResolver(descriptors: readonly TableDescriptor[]): ResolvePolicyTable {
    const cache = new Map<TableDescriptor, PolicyTable>();
    const view = (descriptor: TableDescriptor): PolicyTable => {
        let table = cache.get(descriptor);
        if (!table) {
            table = policyTableFromDescriptor(descriptor);
            cache.set(descriptor, table);
        }
        return table;
    };
    return (slug: string) => {
        const bySlug = descriptors.find(d => d.slug === slug);
        if (bySlug) return view(bySlug);
        const [found, ...others] = descriptors.filter(d => d.table === slug);
        if (others.length > 0) {
            const tables = [found, ...others].map(d => `"${d.schema}"."${d.table}" (slug "${d.slug}")`).join(", ");
            throw new Error(`A security rule names the table "${slug}", which is the SQL name of several tables: ${tables}. Name the one it means by its slug.`);
        }
        return found ? view(found) : undefined;
    };
}
