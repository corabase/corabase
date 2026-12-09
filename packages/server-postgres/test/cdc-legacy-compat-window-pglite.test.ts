import { afterEach, describe, expect, it } from "@jest/globals";
import { PGlite } from "@electric-sql/pglite";

import { provisionTriggerCdc, refreshInstalledCdcFunction } from "../src/services/cdc/trigger-cdc";

/**
 * The statement function's compatibility window — until when every row is
 * announced on its own, for instances of a release that attached row triggers
 * and may still be listening — was read only from the function under its new
 * name. The first boot after the rename found no such function, read "no
 * window", and wrote both functions without one: batched notifications began
 * at once, which those instances cannot read. The window is now the later of
 * the two functions'.
 */
const open: PGlite[] = [];

afterEach(async () => {
    await Promise.all(open.splice(0).map(db => db.close()));
});

const NOW = Date.parse("2026-12-08T10:00:00.000Z");
const OPEN_UNTIL = "2026-12-09T08:00:00.000Z";

/** A database a release before the rename instrumented: its statement function, by its old name, with a window open. */
async function instrumentedBeforeTheRename(): Promise<{ db: PGlite; run: (text: string) => Promise<Record<string, unknown>[]> }> {
    const db = new PGlite();
    open.push(db);
    await db.exec(`
        CREATE SCHEMA cora;
        CREATE TABLE public.songs (id int PRIMARY KEY, title text);
        CREATE FUNCTION cora.rebase_cdc_notify_statement() RETURNS trigger LANGUAGE plpgsql AS $f$
        DECLARE
            compat_until CONSTANT timestamptz := '${OPEN_UNTIL}';
        BEGIN
            RETURN NULL;
        END $f$;
        -- A table the old release instrumented and this one does not, still calling the old function.
        CREATE TABLE public.archive (id int PRIMARY KEY);
        CREATE TRIGGER rebase_cdc_statement_insert AFTER INSERT ON public.archive
            FOR EACH STATEMENT EXECUTE FUNCTION cora.rebase_cdc_notify_statement();
    `);
    // The simple query protocol, as the boot's runner: the function DDL is several statements.
    const run = async (text: string) => {
        const results = await db.exec(text);
        const rows: Record<string, unknown>[] = results[results.length - 1]?.rows ?? [];
        return rows;
    };
    return { db, run };
}

async function windowOf(db: PGlite, name: string): Promise<string | null> {
    const { rows } = await db.query<{ until: string | null }>(`
        SELECT substring(p.prosrc FROM 'compat_until CONSTANT timestamptz := ''([^'']*)''') AS until
        FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'cora' AND p.proname = '${name}'
    `);
    return rows[0]?.until ?? null;
}

describe("the row-compatibility window across the rename of the CDC functions", () => {
    it("is carried into the function under its new name when capture is provisioned", async () => {
        const { db, run } = await instrumentedBeforeTheRename();

        await provisionTriggerCdc(run, [{ schema: "public", table: "songs" }], { now: NOW });

        expect(Date.parse(await windowOf(db, "cora_cdc_notify_statement") ?? "")).toBe(Date.parse(OPEN_UNTIL));
        expect(Date.parse(await windowOf(db, "rebase_cdc_notify_statement") ?? "")).toBe(Date.parse(OPEN_UNTIL));
    });

    it("is kept on the old function when only it is installed and capture is not provisioned", async () => {
        const { db, run } = await instrumentedBeforeTheRename();

        expect(await refreshInstalledCdcFunction(run)).toBe(true);

        expect(Date.parse(await windowOf(db, "rebase_cdc_notify_statement") ?? "")).toBe(Date.parse(OPEN_UNTIL));
    });
});
