import { describe, expect, it, jest } from "@jest/globals";
import type { DataDriver } from "@corabase/types";
import { scopeDataDriver, supportsRlsScoping } from "../src/auth/rls-scope";
import { driverServing, driverServingAll, routeByTable } from "../src/services/routed-driver";
import { LEAVES_WITH_CLIENT, tellOfClient } from "../src/utils/leave-with-client";
import { fakeDataDriver } from "./helpers/server-b-fakes";

/** One driver over the default database and `analytics`, where `events` is. */
function routed(main: DataDriver, analytics: DataDriver): DataDriver {
    return routeByTable({
        defaultDriver: main,
        all: [main, analytics],
        serving: path => path.split("/")[0] === "events" ? analytics : main
    });
}

describe("a driver over several databases", () => {
    it("sends each operation to the database of its table, however it names it", async () => {
        const [main, analytics] = ["main", "analytics"].map(key => fakeDataDriver({
            key,
            fetchCollection: async () => [{ from: key }],
            checkUniqueField: async () => key === "analytics",
            delete: jest.fn(async () => {})
        }));
        const driver = routed(main, analytics);

        expect(await driver.fetchCollection({ path: "events" })).toEqual([{ from: "analytics" }]);
        expect(await driver.fetchCollection({ path: "posts" })).toEqual([{ from: "main" }]);
        expect(await driver.checkUniqueField("events/1/notes", "title", "x")).toBe(true);
        await driver.delete({ row: { id: 1, path: "events" } });
        expect(analytics.delete).toHaveBeenCalledTimes(1);
        expect(main.delete).not.toHaveBeenCalled();
        expect(driver.key).toBe("main");
        expect(driverServing(driver, "events")).toBe(analytics);
        expect(driverServing(main, "events")).toBe(main);
    });

    it("answers 501 for an operation that database's driver does not have", () => {
        const driver = routed(fakeDataDriver({ count: async () => 1 }), fakeDataDriver({ count: undefined }));
        expect(() => driver.count?.({ path: "events" })).toThrow(expect.objectContaining({ statusCode: 501, code: "NOT_SUPPORTED" }));
    });

    it("tells every database's driver whose client it serves, but one that has no use for it", () => {
        const told = jest.fn();
        const signal = () => new AbortController().signal;
        const driver = routed(fakeDataDriver(), Object.assign(fakeDataDriver(), { [LEAVES_WITH_CLIENT]: told }));
        tellOfClient(driver, signal);
        expect(told.mock.calls).toEqual([[signal]]);
    });

    it("refuses one batch over two databases", () => {
        const [main, analytics] = [fakeDataDriver(), fakeDataDriver()];
        const driver = routed(main, analytics);
        expect(driverServingAll(driver, ["events", "events"])).toBe(analytics);
        expect(() => driverServingAll(driver, ["events", "posts"]))
            .toThrow(expect.objectContaining({ statusCode: 400, code: "BATCH_UNSUPPORTED" }));
    });

    it("reads together what is in the default database, and another's table where that is", async () => {
        const snapshot = fakeDataDriver({ fetchCollection: async () => [{ from: "snapshot" }] });
        const main = fakeDataDriver({ readTogether: work => work(snapshot) });
        const analytics = fakeDataDriver({ fetchCollection: async () => [{ from: "analytics" }] });
        expect(await routed(main, analytics).readTogether!(together => Promise.all([
            together.fetchCollection({ path: "posts" }), together.fetchCollection({ path: "events" })
        ]))).toEqual([[{ from: "snapshot" }], [{ from: "analytics" }]]);
    });

    it("scopes every database to the caller, and runs none unscoped", async () => {
        const scopable = (key: string) => Object.assign(fakeDataDriver({ key }), {
            withAuth: async ({ uid }: { uid: string }) => fakeDataDriver({ fetchCollection: async () => [{ from: key, as: uid }] })
        });
        const scoped = await scopeDataDriver(routed(scopable("main"), scopable("analytics")), { uid: "ann", roles: [] });
        expect(await scoped.fetchCollection({ path: "events" })).toEqual([{ from: "analytics", as: "ann" }]);
        expect(await scoped.fetchCollection({ path: "posts" })).toEqual([{ from: "main", as: "ann" }]);
    });

    it("scopes the databases that can be, when the default one cannot", async () => {
        const analytics = Object.assign(fakeDataDriver({ fetchCollection: async () => [{ as: "the owner" }] }), {
            withAuth: async ({ uid }: { uid: string }) => fakeDataDriver({ fetchCollection: async () => [{ as: uid }] })
        });
        const scoped = await scopeDataDriver(routed(fakeDataDriver(), analytics), { uid: "ann", roles: [] });
        expect(await scoped.fetchCollection({ path: "events" })).toEqual([{ as: "ann" }]);
        expect(driverServingAll(scoped, ["events"])).not.toBe(analytics);
        // None can: nothing here claims to be the caller's.
        expect(supportsRlsScoping(routed(fakeDataDriver(), fakeDataDriver()))).toBe(false);
    });
});
