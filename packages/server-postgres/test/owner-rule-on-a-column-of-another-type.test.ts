/**
 * An owner rule on a column the database holds as another type than declared.
 *
 * A boot never changes a column's type: it warns and serves the table. The rule
 * casts the caller's id to the declared type, so on a `text` column declared
 * `uuid` the policy was refused (`operator does not exist: text = uuid`) after
 * the one that had served it was dropped, and owners lost their rows.
 */
import { afterEach, describe, expect, it } from "@jest/globals";
import type { PGlite } from "@electric-sql/pglite";
import { col, defineTable, policy, rel, type AnyTableDef } from "@corabase/types";

import { ensureTablePolicies } from "../src/schema/ensure-policies";
import { policyStand, runAs } from "./helpers/policy-stand";

const ME = "0000000a-aaaa-4000-8000-00000000000f";
const OTHER = "0000000b-aaaa-4000-8000-00000000000f";

let db: PGlite | undefined;
afterEach(async () => { await db?.close(); db = undefined; });

const labels = defineTable("labels", { columns: { id: col.integer().primaryKey() }, rls: [{ operation: "select", access: "public" }] });
const tables = (owner: () => ReturnType<typeof col.uuid> | ReturnType<typeof col.text> | ReturnType<typeof col.integer>): AnyTableDef[] => [
    labels,
    defineTable("docs", {
        columns: { id: col.integer().primaryKey(), ownerId: owner() },
        relations: { labels: rel.manyToMany(() => labels) },
        rls: [{ operations: ["select", "update"], ownerField: "ownerId" }]
    }),
    // Reads the owner through the other table.
    defineTable("notes", {
        columns: { id: col.integer().primaryKey(), docId: col.integer("doc_id") },
        rls: [{ operation: "select", condition: policy.existsIn({ table: "docs", where: policy.and(
            policy.compare(policy.field("id"), "eq", policy.outerField("docId")),
            policy.compare(policy.field("ownerId"), "eq", policy.authUid())) }) }]
    })
];

describe.each([
    ["uuid", "text", () => col.uuid("owner_id"), ME, OTHER],
    ["uuid", "varchar(40)", () => col.uuid("owner_id"), ME, OTHER],
    ["integer", "text", () => col.integer("owner_id"), "7", "8"],
    ["integer", "numeric", () => col.integer("owner_id"), "7", "8"],
    ["uuid", "uuid", () => col.uuid("owner_id"), ME, OTHER]
])("declared %s, held as %s", (_declared, held, owner, me, other) => {
    it("admits the owner's rows, and the next boot changes nothing", async () => {
        const defs = tables(owner);
        const stand = await policyStand(defs, on => on.exec(`
            ALTER TABLE docs ALTER COLUMN owner_id TYPE ${held} USING owner_id::text::${held};
            INSERT INTO docs VALUES (1, '${me}'), (2, '${other}'), (3, NULL);
            INSERT INTO labels VALUES (1); INSERT INTO docs_labels VALUES (1, 1), (2, 1);
            INSERT INTO notes VALUES (1, 1), (2, 2), (3, 3);
        `));
        db = stand.db;
        expect(stand.result.failures).toEqual([]);

        const caller = { uid: me, roles: ["user"] };
        expect(await runAs(db, caller, "SELECT id FROM docs")).toEqual([{ id: 1 }]);
        expect(await runAs(db, caller, "SELECT id FROM notes")).toEqual([{ id: 1 }]);
        expect(await runAs(db, caller, "UPDATE docs SET owner_id = owner_id RETURNING id")).toEqual([{ id: 1 }]);
        // The links of a document are its owner's to change.
        expect(await runAs(db, caller, "DELETE FROM docs_labels RETURNING 1 AS gone")).toEqual([{ gone: 1 }]);

        const again = await ensureTablePolicies(stand.connection, stand.compiled);
        expect({ applied: again.policiesApplied, unchanged: again.unchanged }).toEqual({ applied: 0, unchanged: 4 });
    }, 60_000);
});
