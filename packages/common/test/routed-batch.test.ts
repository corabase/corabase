import { buildSdkData } from "../src/data/sdk-data";
import { buildRoutedSdkData } from "../src/data/buildRoutedSdkData";
import { CorabaseClientError, DataDriver, CorabaseSdkData } from "@corabase/types";

/**
 * `data.batch()` through the routing proxy a project with a second database
 * gets for `corabase.dataAsAdmin` and the admin's `context.data`.
 *
 * The proxy forwarded `table` and table names only, so `batch` was read as a
 * table called "batch" and `data.batch(…)` threw "data.batch is not a
 * function" — in exactly the projects that declare a second database. A cron
 * applying a scheduled release in one transaction met it first.
 */

function batchRecordingDriver() {
    const batches: { op: string; path: string }[][] = [];
    const driver: DataDriver = {
        fetchCollection: jest.fn().mockResolvedValue([]),
        fetchOne: jest.fn(),
        save: jest.fn(),
        delete: jest.fn(),
        checkUniqueField: jest.fn(),
        batchWrite: jest.fn().mockImplementation(async ({ operations }: { operations: { op: string; path: string }[] }) => {
            batches.push(operations.map(({ op, path }) => ({ op, path })));
            return operations.map(() => null);
        })
    };
    return { driver, batches };
}

function routedOver() {
    const main = batchRecordingDriver();
    const analytics = batchRecordingDriver();
    const data = buildRoutedSdkData<CorabaseSdkData>({
        defaultData: buildSdkData(main.driver),
        sources: { analytics: buildSdkData(analytics.driver) },
        resolveKey: (slug) => (slug === "events" || slug === "page_views" ? "analytics" : undefined)
    });
    return { data, main, analytics };
}

describe("buildRoutedSdkData: batch", () => {
    it("is a function, not a table called batch", () => {
        const { data } = routedOver();
        expect(typeof data.batch).toBe("function");
    });

    it("sends a batch on the default database's tables to the default driver, in one call", async () => {
        const { data, main, analytics } = routedOver();
        const result = await data.batch([
            { op: "update", table: "posts", id: "p1", values: { title: "v2" } },
            { op: "delete", table: "postDrafts", id: "d1" }
        ]);
        expect(main.batches).toEqual([[{ op: "update", path: "posts" }, { op: "delete", path: "post_drafts" }]]);
        expect(analytics.batches).toEqual([]);
        expect(result.meta.operations).toBe(2);
    });

    it("sends a batch on another database's tables to that database's driver", async () => {
        const { data, main, analytics } = routedOver();
        await data.batch([
            { op: "create", table: "events", values: { name: "a" } },
            { op: "create", table: "pageViews", values: { path: "/" } }
        ]);
        expect(analytics.batches).toEqual([[{ op: "create", path: "events" }, { op: "create", path: "page_views" }]]);
        expect(main.batches).toEqual([]);
    });

    it("refuses a batch that spans two databases, writing nothing", async () => {
        const { data, main, analytics } = routedOver();
        const attempt = data.batch([
            { op: "update", table: "posts", id: "p1", values: { title: "v2" } },
            { op: "create", table: "events", values: { name: "published" } }
        ]);
        await expect(attempt).rejects.toBeInstanceOf(CorabaseClientError);
        await expect(attempt).rejects.toMatchObject({ code: "BATCH_UNSUPPORTED" });
        await expect(attempt).rejects.toThrow(/one transaction in one database/);
        expect(main.batches).toEqual([]);
        expect(analytics.batches).toEqual([]);
    });

    it("answers an empty batch without a write", async () => {
        const { data, main } = routedOver();
        await expect(data.batch([])).resolves.toEqual({ data: [], meta: { operations: 0 } });
        expect(main.batches).toEqual([]);
    });

    it("still routes table access as before", async () => {
        const { data, main, analytics } = routedOver();
        await data.table("events").find();
        await data.table("posts").find();
        expect(analytics.driver.fetchCollection).toHaveBeenCalledTimes(1);
        expect(main.driver.fetchCollection).toHaveBeenCalledTimes(1);
    });
});
