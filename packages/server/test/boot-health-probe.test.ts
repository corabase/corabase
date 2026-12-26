import { probeDataSource } from "../src/boot/driver";
import type { InitializedDataSource } from "../src/boot/driver";
import { DATABASE_PROBE_TIMEOUT_MS } from "../src/init/health";
import { fakeDataDriver } from "./helpers/server-a-fakes";

/**
 * Probing secondary data sources for health.
 *
 * The default source is covered by `backend.healthCheck()`. Everything else is
 * covered only by this, and a probe that silently never runs is worse than no
 * probe: `/health` would keep answering 200 while every collection routed to an
 * unreachable database returns 500, and an orchestrator would keep sending it
 * traffic.
 *
 * The first version of this probe looked for `connection.query`, which the
 * Postgres driver does not expose — the query lives on `connection.pool`. It
 * therefore skipped every source and reported everything healthy. Hence the
 * tests below pin *where* the probe looks.
 */
function source(connection: Partial<InitializedDataSource["connection"]>): InitializedDataSource {
    return {
        key: "analytics",
        engine: "postgres",
        driverPackage: "@corabase/server-postgres",
        bootstrapper: { type: "postgres", initializeDriver: async () => ({ driver: fakeDataDriver() }) },
        connection: connection as InitializedDataSource["connection"]
    };
}

describe("probeDataSource", () => {
    it("queries through the pool, which is where the driver puts it", async () => {
        const calls: string[] = [];
        const result = await probeDataSource(source({
            db: {},
            pool: {
                end: async () => {},
                query: async (sql: string) => {
                    calls.push(sql);
                    return {};
                }
            }
        }), undefined);

        expect(result).toEqual({ healthy: true });
        expect(calls).toEqual(["SELECT 1"]);
    });

    it("reports the failure when the source cannot answer", async () => {
        const result = await probeDataSource(source({
            db: {},
            pool: {
                end: async () => {},
                query: async () => {
                    throw new Error("ECONNREFUSED");
                }
            }
        }), undefined);

        expect(result?.healthy).toBe(false);
        expect(result?.error).toContain("ECONNREFUSED");
    });

    it("accepts a driver that exposes query directly", async () => {
        const result = await probeDataSource(source({
            db: {},
            query: async () => ({})
        }), undefined);

        expect(result).toEqual({ healthy: true });
    });

    it("returns undefined when there is no way to ask", async () => {
        // Unknown, not unhealthy — a driver that cannot be probed must not fail
        // the health check.
        expect(await probeDataSource(source({ db: {} }), undefined)).toBeUndefined();
        expect(await probeDataSource(source({ db: {},
            pool: { end: async () => {} } }), undefined)).toBeUndefined();
    });

    describe("with a driver that probes on a connection of its own", () => {
        // Every connection of the pool is serving a slow request, so its
        // `SELECT 1` never gets one.
        const busy = () => source({
            db: {},
            pool: { end: async () => {}, query: () => new Promise(() => {}) }
        });
        const admin = (probe: (timeoutMs: number) => Promise<void>) => ({ executeSql: async () => [], probe });

        it("does not wait for the busy pool", async () => {
            const timeouts: number[] = [];
            const answer = await Promise.race([
                probeDataSource(busy(), admin(async (ms) => { timeouts.push(ms); })),
                new Promise(resolve => setTimeout(resolve, 200, "still waiting for the pool"))
            ]);

            expect(answer).toEqual({ healthy: true });
            expect(timeouts).toEqual([DATABASE_PROBE_TIMEOUT_MS]);
        });

        it("is unhealthy when that probe fails", async () => {
            const down = admin(async () => { throw new Error("ECONNREFUSED"); });
            expect(await probeDataSource(busy(), down)).toEqual({ healthy: false, error: "ECONNREFUSED" });
        });
    });
});
