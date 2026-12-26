/**
 * `cora cloud db query` on a database whose own `DateStyle` is another: the day
 * it reports is the day the row has. Over a real connection, since it is the
 * driver that reads a day from its text.
 */
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { managedUrl } from "../../dev-db/daemon";
import { findFreePort } from "../../dev-db/state";
import { runSql } from "./db-query";

describe("SQL run on a database with DateStyle German", () => {
    let close: Array<() => Promise<void>> = [];
    let client: pg.Client;

    beforeAll(async () => {
        const { PGlite } = await import("@electric-sql/pglite");
        const { PGLiteSocketServer } = await import("@electric-sql/pglite-socket");
        const db = await PGlite.create();
        const port = await findFreePort();
        const server = new PGLiteSocketServer({ db, port, host: "127.0.0.1" });
        await server.start();
        client = new pg.Client({ connectionString: managedUrl(port) });
        await client.connect();
        close = [() => client.end(), () => server.stop(), () => db.close()];
        await client.query("SET DateStyle = 'German, DMY'; SET IntervalStyle = 'iso_8601'");
    });
    afterAll(async () => { for (const step of close) await step(); });

    it("reports the day and the interval it holds, and reads a day with its month where the database has it", async () => {
        const [result] = await runSql(client, "SELECT '2026-02-03'::date AS day, '03/02/2026'::date AS read, '1 day 02:00'::interval::text AS span");
        const day = new Date(2026, 1, 3);
        expect(result.rows).toEqual([{ day, read: day, span: "1 day 02:00:00" }]);
    });
});
