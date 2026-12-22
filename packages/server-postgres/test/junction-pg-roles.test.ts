/**
 * A many-to-many link is written by whoever may update the row it hangs from.
 *
 * An update rule given to a database role (`pgRoles`) becomes a policy `TO`
 * that role. The junction's write policy copied the rule's condition and left
 * the role out, so a caller whose update the parent refused could still link
 * and unlink its rows.
 */
import { afterEach, describe, expect, it } from "@jest/globals";
import type { PGlite } from "@electric-sql/pglite";
import { col, defineTable, rel, type SecurityRule } from "@corabase/types";
import { compileSchema } from "@corabase/common";

import { ensureTablePolicies } from "../src/schema/ensure-policies";
import { policyStand, runAs, type PolicyStand } from "./helpers/policy-stand";

const READ: SecurityRule = { operation: "select", access: "public" };
/** Owners update their own row, but only over a connection holding `etl_writer`. */
const OWN_AS_ETL: SecurityRule = { operation: "update", ownerField: "ownerId", pgRoles: ["etl_writer"] };

type Rules = readonly [SecurityRule, ...SecurityRule[]];
const schema = (postRules: Rules, tagRules: Rules = [READ]) => {
    const tags = defineTable("tags", { columns: { id: col.integer().primaryKey(), ownerId: col.text("owner_id") }, rls: tagRules });
    const posts = defineTable("posts", {
        columns: { id: col.integer().primaryKey(), ownerId: col.text("owner_id") },
        relations: { tags: rel.manyToMany(() => tags) },
        rls: postRules
    });
    return [tags, posts];
};

let db: PGlite | undefined;
afterEach(async () => { await db?.close(); db = undefined; });

async function stand(postRules: Rules, role = true): Promise<PolicyStand> {
    const booted = await policyStand(schema(postRules), async database => {
        if (role) await database.exec("CREATE ROLE etl_writer NOLOGIN");
    });
    db = booted.db;
    await db.exec(`
        INSERT INTO tags VALUES (1, 'u1'), (2, 'u1');
        INSERT INTO posts VALUES (1, 'u1'), (2, 'u2');
        INSERT INTO posts_tags (post_id, tag_id) VALUES (1, 1);
    `);
    return booted;
}
const u1 = { uid: "u1", roles: ["user"] };
const link = (post: number, tag: number) => `INSERT INTO posts_tags (post_id, tag_id) VALUES (${post}, ${tag}) RETURNING 1`;
const UNLINK = "DELETE FROM posts_tags WHERE post_id = 1 AND tag_id = 1 RETURNING 1";
const UPDATE = "UPDATE posts SET owner_id = owner_id WHERE id = 1 RETURNING 1";

describe("links from a table whose update rule names a database role", () => {
    it("are written by the callers the parent's update admits, and nobody else", async () => {
        const { db: on, result } = await stand([READ, OWN_AS_ETL]);
        expect(result.failures).toEqual([]);

        expect(await runAs(on, u1, UPDATE)).toEqual([]);
        await expect(runAs(on, u1, link(1, 2))).rejects.toThrow(/row-level security/);
        expect(await runAs(on, u1, UNLINK)).toEqual([]);

        await on.exec("GRANT etl_writer TO cora_user");
        expect(await runAs(on, u1, UPDATE)).toHaveLength(1);
        expect(await runAs(on, u1, link(1, 2))).toHaveLength(1);
        expect(await runAs(on, u1, UNLINK)).toHaveLength(1);
        // Someone else's row stays theirs.
        await expect(runAs(on, u1, link(2, 2))).rejects.toThrow(/row-level security/);
    }, 60_000);

    it("keep the grant of a rule beside it that names none", async () => {
        const { db: on } = await stand([READ, OWN_AS_ETL, { operation: "update", roles: ["editor"] }]);
        expect(await runAs(on, { uid: "e", roles: ["editor"] }, link(2, 2))).toHaveLength(1);
        await expect(runAs(on, u1, link(1, 2))).rejects.toThrow(/row-level security/);
    }, 60_000);

    it("are written by nobody but the administrators while the database has no such role", async () => {
        const { db: on } = await stand([READ, OWN_AS_ETL], false);
        await expect(runAs(on, u1, link(1, 2))).rejects.toThrow(/row-level security/);
        expect(await runAs(on, { uid: "root", roles: ["admin"] }, link(1, 2))).toHaveLength(1);
    }, 60_000);

    it("holds for the other parent too, when it declares the link", async () => {
        const tags = defineTable("tags", {
            columns: { id: col.integer().primaryKey(), ownerId: col.text("owner_id") },
            relations: { posts: rel.manyToMany(() => posts, { through: "posts_tags", sourceKey: "tag_id", targetKey: "post_id" }) },
            rls: [READ, OWN_AS_ETL]
        });
        const posts = defineTable("posts", {
            columns: { id: col.integer().primaryKey(), ownerId: col.text("owner_id") },
            relations: { tags: rel.manyToMany(() => tags, { through: "posts_tags", sourceKey: "post_id", targetKey: "tag_id" }) },
            rls: [READ]
        });
        const booted = await policyStand([tags, posts], database => database.exec("CREATE ROLE etl_writer NOLOGIN"));
        db = booted.db;
        await db.exec("INSERT INTO tags VALUES (1, 'u1'); INSERT INTO posts VALUES (1, 'u2')");
        await expect(runAs(db, u1, link(1, 1))).rejects.toThrow(/row-level security/);
        await db.exec("GRANT etl_writer TO cora_user");
        expect(await runAs(db, u1, link(1, 1))).toHaveLength(1);
    }, 60_000);

    // A policy `TO` a role restrains that role alone, on the parent and on its links.
    it("are held by a restrictive rule for the callers it names a role of, and nobody else", async () => {
        const frozen: SecurityRule = { operation: "update", mode: "restrictive", ownerField: "ownerId", pgRoles: ["etl_writer"] };
        const { db: on } = await stand([READ, { operation: "update", access: "public" }, frozen]);
        const update = "UPDATE posts SET owner_id = owner_id WHERE id = 2 RETURNING 1";
        expect(await runAs(on, u1, update)).toHaveLength(1);
        expect(await runAs(on, u1, link(2, 2))).toHaveLength(1);

        await on.exec("GRANT etl_writer TO cora_user");
        expect(await runAs(on, u1, update)).toEqual([]);
        await expect(runAs(on, u1, link(2, 1))).rejects.toThrow(/row-level security/);
        expect(await runAs(on, u1, link(1, 2))).toHaveLength(1);
    }, 60_000);

    it("is replaced once in a database that has the policy without the role, and left alone after", async () => {
        const booted = await stand([READ, { operation: "update", ownerField: "ownerId" }]);
        const before = await booted.db.query("SELECT policyname FROM pg_policies WHERE tablename = 'posts_tags' ORDER BY 1");
        const narrowed = compileSchema(schema([READ, OWN_AS_ETL]));
        expect((await ensureTablePolicies(booted.connection, narrowed)).failures).toEqual([]);
        expect((await booted.db.query("SELECT policyname FROM pg_policies WHERE tablename = 'posts_tags' ORDER BY 1")).rows).toEqual(before.rows);
        await expect(runAs(booted.db, u1, link(1, 2))).rejects.toThrow(/row-level security/);
        expect((await ensureTablePolicies(booted.connection, narrowed)).unchanged).toBe(narrowed.length + 1);
    }, 60_000);

    // What an introspected admin rule reads as: the compiler had put it `TO cora_admin`.
    // The links of an admin-only rule are the administrators' already, role or not.
    it("are the same for an admin-only rule, whether or not it spells out the role it is given to", async () => {
        const { db: on, connection } = await stand([READ, { operation: "update", roles: ["admin"] }]);
        const links = () => on.query("SELECT policyname, roles::text, qual, with_check FROM pg_policies WHERE tablename = 'posts_tags' ORDER BY 1");
        const before = await links();
        const readBack = compileSchema(schema([READ, { operation: "update", roles: ["admin"], pgRoles: ["cora_admin"] }]));
        expect((await ensureTablePolicies(connection, readBack)).failures).toEqual([]);
        expect((await links()).rows).toEqual(before.rows);
        await expect(runAs(on, u1, link(1, 2))).rejects.toThrow(/row-level security/);
        expect(await runAs(on, { uid: "root", roles: ["admin"] }, link(1, 2))).toHaveLength(1);
    }, 60_000);
});
