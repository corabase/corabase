/**
 * Writing a `hasOne` link that cannot be made is refused, and leaves the
 * current link in place.
 *
 * `updateInverseRelations` caught every error that was not an `ApiError` and
 * logged it as a warning, so a key the target's id cannot hold (`"abc"` for a
 * serial) saved the source with nothing linked and answered success. A key
 * that matched no row (or one the caller cannot see) first unlinked the row
 * that was linked, then linked none, and answered success. The deliberate
 * error for a source row with no value in `sourceKey` was swallowed the same
 * way. Now: a malformed key is a 400, a key that matches nothing a 404, an
 * empty `sourceKey` a 400 — before anything is unlinked — as the junction
 * writer refuses a write it could not make.
 *
 * A real driver over PGlite, through `withAuth`, the way every request door writes.
 */
import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { integer, pgTable, serial, varchar } from "drizzle-orm/pg-core";
import type { DataDriver } from "@corabase/types";
import type { LegacyCollectionConfig } from "@corabase/common/migrate";

import { PostgresBackendDriver } from "../src/PostgresBackendDriver";
import { FixtureTableRegistry } from "./helpers/tables";
import { RealtimeService } from "../src/services/realtimeService";
import { testUser } from "./helpers/spg-a-driver";

const ownersTable = pgTable("owners", { id: serial("id").primaryKey(), name: varchar("name"), code: varchar("code") });
const docsTable = pgTable("docs", { id: serial("id").primaryKey(), title: varchar("title"), ownerId: integer("owner_id"), ownerCode: varchar("owner_code") });

const docs: LegacyCollectionConfig = {
    name: "Docs", slug: "docs", table: "docs",
    properties: {
        id: { name: "ID", type: "number", isId: "increment" },
        title: { name: "Title", type: "string" }
    }
};
const owners: LegacyCollectionConfig = {
    name: "Owners", slug: "owners", table: "owners",
    properties: {
        id: { name: "ID", type: "number", isId: "increment" },
        name: { name: "Name", type: "string" },
        code: { name: "Code", type: "string" },
        mainDoc: { name: "Main doc", type: "relation", relation: { kind: "hasOne", target: () => docs, foreignKeyOnTarget: "owner_id" } },
        codedDoc: {
            name: "Coded doc", type: "relation",
            relation: { kind: "hasOne", target: () => docs, foreignKeyOnTarget: "owner_code", sourceKey: "code" }
        }
    }
};

let db: PGlite;
let user: DataDriver;

beforeEach(async () => {
    db = new PGlite();
    await db.waitReady;
    await db.exec(
        "CREATE TABLE owners (id serial PRIMARY KEY, name varchar, code varchar);" +
        "CREATE TABLE docs (id serial PRIMARY KEY, title varchar, owner_id integer, owner_code varchar);" +
        "INSERT INTO owners (name) VALUES ('Ada');" +
        "INSERT INTO docs (title, owner_id) VALUES ('linked', 1), ('free', NULL);"
    );
    const registry = new FixtureTableRegistry();
    registry.registerMultiple([owners, docs]);
    registry.registerPgTable(ownersTable, "owners");
    registry.registerPgTable(docsTable, "docs");
    const orm = drizzle(db, { schema: { owners: ownersTable, docs: docsTable } });
    const base = new PostgresBackendDriver(orm, new RealtimeService(orm, registry), registry);
    user = await base.withAuth(testUser("u1", ["editor"]));
});

afterEach(async () => {
    await db.close();
});

const linkedTo = async (owner: number) =>
    (await db.query<{ id: number }>("SELECT id FROM docs WHERE owner_id = $1 ORDER BY id", [owner])).rows.map(row => row.id);
const nameOf = async (owner: number) =>
    (await db.query<{ name: string }>("SELECT name FROM owners WHERE id = $1", [owner])).rows[0]?.name;

const update = (values: Record<string, unknown>) =>
    user.save({ path: "owners", id: "1", values, status: "existing" });

describe("writing a hasOne link", () => {
    it("links the row it is given, and unlinks the one before", async () => {
        await expect(update({ mainDoc: 2 })).resolves.toMatchObject({ id: 1 });
        expect(await linkedTo(1)).toEqual([2]);
    });

    it("refuses a key the target's id cannot hold, and changes nothing", async () => {
        await expect(update({ name: "Grace", mainDoc: "abc" })).rejects.toMatchObject({ statusCode: 400 });
        expect(await linkedTo(1)).toEqual([1]);
        expect(await nameOf(1)).toBe("Ada");
    });

    it("refuses a key that matches no row, and keeps the current link", async () => {
        await expect(update({ name: "Grace", mainDoc: 999 })).rejects.toMatchObject({ statusCode: 404 });
        expect(await linkedTo(1)).toEqual([1]);
        expect(await nameOf(1)).toBe("Ada");
    });

    it("refuses a create whose link matches no row, and stores no source row", async () => {
        await expect(user.save({ path: "owners", values: { name: "Lin", mainDoc: 999 }, status: "new" }))
            .rejects.toMatchObject({ statusCode: 404 });
        expect((await db.query<{ c: number }>("SELECT count(*)::int AS c FROM owners")).rows[0].c).toBe(1);
    });

    it("refuses a link from a row with no value in sourceKey", async () => {
        await expect(update({ codedDoc: 2 })).rejects.toMatchObject({ statusCode: 400 });
        expect((await db.query<{ c: number }>("SELECT count(*)::int AS c FROM docs WHERE owner_code IS NOT NULL")).rows[0].c).toBe(0);
    });
});
