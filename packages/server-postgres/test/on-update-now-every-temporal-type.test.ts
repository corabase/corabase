/**
 * `.onUpdateNow()` on every column type it is offered on.
 *
 * The touch trigger set the column through `jsonb_populate_record`, handing it
 * `now()` as JSON. JSON spells a timestamp `2026-12-08T10:10:16.197+01:00`,
 * which a `timestamptz` and a `date` read back and a `time` does not: every
 * UPDATE of a table holding `col.time().onUpdateNow()` failed with `invalid
 * input syntax for type time`, from the SDK, the panel and raw SQL alike. The
 * value is now the ISO text every temporal type reads, whatever `DateStyle`
 * and `TimeZone` the session carries.
 */
import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import { PGlite } from "@electric-sql/pglite";
import { compileSchema } from "@corabase/common";
import { col, defineTable } from "@corabase/types";
import { ensureTables } from "../src/schema/ensure-tables";
import { createTriggerStatement, setUpdatedAtFunction } from "../src/schema/plan/updated-at-trigger";

const queryable = (db: PGlite) => ({
    query: async <T = unknown>(statement: string, values?: unknown[]) => {
        const result = await db.query<T>(statement, values);
        return { rows: result.rows };
    }
});

const shifts = defineTable("shifts", {
    columns: {
        id: col.integer().primaryKey().generatedByDefaultAsIdentity(),
        name: col.text(),
        touchedTime: col.time().onUpdateNow(),
        touchedDate: col.date().onUpdateNow(),
        touchedAt: col.timestamp({ withTimezone: true }).onUpdateNow()
    },
    rls: "admin-only"
});

describe("`.onUpdateNow()` stamps every temporal type it is offered on", () => {
    let db: PGlite;

    beforeEach(async () => {
        db = new PGlite();
        await db.waitReady;
    });

    afterEach(async () => {
        await db.close();
    });

    it("lets a raw UPDATE through and stamps time, date and timestamptz", async () => {
        const outcome = await ensureTables(queryable(db), compileSchema([shifts]));
        expect(outcome.failures).toEqual([]);

        await db.exec(
            `INSERT INTO "public"."shifts" ("name", "touched_time", "touched_date", "touched_at") ` +
            `VALUES ('first', '00:00:01', '2000-01-01', '2000-01-01T00:00:00Z');`
        );
        // One transaction, so `now()` in the check is the trigger's `now()`.
        const rows = await db.transaction(async tx => {
            await tx.exec(`UPDATE "public"."shifts" SET "name" = 'second';`);
            const result = await tx.query<{ time_ok: boolean; date_ok: boolean; at_ok: boolean }>(
                `SELECT "touched_time" = now()::time AS time_ok, "touched_date" = now()::date AS date_ok, ` +
                `"touched_at" = now() AS at_ok FROM "public"."shifts";`
            );
            return result.rows;
        });
        expect(rows[0]).toEqual({ time_ok: true, date_ok: true, at_ok: true });
    });

    it("stamps timetz and timestamp without time zone under any DateStyle", async () => {
        await db.exec('CREATE SCHEMA IF NOT EXISTS "cora";');
        await db.exec(setUpdatedAtFunction());
        await db.exec(
            `CREATE TABLE "public"."clocks" (id int PRIMARY KEY, name text, a time, b timetz, c timestamp, d timestamptz, e date);`
        );
        for (const column of ["a", "b", "c", "d", "e"]) {
            await db.exec(createTriggerStatement({ schema: "public", table: "clocks", column, name: `clocks_${column}_touch` }));
        }
        await db.exec(`INSERT INTO "public"."clocks" (id, name) VALUES (1, 'x');`);

        for (const style of ["ISO, MDY", "Postgres, MDY", "SQL, DMY", "German"]) {
            await db.exec(`SET DateStyle = '${style}'; SET TIME ZONE 'Asia/Kolkata';`);
            const rows = await db.transaction(async tx => {
                await tx.exec(`UPDATE "public"."clocks" SET name = '${style}';`);
                const result = await tx.query<Record<string, boolean>>(
                    `SELECT a = now()::time AS a, b = now()::timetz AS b, c = now()::timestamp AS c, ` +
                    `d = now() AS d, e = now()::date AS e FROM "public"."clocks";`
                );
                return result.rows;
            });
            expect({ style, ...rows[0] }).toEqual({ style, a: true, b: true, c: true, d: true, e: true });
        }
    });
});
