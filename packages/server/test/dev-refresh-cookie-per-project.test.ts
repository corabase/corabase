/**
 * Two projects under `cora dev` do not sign each other out.
 *
 * A browser keeps one cookie jar for every port of `localhost`, so with one
 * cookie name for all, signing in to a second project replaced the first one's
 * refresh token and its next reload showed the sign-in screen.
 */
import { afterEach, describe, expect, it } from "@jest/globals";
import { getCookieSettings } from "../src/auth/cookie-utils";

const before = { root: process.env.CORABASE_DEV_PROJECT_ROOT, nodeEnv: process.env.NODE_ENV };

function setEnv(name: "CORABASE_DEV_PROJECT_ROOT" | "NODE_ENV", value: string | undefined): void {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
}

function cookieName(root: string | undefined, nodeEnv = "development", configured?: string): string {
    setEnv("CORABASE_DEV_PROJECT_ROOT", root);
    setEnv("NODE_ENV", nodeEnv);
    return getCookieSettings({ cookieName: configured }).name;
}

afterEach(() => {
    setEnv("CORABASE_DEV_PROJECT_ROOT", before.root);
    setEnv("NODE_ENV", before.nodeEnv);
});

describe("the refresh cookie under `cora dev`", () => {
    it("has a name of the project's own, the same at every start", () => {
        expect(cookieName("/work/shop")).toMatch(/^__rb_refresh_[0-9a-f]{8}$/);
        expect(cookieName("/work/shop")).toBe(cookieName("/work/shop"));
        expect(cookieName("/work/shop")).not.toBe(cookieName("/work/blog"));
    });

    it("keeps the default name everywhere else", () => {
        expect(cookieName(undefined)).toBe("__rb_refresh");
        expect(cookieName("/work/shop", "production")).toBe("__rb_refresh");
        expect(cookieName("/work/shop", "development", "mine")).toBe("mine");
    });
});
