/**
 * The policies of a link table are the same whatever order its two tables come
 * in. `cora db push` reads the tables by slug and a boot takes the `tables`
 * array as the project wrote it, so with both ends declaring the relation the
 * two disagreed on which end is named first: every push dropped and created
 * the four policies again, and so did the boot after it.
 */
import { afterEach, describe, expect, it } from "@jest/globals";
import type { PGlite } from "@electric-sql/pglite";
import { col, defineTable, rel, type AnyTableDef, type RlsPosture } from "@corabase/types";
import { compileSchema } from "@corabase/common";

import { ensureTablePolicies } from "../src/schema/ensure-policies";
import { policyStand } from "./helpers/policy-stand";

const owned: RlsPosture = [{ operation: "all", ownerField: "ownerId" }];
const tags: AnyTableDef = defineTable("tags", {
    columns: { id: col.integer().primaryKey(), ownerId: col.text() },
    relations: { posts: rel.manyToMany((): AnyTableDef => posts, { through: "posts_tags", sourceKey: "tag_id", targetKey: "post_id" }) },
    rls: owned
});
const posts: AnyTableDef = defineTable("posts", {
    columns: { id: col.integer().primaryKey(), ownerId: col.text() },
    relations: { tags: rel.manyToMany((): AnyTableDef => tags, { through: "posts_tags", sourceKey: "post_id", targetKey: "tag_id" }) },
    rls: owned
});

let db: PGlite | undefined;
afterEach(async () => { await db?.close(); db = undefined; });

const policiesOf = async (on: PGlite) => (await on.query<{ policyname: string; oid: number; qual: string }>(
    "SELECT polname AS policyname, oid::int AS oid, pg_get_expr(polqual, polrelid) AS qual FROM pg_policy WHERE polrelid = 'posts_tags'::regclass ORDER BY 1"
)).rows;

describe("a link table both of its tables declare", () => {
    it("keeps its policies when the tables arrive in the other order", async () => {
        // By slug, as a push reads them; then as a project may list them.
        const pushed = await policyStand([posts, tags]);
        db = pushed.db;
        const before = await policiesOf(db);
        expect(before.length).toBeGreaterThan(0);

        const booted = await ensureTablePolicies(pushed.db, compileSchema([tags, posts]));
        expect({ applied: booted.policiesApplied, unchanged: booted.unchanged, failures: booted.failures })
            .toEqual({ applied: 0, unchanged: 3, failures: [] });
        // Not one was dropped and made again.
        expect(await policiesOf(db)).toEqual(before);
    }, 60_000);
});
