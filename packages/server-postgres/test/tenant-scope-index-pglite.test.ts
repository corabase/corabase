/**
 * The tenant rule said a second time, as a condition an index serves
 * (`src/services/tenant-scope.ts`): the rows a read returns are the ones the
 * policy alone lets the caller read, for every kind of caller.
 */
import { col, defineTable } from "@corabase/types";
import type { RlsPosture, User } from "@corabase/types";
import { PgDialect } from "drizzle-orm/pg-core";
import { authContextStatement, CORABASE_USER_ROLE } from "../src/security/rls-enforcement";
import { tenantScopeCondition, type ReadCaller } from "../src/services/tenant-scope";
import { pgliteStand } from "./helpers/pglite-tables-stand";
import { testUser } from "./helpers/spg-b-fixtures";

const open: RlsPosture = [{ operation: "all", access: "public" }];
const members = defineTable("members", {
    columns: { id: col.integer().primaryKey(), userId: col.text(), userUuid: col.uuid(), org: col.text(), team: col.uuid(), hidden: col.boolean().default(false) },
    // The policy's own read of the memberships is under their rules too.
    rls: [{ operation: "select", access: "public", condition: { hidden: false } }]
});
const byText = defineTable("by_text", {
    columns: { id: col.integer().primaryKey(), org: col.text(), n: col.integer() },
    tenant: { field: "org", from: { membership: { table: "members", userField: "userId", tenantField: "org" } } },
    rls: open
});
const byUuid = defineTable("by_uuid", {
    columns: { id: col.integer().primaryKey(), team: col.uuid(), n: col.integer() },
    tenant: { field: "team", from: { membership: { table: "members", userField: "userUuid", tenantField: "team" } }, bypassRoles: ["support"] },
    rls: open
});
const byClaim = defineTable("by_claim", {
    columns: { id: col.integer().primaryKey(), shop: col.integer(), n: col.integer() },
    tenant: { field: "shop", from: { claim: "shop" } },
    rls: open
});
const bySub = defineTable("by_sub", {
    columns: { id: col.integer().primaryKey(), org: col.text(), n: col.integer() },
    tenant: { field: "org", from: { claim: "sub" } },
    rls: open
});
const tables = ["by_text", "by_uuid", "by_claim", "by_sub"];

const id = (n: number) => `0000000${n}-0000-4000-8000-00000000000a`;
const SEED = `
    SET session_replication_role = replica;
    INSERT INTO members (id, user_id, user_uuid, org, team, hidden) VALUES
        (1, 'one', '${id(1)}', 'a', '${id(5)}', false), (2, 'many', '${id(2)}', 'a', '${id(5)}', false), (3, 'many', '${id(2)}', 'b', '${id(6)}', false),
        (4, 'hid', '${id(3)}', 'c', '${id(7)}', true), (5, '${id(1)}', NULL, 'b', NULL, false), (6, '${id(2)}', NULL, 'c', NULL, false), (7, 'anonymous', NULL, 'c', '${id(7)}', false);
    INSERT INTO by_text SELECT g, (ARRAY['a','b','c',''])[1 + g % 4], g FROM generate_series(1, 40) g;
    INSERT INTO by_uuid SELECT g, ('0000000' || 5 + g % 4 || '-0000-4000-8000-00000000000a')::uuid, g FROM generate_series(1, 40) g;
    INSERT INTO by_claim SELECT g, g % 5, g FROM generate_series(1, 40) g;
    INSERT INTO by_sub SELECT g, (ARRAY['one','many','service','${id(1)}'])[1 + g % 4], g FROM generate_series(1, 40) g;
    SET session_replication_role = origin;
`;

const uids = ["one", "many", "hid", "nobody", "service", "anonymous", id(1), id(2), id(2).toUpperCase(), id(3), "it's"];
const roles = [[], ["user"], ["admin"], ["support"], ["user", "admin"], ["x,admin"], ["Admin"]];
const claims: (Record<string, unknown> | undefined)[] = [
    undefined, { shop: 2 }, { shop: "3" }, { shop: "03" }, { shop: "" }, { shop: null }, { shop: 99_999_999_999 }, { sub: "many", shop: 1 }
];
const callers: User[] = uids.flatMap(uid => roles.flatMap(held => claims.map(said => ({ ...testUser({ uid, roles: held }), ...(said ? { claims: said } : {}) }))));

describe("the tenant condition a read carries beside its policy", () => {
    let stand: Awaited<ReturnType<typeof pgliteStand>>;
    beforeAll(async () => { stand = await pgliteStand([members, byText, byUuid, byClaim, bySub], SEED, { policies: true }); });
    afterAll(async () => { await stand.close(); });

    /** The rows the policy alone lets `user` read, or that it cannot be asked. */
    const allowed = (user: User, table: string): Promise<number[] | "error"> => stand.db.transaction(async (tx) => {
        const context = authContextStatement({ uid: user.uid, roles: user.roles ?? [], claims: user.claims }, CORABASE_USER_ROLE);
        await tx.query(context.text, context.values);
        return (await tx.query<{ id: number }>(`SELECT id FROM ${table} ORDER BY id`)).rows.map(row => row.id);
    }).catch(() => "error" as const);

    it("returns the policy's rows to every kind of caller, in a list and in a count", async () => {
        const differing: string[] = [];
        let served = 0;
        for (const user of callers) for (const table of tables) {
            const expected = await allowed(user, table);
            const list = await stand.rest(user, `${table}?limit=100&orderBy=${encodeURIComponent('[{"field":"id","direction":"asc"}]')}`);
            const count = await stand.rest(user, `${table}/count`);
            const got = list.status === 200 ? (list.body.data ?? []).map(row => row.id) : "error";
            const counted = count.status === 200 ? count.body.count : "error";
            if (expected !== "error" && expected.length > 0) served++;
            if (JSON.stringify(got) !== JSON.stringify(expected) || counted !== (expected === "error" ? "error" : expected.length)) {
                differing.push(`${table} ${JSON.stringify([user.uid, user.roles, user.claims])}: ${JSON.stringify(got)} / ${counted}, not ${JSON.stringify(expected)}`);
            }
        }
        expect(differing).toEqual([]);
        expect(served).toBeGreaterThan(500);
    });

    it("is added for a caller the rule applies to, and for no other", () => {
        const condition = (table: string, caller: ReadCaller | undefined): string | undefined => {
            const runtime = stand.registry.getTable(table);
            const added = runtime?.pg && tenantScopeCondition(stand.registry, runtime, runtime.pg, caller);
            return added && new PgDialect().sqlToQuery(added).sql;
        };
        const one = { uid: "one", roles: ["user"] };
        expect(condition("by_text", one)).toBe(`"by_text"."org" = ANY(ARRAY(SELECT "org" FROM "public"."members" WHERE "user_id" = $1))`);
        expect(condition("by_claim", { ...one, claims: { shop: 2 } })).toBe(`"by_claim"."shop" = $1`);
        // No claim, no tenant.
        expect(condition("by_claim", one)).toBe("false");
        // The server's own connection, and the roles the policy lets through.
        expect(condition("by_text", undefined)).toBeUndefined();
        expect(condition("by_text", { ...one, roles: ["admin"] })).toBeUndefined();
        expect(condition("by_text", { ...one, roles: ["x,admin"] })).toBeUndefined();
        expect(condition("by_uuid", { uid: id(1), roles: ["support"] })).toBeUndefined();
        // `admin` passes only where the table does not name other roles.
        expect(condition("by_uuid", { uid: id(1), roles: ["admin"] })).toContain("ANY(ARRAY(");
        // Left to the policy: an id or a claim that is no value of the column's
        // type, and a claim the server writes itself.
        expect(condition("by_uuid", one)).toBeUndefined();
        expect(condition("by_claim", { ...one, claims: { shop: 99_999_999_999 } })).toBeUndefined();
        expect(condition("by_sub", { ...one, claims: { sub: "many" } })).toBeUndefined();
    });
});
