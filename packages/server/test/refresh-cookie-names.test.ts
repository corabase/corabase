import { describe, it, expect } from "@jest/globals";
import { Hono } from "hono";
import {
    DEFAULT_REFRESH_COOKIE_NAME,
    NEXT_REFRESH_COOKIE_NAME,
    readRefreshToken,
    setRefreshCookie
} from "../src/auth/cookie-utils";
import type { HonoEnv } from "../src/api/types";
import { configureJwt } from "../src/auth/jwt";

/**
 * The refresh cookie moves from `__rb_refresh` to `__corabase_refresh` over two
 * releases, so a rolling deploy or a rollback never signs anyone out. In this
 * release a server reads both names and still writes the old one; the next
 * release writes the new one. A project that set `cookieName` is not touched.
 */
describe("the refresh cookie's two names", () => {
    configureJwt({ secret: "test-secret-for-refresh-cookie-names-0123456789", accessExpiresIn: "1h" });

    async function written(config: Parameters<typeof setRefreshCookie>[2]): Promise<string> {
        const app = new Hono<HonoEnv>();
        app.get("/", c => {
            setRefreshCookie(c, "token-value", config);
            return c.body(null);
        });
        return (await app.request("/")).headers.get("set-cookie") ?? "";
    }

    async function read(cookie: string, config: Parameters<typeof readRefreshToken>[2]): Promise<string | undefined> {
        const app = new Hono<HonoEnv>();
        let token: string | undefined;
        app.get("/", c => {
            token = readRefreshToken(c, {}, config);
            return c.body(null);
        });
        await app.request("/", { headers: { cookie } });
        return token;
    }

    it("are the old name, still written, and the Corabase one it moves to", () => {
        expect(DEFAULT_REFRESH_COOKIE_NAME).toBe("__rb_refresh");
        expect(NEXT_REFRESH_COOKIE_NAME).toBe("__corabase_refresh");
    });

    it("writes the old name, which every server of an older release reads", async () => {
        expect(await written({})).toMatch(/^__rb_refresh=token-value;/);
    });

    it("reads a token under either name", async () => {
        expect(await read("__rb_refresh=old-token", {})).toBe("old-token");
        expect(await read("__corabase_refresh=new-token", {})).toBe("new-token");
        expect(await read("other=1; __corabase_refresh=new-token", {})).toBe("new-token");
    });

    it("prefers the name it writes when a browser holds both", async () => {
        expect(await read("__corabase_refresh=new-token; __rb_refresh=old-token", {})).toBe("old-token");
    });

    it("reads and writes only a project's own cookieName", async () => {
        expect(await written({ cookieName: "app_session" })).toMatch(/^app_session=token-value;/);
        expect(await read("app_session=mine", { cookieName: "app_session" })).toBe("mine");
        expect(await read("__rb_refresh=old-token", { cookieName: "app_session" })).toBeUndefined();
        expect(await read("__corabase_refresh=new-token", { cookieName: "app_session" })).toBeUndefined();
    });

    it("reads what it writes under `cora dev`, and not another project's session", async () => {
        const before = process.env.CORABASE_DEV_PROJECT_ROOT;
        process.env.CORABASE_DEV_PROJECT_ROOT = "/projects/one";
        try {
            const cookie = (await written({})).split(";")[0];
            expect(cookie).toMatch(/^__rb_refresh_[0-9a-f]{8}=token-value$/);
            expect(await read(cookie, {})).toBe("token-value");
            expect(await read("__rb_refresh=old-token; __corabase_refresh=new-token", {})).toBeUndefined();
        } finally {
            if (before === undefined) delete process.env.CORABASE_DEV_PROJECT_ROOT;
            else process.env.CORABASE_DEV_PROJECT_ROOT = before;
        }
    });
});
