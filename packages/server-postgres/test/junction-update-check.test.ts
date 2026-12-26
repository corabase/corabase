/**
 * A many-to-many link is written by whoever may update the row it hangs from,
 * and an update has two clauses.
 *
 * `check` says which rows an update may leave. The junction's write policy
 * inherited a rule's `condition` alone, so a caller whose every update of a
 * row was refused by the check could still link and unlink it.
 */
import { afterEach, describe, expect, it } from "@jest/globals";
import type { PGlite } from "@electric-sql/pglite";
import { col, defineTable, policy, rel, type SecurityRule } from "@corabase/types";
import { compileSchema, resolveTableJunctions, tableJunctionRules } from "@corabase/common";

import { policyStand, runAs } from "./helpers/policy-stand";

const READ: SecurityRule = { operation: "select", access: "public" };
const OWN = policy.compare(policy.field("ownerId"), "eq", policy.authUid());
const DRAFT = policy.compare(policy.field("status"), "eq", policy.literal("draft"));
const LIVE = policy.compare(policy.field("status"), "eq", policy.literal("live"));
/** Owners edit their rows while they are drafts, and cannot make one anything else. */
const OWN_DRAFTS: SecurityRule = { operation: "update", condition: OWN, check: policy.and(OWN, DRAFT) };

const schema = (postRules: SecurityRule[]) => {
    const tags = defineTable("tags", { columns: { id: col.integer().primaryKey() }, rls: [READ] });
    const posts = defineTable("posts", {
        columns: { id: col.integer().primaryKey(), ownerId: col.text("owner_id"), status: col.text() },
        relations: { tags: rel.manyToMany(() => tags) },
        rls: [READ, ...postRules] as [SecurityRule, ...SecurityRule[]]
    });
    return [tags, posts];
};

let db: PGlite | undefined;
afterEach(async () => { await db?.close(); db = undefined; });

/** Post 1 is u1's draft, post 2 is u1's and live, post 3 is u2's draft. Which of them can u1 edit, link, unlink? */
async function editedAndLinked(postRules: SecurityRule[]): Promise<{ edits: number[]; links: number[]; unlinks: number[] }> {
    const booted = await policyStand(schema(postRules));
    db = booted.db;
    expect(booted.result.failures).toEqual([]);
    await db.exec(`
        INSERT INTO tags VALUES (1), (2);
        INSERT INTO posts VALUES (1, 'u1', 'draft'), (2, 'u1', 'live'), (3, 'u2', 'draft');
        INSERT INTO posts_tags (post_id, tag_id) VALUES (1, 1), (2, 1), (3, 1);
    `);
    const passing = async (statement: (post: number) => string): Promise<number[]> => {
        const passed: number[] = [];
        for (const post of [1, 2, 3]) {
            const rows = await runAs(booted.db, { uid: "u1", roles: ["user"] }, statement(post)).catch((err: unknown) => {
                expect(String(err)).toMatch(/row-level security/);
                return [];
            });
            if (rows.length > 0) passed.push(post);
        }
        return passed;
    };
    return {
        edits: await passing(post => `UPDATE posts SET status = status WHERE id = ${post} RETURNING 1`),
        links: await passing(post => `INSERT INTO posts_tags (post_id, tag_id) VALUES (${post}, 2) RETURNING 1`),
        unlinks: await passing(post => `DELETE FROM posts_tags WHERE post_id = ${post} AND tag_id = 1 RETURNING 1`)
    };
}
const all = (posts: number[]) => ({ edits: posts, links: posts, unlinks: posts });

describe("links from a table whose update rule states a check", () => {
    it("are written where the parent's update passes both clauses", async () => {
        expect(await editedAndLinked([OWN_DRAFTS])).toEqual(all([1]));
    }, 60_000);

    it("are held by a restrictive rule's check", async () => {
        expect(await editedAndLinked([
            { operation: "update", ownerField: "ownerId" },
            { operation: "update", mode: "restrictive", condition: policy.true(), check: DRAFT }
        ])).toEqual(all([1]));
    }, 60_000);

    // Postgres ORs each clause on its own: one rule admits the row, the other
    // the row it becomes.
    it("follow two rules of which each passes one clause", async () => {
        expect(await editedAndLinked([OWN_DRAFTS, { operation: "update", condition: policy.false(), check: LIVE }])).toEqual(all([1, 2]));
    }, 60_000);

    it("keep their policy as it was where no rule states one", () => {
        const [junction] = resolveTableJunctions(compileSchema(schema([{ operation: "update", ownerField: "ownerId" }])).map(t => t.descriptor)).values();
        const write = tableJunctionRules(junction).find(rule => rule.name === "posts_tags_default_edge_write");
        expect(write?.condition).toEqual(policy.existsIn({
            table: "posts",
            where: policy.and(policy.compare(policy.field("id"), "eq", policy.outerField("post_id")), policy.or(OWN))
        }));
    });
});
