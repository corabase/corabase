/**
 * A view whose query still names the pre-0.40 schema (`rebase.users`, what
 * every view reading the default users table said) is created with `cora.` in
 * its place, as rule SQL and `backend/sql` files are.
 *
 * It was emitted verbatim: on a database 0.40 created (no `rebase` schema, or
 * one without views over the app's tables) `CREATE VIEW … JOIN rebase.users`
 * failed with 42P01 and took boot and `db push` down with it.
 *
 * The view's hash stays the hash of the text the author wrote, as the
 * `backend/sql` ledger keeps a file's own hash: a view created before the move
 * (bound by OID, so it already reads `cora.users`) is not dropped and
 * recreated because of the rewrite, and a second plan is empty.
 */
import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import { PGlite } from "@electric-sql/pglite";
import type { LegacyCollectionConfig } from "@corabase/common/migrate";
import { renderViewsDdl } from "../src/schema/plan/render-ddl";
import { viewLegacyReferenceWarnings } from "../src/schema/plan/plan-schema";
import { ensureTables } from "../src/schema/ensure-tables";
import { compileSet, planCollections } from "./helpers/plan-tables";

const songs: LegacyCollectionConfig = {
    slug: "songs", name: "Songs", table: "songs",
    securityRules: [{ operation: "select", roles: ["admin"] }],
    properties: {
        id: { type: "number", name: "Id", isId: "increment" },
        artist: { type: "string", name: "Artist" },
        user_id: { type: "string", name: "User" }
    }
};

const QUERY = "SELECT s.artist, u.email FROM songs s JOIN rebase.users u ON u.id = s.user_id";

const byUser: LegacyCollectionConfig = {
    slug: "by_user", name: "by_user", table: "by_user",
    view: { query: QUERY },
    properties: { artist: { type: "string", name: "Artist", isId: true }, email: { type: "string", name: "Email" } }
};

/** What 0.39, 0.40 and 0.41 stored as this view's comment: the hash of the authored text. Frozen. */
const SHIPPED_HASH = "f8b4947e23bd7e4c";

describe("a view whose query names rebase.<table>", () => {
    const plan = planCollections([songs, byUser]);
    const [view] = plan.views;

    it("is created with cora.<table> in its place", () => {
        const ddl = renderViewsDdl(plan);
        expect(ddl).toContain("JOIN cora.users u");
        expect(ddl).not.toMatch(/rebase\.users/);
    });

    it("keeps the hash a release before the rewrite stored", () => {
        expect(view.hash).toBe(SHIPPED_HASH);
    });

    it("names the view and what it reached through the old schema, once", () => {
        expect(viewLegacyReferenceWarnings(plan)).toEqual([
            expect.stringMatching(/^The view public\.by_user names rebase\.users, .*cora/)
        ]);
    });

    describe("on a database", () => {
        let db: PGlite;
        beforeEach(async () => {
            db = new PGlite();
            await db.exec(`
                CREATE SCHEMA cora;
                CREATE TABLE cora.users (id text PRIMARY KEY, email text);
                CREATE TABLE songs (id serial PRIMARY KEY, artist text, user_id text);
                INSERT INTO cora.users VALUES ('u1', 'ada@example.com');
                INSERT INTO songs (artist, user_id) VALUES ('Nina', 'u1');
            `);
        });
        afterEach(async () => { await db.close(); });

        const viewOid = async () =>
            (await db.query<{ oid: number }>("SELECT 'public.by_user'::regclass::oid AS oid")).rows[0].oid;

        it("created by this release: the view is created, reads, and a second apply leaves it alone", async () => {
            const ddl = renderViewsDdl(plan);
            await db.exec(ddl);
            const { rows } = await db.query<{ artist: string; email: string }>("SELECT artist, email FROM public.by_user");
            expect(rows).toEqual([{ artist: "Nina", email: "ada@example.com" }]);
            const before = await viewOid();
            await db.exec(renderViewsDdl(planCollections([songs, byUser])));
            expect(await viewOid()).toBe(before);
        });

        it("boot creates the view, and says once which view named the old schema", async () => {
            const queryable = { query: async <T = unknown>(sql: string) => ({ rows: (await db.query<T>(sql)).rows }) };
            const said: string[] = [];
            const tables = compileSet([songs, byUser]);
            await ensureTables(queryable, tables, message => said.push(message));
            await ensureTables(queryable, tables, message => said.push(message));
            const { rows } = await db.query<{ email: string }>("SELECT email FROM public.by_user");
            expect(rows).toEqual([{ email: "ada@example.com" }]);
            expect(said.filter(message => message.includes("names rebase.users"))).toHaveLength(1);
        });

        it("created before the rewrite (aged): the view a release created is kept", async () => {
            // As a pre-0.40 boot left it once the schema was renamed under it:
            // bound by OID to what is now cora.users, comment from the authored text.
            await db.exec(`
                CREATE VIEW public.by_user WITH (security_invoker = true) AS
                SELECT s.artist, u.email FROM songs s JOIN cora.users u ON u.id = s.user_id;
                COMMENT ON VIEW public.by_user IS 'rebase:view:${SHIPPED_HASH}';
            `);
            const before = await viewOid();
            await db.exec(renderViewsDdl(plan));
            expect(await viewOid()).toBe(before);
        });
    });
});

describe("viewLegacyReferenceWarnings", () => {
    it("says nothing for a view that names only cora", () => {
        const clean = { ...byUser, view: { query: QUERY.replace("rebase.users", "cora.users") } };
        expect(viewLegacyReferenceWarnings(planCollections([songs, clean]))).toEqual([]);
    });
});
