import { describe, it, expect, jest, beforeAll, afterAll } from "@jest/globals";

jest.mock("@corabase/server", () => ({
    logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() }
}));

import { PGlite } from "@electric-sql/pglite";
import { readReplicaLagMs } from "../src/read-routing";

/**
 * How far behind a standby says it is, in the states a standby can be in.
 *
 * It said zero whenever it had replayed all it had received. When its
 * connection to the primary is lost nothing more is received, so that stayed
 * true while the primary moved on, and routed reads went on answering with
 * old rows for as long as the outage lasted.
 *
 * The statement is run as written; what it asks the server is answered by
 * stand-ins that `search_path` puts before `pg_catalog`.
 */
interface Standby {
    received: string | null;
    replayed: string | null;
    /** `pg_stat_wal_receiver`'s row: its `status`, null where the role may not see it. No row is no receiver. */
    receiver?: { status: string | null };
    /** Age of the last replayed transaction. */
    lastReplaySeconds: number | null;
    primary?: boolean;
}

describe("readReplicaLagMs", () => {
    let db: PGlite;
    beforeAll(async () => { db = new PGlite(); await db.exec("CREATE ROLE limited"); });
    afterAll(async () => { await db.close(); });

    const stand = async (s: Standby) => {
        const lsn = (value: string | null) => value === null ? "NULL::pg_lsn" : `'${value}'::pg_lsn`;
        const status = s.receiver?.status == null ? "NULL::text" : `'${s.receiver.status}'::text`;
        await db.exec(`
            RESET ROLE;
            DROP SCHEMA IF EXISTS standby CASCADE;
            CREATE SCHEMA standby;
            GRANT USAGE ON SCHEMA standby TO limited;
            CREATE FUNCTION standby.pg_is_in_recovery() RETURNS boolean LANGUAGE sql AS $$ SELECT ${!s.primary} $$;
            CREATE FUNCTION standby.pg_last_wal_receive_lsn() RETURNS pg_lsn LANGUAGE sql AS $$ SELECT ${lsn(s.received)} $$;
            CREATE FUNCTION standby.pg_last_wal_replay_lsn() RETURNS pg_lsn LANGUAGE sql AS $$ SELECT ${lsn(s.replayed)} $$;
            CREATE FUNCTION standby.pg_last_xact_replay_timestamp() RETURNS timestamptz LANGUAGE sql
                AS $$ SELECT now() - ${s.lastReplaySeconds === null ? "NULL" : `'${s.lastReplaySeconds} seconds'`}::interval $$;
            CREATE VIEW standby.pg_stat_wal_receiver AS SELECT 1 AS pid, ${status} AS status WHERE ${s.receiver !== undefined};
            SET search_path = standby, pg_catalog;
        `);
    };
    const pool = () => {
        const asked: string[] = [];
        return { asked, query: async (text: string) => { asked.push(text); return db.query<Record<string, unknown>>(text); } };
    };

    const caughtUp = { received: "0/3000060", replayed: "0/3000060", lastReplaySeconds: 600 };

    it.each<[string, Standby, number | null]>([
        ["caught up and streaming, however idle the primary", { ...caughtUp, receiver: { status: "streaming" } }, 0],
        ["the same, for a role that may not see the receiver's status", { ...caughtUp, receiver: { status: null } }, 0],
        ["caught up with what it received, and no longer receiving", caughtUp, 600_000],
        ["the same, with a receiver that is not streaming", { ...caughtUp, receiver: { status: "waiting" } }, 600_000],
        ["behind what it received", { ...caughtUp, received: "0/4000000", lastReplaySeconds: 3, receiver: { status: "streaming" } }, 3_000],
        ["restoring from an archive, with nothing ever streamed", { received: null, replayed: "0/3000060", lastReplaySeconds: 12 }, 12_000],
        ["cut off before it replayed any transaction", { ...caughtUp, lastReplaySeconds: null }, null],
        ["not a standby at all", { received: null, replayed: null, lastReplaySeconds: null, primary: true }, 0]
    ])("%s", async (_, standby, lag) => {
        await stand(standby);
        expect(await readReplicaLagMs(pool())).toBe(lag);
    });

    it("goes by the age alone where the role is refused the receiver's view, and asks for it once", async () => {
        await stand({ ...caughtUp, receiver: { status: "streaming" } });
        await db.exec("SET ROLE limited");
        const refused = pool();

        expect(await readReplicaLagMs(refused)).toBe(600_000);
        expect(await readReplicaLagMs(refused)).toBe(600_000);
        expect(refused.asked.filter(text => text.includes("pg_stat_wal_receiver"))).toHaveLength(1);
    });

    it("still fails on any other error, so the standby is left alone", async () => {
        const gone = { query: async () => { throw Object.assign(new Error("terminating connection"), { code: "57P01" }); } };
        await expect(readReplicaLagMs(gone)).rejects.toThrow("terminating connection");
    });
});
