/**
 * Tables whose names make one file or one export, introspected.
 */
import { PGlite } from "@electric-sql/pglite";
import { tableModuleNames } from "../src/schema/introspect-db-logic";
import { isDerivedJunctionPolicyName } from "../src/security/policy-drift";
import { introspectAndPlan } from "./helpers/adopted-database";

let db: PGlite;
beforeEach(async () => {
    db = new PGlite();
    await db.waitReady;
});
afterEach(async () => {
    await db.close();
});

const adopt = async (sql: string) => {
    await db.exec(sql);
    return introspectAndPlan(db);
};

describe("tables whose names make one file or one export", () => {
    it("each get their own", () => {
        expect([...tableModuleNames(["Team", "index", "team", "userProfile", "user_profile"])]).toEqual([
            ["Team", { file: "Team", identifier: "Team" }],
            ["index", { file: "index_table", identifier: "index" }],
            ["team", { file: "team_2", identifier: "team" }],
            ["userProfile", { file: "userProfile", identifier: "userProfile" }],
            ["user_profile", { file: "user_profile", identifier: "userProfile2" }]
        ]);
    });

    it("and a relation points at the one it means", async () => {
        const { generation, file } = await adopt(`
            CREATE TABLE "userProfile" (id int PRIMARY KEY);
            CREATE TABLE user_profile (id int PRIMARY KEY);
            CREATE TABLE visit (id int PRIMARY KEY, a_id int REFERENCES "userProfile", b_id int REFERENCES user_profile);`);
        expect(new Set(generation.tables.map(each => each.identifier)).size).toBe(3);
        expect(file("visit")).toContain("import { userProfile } from \"./userProfile\";");
        expect(file("visit")).toContain("import { userProfile2 } from \"./user_profile\";");
        expect(file("visit")).toMatch(/b: rel\.belongsTo\(\(\) => userProfile2/);
    });
});

describe("a join table with a name as long as Postgres takes", () => {
    it("has a policy under a name of its own for each rule", async () => {
        const name = "x".repeat(63);
        const { plan } = await adopt(`
            CREATE TABLE a (id int PRIMARY KEY); CREATE TABLE b (id int PRIMARY KEY);
            CREATE TABLE ${name} (a_id int REFERENCES a, b_id int REFERENCES b, PRIMARY KEY (a_id, b_id));`);
        const policies = plan.tables.find(table => table.table === name)?.policies.map(policy => policy.name.slice(0, 63)) ?? [];
        expect(policies.length).toBeGreaterThan(4);
        expect(new Set(policies).size).toBe(policies.length);
        // Those of the links are known as such, for a table declared since to drop.
        expect(policies.filter(policy => isDerivedJunctionPolicyName(policy, name))).toHaveLength(1);
    });
});
