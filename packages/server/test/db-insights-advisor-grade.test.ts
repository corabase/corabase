/**
 * The Database view's security advisor, grading what a policy gives away on
 * this server: anonymous or signed in, read or write, columns kept back or not.
 *
 * The findings come from the real checks of `@corabase/rls-check`; only the
 * database is written by hand, as an untouched scaffold leaves it.
 */
import { runChecks } from "../../rls-check/src/checks";
import { remediationFor } from "../../rls-check/src/remediation";
import type { DbPolicy, DbRole, DbSnapshot } from "../../rls-check/src/types";
import { col, defineAuthTable, defineTable, type AnyTableDef, type SQLAdmin, type RlsPosture } from "@corabase/types";
import { createDbInsightsRoutes, type AdvisorFinding } from "../src/baas/db-insights-routes";
import { compileSchemaDefs } from "../src/schema/load-schema";

const role = (name: string, spec: Partial<DbRole> = {}): DbRole => ({
    name, canLogin: false, superuser: false, bypassRls: false, memberOf: [], ...spec
});

const policy = (table: string, spec: Partial<DbPolicy> = {}): DbPolicy => ({
    schema: "public", table, name: `${table}_select`, permissive: true, roles: ["public"],
    command: "SELECT", using: "true", withCheck: null, ...spec
});

function database(tables: string[], policies: DbPolicy[], overrides: Partial<DbSnapshot> = {}): DbSnapshot {
    return {
        serverVersionNum: 180000,
        serverVersion: "18.0",
        currentRole: "postgres",
        scannerIsPrivileged: true,
        schemas: ["public"],
        exposedRoles: ["PUBLIC", "cora_user"],
        requestRoles: ["cora_user"],
        platform: "corabase",
        relations: tables.map(name => ({
            schema: "public", name, kind: "table", owner: "postgres", rlsEnabled: true, rlsForced: false,
            columns: [{ name: "id", type: "uuid", notNull: true, isPrimaryKey: true }], estimatedRows: -1
        })),
        policies,
        roles: [role("postgres", { canLogin: true, superuser: true, bypassRls: true }), role("cora_user")],
        grants: tables.map(table => ({
            schema: "public", table, grantee: "cora_user", privileges: ["SELECT", "INSERT", "UPDATE", "DELETE"]
        })),
        views: [],
        foreignKeys: [],
        routines: [],
        ...overrides
    };
}

const openRead: RlsPosture = [{ operation: "select", access: "public" }];
const tags = (rls: RlsPosture = openRead) => defineTable("tags", { columns: { id: col.uuid().primaryKey(), name: col.text() }, rls });

async function advise(snapshot: DbSnapshot, tables: AnyTableDef[], authRequired?: boolean): Promise<AdvisorFinding[]> {
    const admin: SQLAdmin = { executeSql: async () => [] };
    const { descriptors } = compileSchemaDefs(tables);
    const routes = createDbInsightsRoutes({
        admin,
        getServedTables: () => descriptors,
        ...(authRequired === undefined ? {} : { authRequired }),
        loadRlsCheck: async () => ({
            introspectWith: async () => ({ snapshot, diagnostics: { degraded: [] } }),
            runChecks: () => runChecks(snapshot),
            remediationFor: (_snapshot, finding) => {
                const own = runChecks(snapshot).find(candidate => candidate.id === finding.id && candidate.title === finding.title);
                if (!own) throw new Error(`no finding ${finding.id}`);
                return remediationFor(snapshot, own);
            }
        })
    });
    const body: { findings: AdvisorFinding[] } = await (await routes.request("/advisors")).json();
    return body.findings.filter(finding => finding.category === "security");
}

const openReadOf = (findings: AdvisorFinding[]) => {
    const found = findings.filter(finding => finding.check.startsWith("policy-"));
    expect(found).toHaveLength(1);
    return found[0];
};

describe("the security advisor on a table everyone may read", () => {
    it("is low when a token is needed: every signed-in user, as declared", async () => {
        const finding = openReadOf(await advise(database(["tags"], [policy("tags")]), [tags()]));
        expect(finding.severity).toBe("low");
        expect(finding.title).toBe("Every signed-in user can read every row of public.tags");
        expect(finding.detail).toContain("A request without a token is refused");
        expect(finding.table).toBe("public.tags");
    });

    it("is medium when the API answers without a token", async () => {
        const finding = openReadOf(await advise(database(["tags"], [policy("tags")]), [tags()], false));
        expect(finding.severity).toBe("medium");
        expect(finding.title).toBe("Anyone can read every row of public.tags, signed in or not");
    });

    it("is one step worse when the table has columns the API keeps back, and names them", async () => {
        const table = defineTable("staff", {
            columns: { id: col.uuid().primaryKey(), ssn: col.text().private(), salary: col.integer().access({ read: ["hr"] }) },
            rls: openRead
        });
        const signedIn = openReadOf(await advise(database(["staff"], [policy("staff")]), [table]));
        expect(signedIn.severity).toBe("medium");
        expect(signedIn.detail).toContain("`ssn`, `salary`");
        expect(openReadOf(await advise(database(["staff"], [policy("staff")]), [table], false)).severity).toBe("high");
    });
});

describe("the security advisor keeps the alarm", () => {
    it("on a write anyone can make", async () => {
        const table = tags([{ operation: "all", access: "public" }]);
        for (const command of ["ALL", "UPDATE", "DELETE"] as const) {
            const finding = openReadOf(await advise(database(["tags"], [policy("tags", { command })]), [table]));
            expect([command, finding.severity]).toEqual([command, "critical"]);
        }
    });

    it("on an open read the table does not declare", async () => {
        const owned = tags([{ operation: "select", roles: ["editor"] }]);
        expect(openReadOf(await advise(database(["tags"], [policy("tags")]), [owned])).severity).toBe("critical");
        // Signed-in callers were declared; everyone is more than that.
        const signedIn = tags([{ operation: "select", access: "authenticated" }]);
        expect(openReadOf(await advise(database(["tags"], [policy("tags")]), [signedIn])).severity).toBe("critical");
    });

    it("on a table the server does not serve", async () => {
        expect(openReadOf(await advise(database(["leads"], [policy("leads")]), [tags()])).severity).toBe("critical");
    });

    it("on the auth table, whoever declared it", async () => {
        const users = defineAuthTable("users", {
            columns: { id: col.uuid().primaryKey(), email: col.text().notNull() },
            rls: openRead
        });
        const [descriptor] = compileSchemaDefs([users]).descriptors;
        const snapshot = database([descriptor.table], [policy(descriptor.table, { schema: descriptor.schema })], { schemas: [descriptor.schema] });
        snapshot.relations[0].schema = descriptor.schema;
        snapshot.grants[0].schema = descriptor.schema;
        expect(openReadOf(await advise(snapshot, [users])).severity).toBe("critical");
    });

    it("where another API reaches the same table without this server", async () => {
        const supabase = database(["tags"], [policy("tags")], {
            platform: "supabase",
            exposedRoles: ["PUBLIC", "anon", "cora_user"]
        });
        supabase.roles.push(role("anon"));
        supabase.grants.push({ schema: "public", table: "tags", grantee: "anon", privileges: ["SELECT"] });
        expect(openReadOf(await advise(supabase, [tags()])).severity).toBe("critical");
    });
});

describe("the security advisor on a table whose owner is exempt from its policies", () => {
    const exempt = (findings: AdvisorFinding[]) => findings.filter(finding => finding.check === "rls-enabled-not-forced");
    const plainOwner = role("postgres", { canLogin: true });

    it.each([
        ["a superuser", role("postgres", { canLogin: true, superuser: true, bypassRls: true })],
        ["an ordinary login", plainOwner]
    ])("is information when the owner is the server's own connection, %s", async (_name, owner) => {
        const [finding, ...rest] = exempt(await advise(database(["tags"], [], { roles: [owner, role("cora_user")] }), [tags("admin-only")]));
        expect(rest).toEqual([]);
        expect(finding.severity).toBe("info");
        expect(finding.detail).toContain("each one runs as cora_user");
        expect(finding.remediationSql).toBeUndefined();
    });

    it("stays high when something else logs in with the owner's rights", async () => {
        const roles = [plainOwner, role("cora_user"), role("reporting", { canLogin: true, memberOf: ["postgres"] })];
        expect(exempt(await advise(database(["tags"], [], { roles }), [tags("admin-only")]))[0].severity).toBe("high");
        const elsewhere = database(["tags"], [], { roles: [plainOwner, role("cora_user"), role("app", { canLogin: true })], currentRole: "app" });
        expect(exempt(await advise(elsewhere, [tags("admin-only")]))[0].severity).toBe("high");
    });

    it("stays critical when requests hold the owner's rights", async () => {
        const roles = [plainOwner, role("cora_user", { memberOf: ["postgres"] })];
        expect(exempt(await advise(database(["tags"], [], { roles }), [tags("admin-only")]))[0].severity).toBe("critical");
    });
});
