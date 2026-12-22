import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { Hono } from "hono";
import { col, defineTable, type DataDriver } from "@corabase/types";
import { RestApiGenerator } from "../src/api/rest/api-generator";
import { errorHandler } from "../src/api/errors";
import type { HonoEnv } from "../src/api/types";
import { compileSchemaDefs } from "../src/schema/load-schema";
import { fakeDataDriver } from "./helpers/server-b-fakes";

/**
 * The tenant column is NOT NULL, and a create may still leave it out: the
 * driver stamps the caller's tenant, or answers `TENANT_REQUIRED`. Refusing it
 * as a missing required column here would stop the write before it is asked.
 */
describe("a create that leaves out its tenant", () => {
    const posts = defineTable("posts", {
        columns: {
            id: col.uuid().primaryKey().defaultRandom(),
            siteId: col.text().notNull(),
            title: col.text().notNull()
        },
        tenant: { field: "siteId", from: { claim: "site_id" } },
        rls: [{ operation: "all", access: "authenticated" }]
    });

    const save = jest.fn(async () => ({ id: "p1", siteId: "s1", title: "Hello" }));
    const saveMany = jest.fn(async () => [{ id: "p1", siteId: "s1", title: "Hello" }]);

    beforeEach(() => {
        save.mockClear();
        saveMany.mockClear();
    });

    const send = (method: string, path: string, body: unknown) => {
        const driver: DataDriver = fakeDataDriver({ save, saveMany, fetchOne: jest.fn(async () => ({ id: "p1", siteId: "s1", title: "Hello" })) });
        const app = new Hono<HonoEnv>();
        app.onError(errorHandler);
        app.use("/*", async (c, next) => {
            c.set("driver", driver);
            await next();
        });
        app.route("/", new RestApiGenerator(compileSchemaDefs([posts]), driver).generateRoutes());
        return app.fetch(new Request(`http://localhost${path}`, {
            method,
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body)
        }));
    };

    it.each([
        ["omitted", { title: "Hello" }],
        ["null", { title: "Hello", siteId: null }],
        ["empty", { title: "Hello", siteId: "" }]
    ])("reaches the driver with the tenant %s", async (_, body) => {
        const res = await send("POST", "/posts", body);
        expect({ status: res.status, body: await res.json() }).toMatchObject({ status: 201 });
        expect(save).toHaveBeenCalledTimes(1);
    });

    it("reaches the driver from a bulk create", async () => {
        const res = await send("POST", "/posts/bulk", { rows: [{ title: "Hello" }] });
        expect(res.status).toBeLessThan(300);
        expect(saveMany).toHaveBeenCalledTimes(1);
    });

    it("still requires the other columns, and names only those", async () => {
        const res = await send("POST", "/posts", {});
        expect(res.status).toBe(400);
        expect(await res.json()).toMatchObject({ error: { details: { violations: [{ field: "title", code: "required" }] } } });
        expect(save).not.toHaveBeenCalled();
    });

    it("still refuses an update that empties the tenant", async () => {
        const res = await send("PATCH", "/posts/p1", { siteId: "" });
        expect(res.status).toBe(400);
        expect(save).not.toHaveBeenCalled();
    });
});
