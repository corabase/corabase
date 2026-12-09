/**
 * A boot that cannot rename or drop an index says what that costs, and goes on.
 *
 * Both actions only change which name an identical index is under: the
 * definition the table declares is there either way, so no query reads
 * differently. A failed pre-0.40 twin drop was recorded but logged as "Could
 * not add foreign key", and a failed adoption rename was not survivable at all
 * (the boot threw) while its message said the boot would build the declared
 * index beside it, which no plan does.
 */
import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import { PGlite } from "@electric-sql/pglite";
import type { LegacyCollectionConfig } from "@corabase/common/migrate";
import { ensureTables } from "../src/schema/ensure-tables";
import { describeEnsureFailure } from "../src/PostgresBootstrapper";
import { compileSet, planCollections } from "./helpers/plan-tables";

const members: LegacyCollectionConfig = {
    slug: "members", name: "Members", table: "members", schema: "rebase",
    indexes: [{ on: ["email"], reason: "look a member up by email" }],
    properties: {
        id: { type: "string", name: "Id", isId: "uuid" },
        email: { type: "string", name: "Email" }
    }
};

/** What 0.39 named the index (see `index-adoption-legacy-schema.test.ts`). */
const PRE_040_NAME = "members_email_ix_2275736";
const [spec] = planCollections([members]).tables[0].indexes;
const tables = compileSet([members]);

describe("a failed index rename or twin drop at boot", () => {
    let db: PGlite;
    /** The database, refusing every `ALTER INDEX` and `DROP INDEX` as a role that does not own the table would. */
    const refusing = () => ({
        query: async <T = unknown>(sql: string) => {
            if (/^\s*(ALTER|DROP)\s+INDEX/i.test(sql)) throw new Error("must be owner of index");
            return { rows: (await db.query<T>(sql)).rows };
        }
    });
    const plain = () => ({ query: async <T = unknown>(sql: string) => ({ rows: (await db.query<T>(sql)).rows }) });

    beforeEach(async () => {
        db = new PGlite();
        await db.exec("CREATE SCHEMA cora;");
        await ensureTables(plain(), tables);
        await db.exec(`ALTER INDEX cora."${spec.indexName}" RENAME TO "${PRE_040_NAME}"`);
    });
    afterEach(async () => { await db.close(); });

    it("a rename is recorded and the boot goes on, and the message says the index keeps serving under its own name", async () => {
        const outcome = await ensureTables(refusing(), tables);
        expect(outcome.failures.map(failure => failure.kind)).toEqual(["rename-index"]);
        const message = describeEnsureFailure(outcome.failures[0]);
        expect(message).toContain("cora.members");
        expect(message).toMatch(/keeps serving/);
        expect(message).not.toMatch(/built beside it/);
    });

    it("a twin drop is described as the twin it is, not as a foreign key", async () => {
        await db.exec(`CREATE INDEX "${spec.indexName}" ON cora.members (email)`);
        const outcome = await ensureTables(refusing(), tables);
        expect(outcome.failures.map(failure => failure.kind)).toEqual(["drop-index"]);
        const message = describeEnsureFailure(outcome.failures[0]);
        expect(message).toMatch(/pre-0\.40/);
        expect(message).not.toMatch(/foreign key/);
    });
});
