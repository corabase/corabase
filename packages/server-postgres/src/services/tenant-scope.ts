/**
 * The tenant rule of a table, said a second time in a form an index serves.
 *
 * The policy a `tenant` declaration compiles to is
 * `server OR bypass role OR <the row's tenant is the caller's>`. An OR whose
 * first arms read no column can use no index: Postgres reads the whole table
 * and tests each row, for every page and again for its count. This adds the
 * last arm alone, for a caller the first two do not let through, as
 * `tenant = ANY(ARRAY(the caller's memberships))` or `tenant = <the claim>`.
 *
 * It decides nothing. The policy stays, and every row it lets this caller
 * read meets the condition, so the rows are the same. Where that is not
 * certain — a caller nobody told this module of, an id that is not spelled as
 * the column prints it, a column the database holds as another type — nothing
 * is added, and the read is the one it was.
 */
import { getTableColumns, sql, type SQL } from "drizzle-orm";
import type { PgColumn, PgTable } from "drizzle-orm/pg-core";
import { policyTableFromDescriptor, type PolicyColumn } from "@corabase/common";
import { ANONYMOUS_USER_ID, DEFAULT_TENANT_BYPASS_ROLES, isTenantClaimSource } from "@corabase/types";
import type { PostgresTableRegistry } from "../model/PostgresTableRegistry";
import type { RuntimeTable } from "../model/runtime-table";

/** Who a transaction told the database it is for: what `applyAuthContext` was given. */
export interface ReadCaller {
    uid?: string;
    roles: readonly unknown[];
    claims?: Record<string, unknown>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const INTEGER = /^(0|-?[1-9][0-9]{0,15})$/;
/** What each integer type holds. A larger value is refused by the database, not unequal. */
const LARGEST: Record<string, number> = { smallint: 32_767, integer: 2_147_483_647, bigint: Number.MAX_SAFE_INTEGER };

const IDENTITY_CLAIMS: ReadonlySet<string> = new Set(["sub", "roles", "is_anonymous"]);

const nameOf = (role: unknown): string =>
    typeof role === "string" ? role : String((typeof role === "object" && role !== null && "id" in role ? role.id : undefined) ?? role);

/** A column the policy compares: what the rule casts to, and the type the database holds it as. */
interface Compared extends PolicyColumn {
    pg: PgColumn;
    held: "uuid" | "text" | "integer";
}

/** The column a tenant declaration names, when the database holds it as the type the rule was compiled for. */
function comparedColumn(runtime: RuntimeTable, name: string, pg = runtime.pg): Compared | undefined {
    const table = policyTableFromDescriptor(runtime.descriptor);
    const column = table.columns[name] ?? table.links[name];
    const live = pg && column && Object.values(getTableColumns(pg)).find(each => each.name === column.column);
    if (!live) return undefined;
    const type = live.getSQLType().toLowerCase();
    const held = type === "uuid" ? "uuid" : type in LARGEST ? "integer" : /^(text|varchar(\(\d+\))?)$/.test(type) ? "text" : undefined;
    if (!held || column.claimCast !== (held === "integer" ? "bigint" : held)) return undefined;
    return { ...column, pg: live, held };
}

/** `column = value`, where that is what the policy's comparison with the text `value` comes to. */
function equals(column: SQL, { held, pg }: Compared, value: string): SQL | undefined {
    if (held === "uuid" && !UUID.test(value)) return undefined;
    if (held === "integer" && !(INTEGER.test(value) && Math.abs(Number(value)) <= LARGEST[pg.getSQLType().toLowerCase()])) return undefined;
    return sql`${column} = ${value}`;
}

/** The condition, or `undefined` where none is needed or none is certain. */
export function tenantScopeCondition(
    registry: PostgresTableRegistry | undefined,
    runtime: RuntimeTable | undefined,
    pg: PgTable,
    caller: ReadCaller | undefined
): SQL | undefined {
    const tenant = runtime?.descriptor.tenant;
    // No caller: the server's own connection, which the policy lets through.
    if (!runtime || !tenant || !caller) return undefined;
    // As the policy splits them: a name with a comma in it is two roles there.
    const roles = caller.roles.map(nameOf).join(",").split(",");
    if ((tenant.bypassRoles ?? DEFAULT_TENANT_BYPASS_ROLES).some(role => roles.includes(role))) return undefined;

    const field = comparedColumn(runtime, tenant.field, pg);
    if (!field) return undefined;
    const column = sql`${field.pg}`;

    if (isTenantClaimSource(tenant.from)) {
        // Written by the server over whatever a caller's claims say.
        if (IDENTITY_CLAIMS.has(tenant.from.claim)) return undefined;
        const claim = caller.claims?.[tenant.from.claim];
        if (claim === undefined || claim === null || claim === "") return sql`false`;
        const text = typeof claim === "string" ? claim : Number.isSafeInteger(claim) ? String(claim) : undefined;
        return text === undefined ? undefined : equals(column, field, text);
    }

    const { table: slug, userField, tenantField } = tenant.from.membership;
    const members = registry?.getTable(slug);
    if (!members || members.descriptor.database !== runtime.descriptor.database) return undefined;
    const user = comparedColumn(members, userField);
    const of = comparedColumn(members, tenantField);
    if (!user || !of || of.held !== field.held) return undefined;
    const uid = caller.uid && caller.uid.trim() !== "" ? caller.uid : ANONYMOUS_USER_ID;
    const mine = equals(sql`${sql.identifier(user.column)}`, user, uid);
    if (!mine) return undefined;
    return sql`${column} = ANY(ARRAY(SELECT ${sql.identifier(of.column)} FROM ${sql.identifier(members.descriptor.schema)}.${sql.identifier(members.descriptor.table)} WHERE ${mine}))`;
}
