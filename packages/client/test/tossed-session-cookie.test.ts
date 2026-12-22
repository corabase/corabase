/**
 * `createCookieStorage` keeps the session where the page can read it, and an
 * app on a sibling host can set a cookie of the same name on the domain both
 * share. With a longer path it is listed first, and the page took the session
 * in it for its own.
 */
import { afterEach, describe, expect, it } from "@jest/globals";
import { createCookieStorage } from "../src/auth";

interface Cookie { name: string; value: string; domain: string | undefined; path: string }

/** `document.cookie` on `https://shop.example.test/app`, and what a sibling set on `example.test`. */
function page(protocol = "https:") {
    let jar: Cookie[] = [];
    const put = (cookie: Cookie, gone: boolean) => {
        const at = jar.findIndex(k => k.name === cookie.name && k.domain === cookie.domain && k.path === cookie.path);
        if (gone) jar = jar.filter((_, i) => i !== at);
        else if (at >= 0) jar[at] = cookie;
        else jar.push(cookie);
    };
    const document = {
        get cookie() {
            return [...jar].sort((a, b) => b.path.length - a.path.length).map(k => `${k.name}=${k.value}`).join("; ");
        },
        set cookie(line: string) {
            const [pair, ...rest] = line.split("; ");
            const attr = (key: string) => rest.find(part => part.startsWith(`${key}=`))?.slice(key.length + 1);
            const name = pair.slice(0, pair.indexOf("="));
            if (name.startsWith("__Host-") && (attr("domain") || attr("path") !== "/" || !rest.includes("secure") || protocol !== "https:")) return;
            put({ name, value: pair.slice(name.length + 1), domain: attr("domain"), path: attr("path") ?? "/" }, Number(attr("max-age")) <= 0);
        }
    };
    for (const [name, value] of Object.entries({ document, location: { protocol } })) {
        Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
    }
    return {
        toss: (value: string, path = "/app", name = "session") => put({ name, value, domain: "example.test", path }, false),
        /** As an SDK of before this one wrote it. */
        before: (value: string) => put({ name: "session", value, domain: undefined, path: "/" }, false),
        /** As that SDK, or a server of the app, removes it. */
        removed: () => put({ name: "session", value: "", domain: undefined, path: "/" }, true),
        names: () => jar.filter(k => !k.domain).map(k => k.name).sort()
    };
}

afterEach(() => {
    Reflect.deleteProperty(globalThis, "document");
    Reflect.deleteProperty(globalThis, "location");
});

describe("a session cookie set by a sibling host", () => {
    it.each(["/app", "/"])("is not read as the page's own, at %s", path => {
        const browser = page();
        const storage = createCookieStorage();
        browser.toss("theirs", path);
        expect(storage.getItem("session")).toBeNull();
        storage.setItem("session", "mine");
        expect(storage.getItem("session")).toBe("mine");
        storage.removeItem("session");
        expect(storage.getItem("session")).toBeNull();
        expect(browser.names()).toEqual([]);
    });

    it.each(["\u00a0", "\u2000", "\ufeff"])("is not read as the page's own under a space that is none, %j", space => {
        const browser = page();
        const storage = createCookieStorage();
        browser.toss("theirs", "/app", `${space}__Host-session`);
        expect(storage.getItem("session")).toBeNull();
        storage.setItem("session", "mine");
        expect(storage.getItem("session")).toBe("mine");
    });

    it("does not hide the session an earlier SDK stored", () => {
        const browser = page();
        browser.before("mine");
        browser.toss("theirs");
        const storage = createCookieStorage();
        expect(storage.getItem("session")).toBe("mine");
        expect(storage.getItem("session")).toBe("mine");
    });
});

describe("a tab of an earlier SDK, open beside this one", () => {
    it.each([["alone", false], ["with a sibling host's cookie", true]])("renews the session for both, %s", (_name, tossed) => {
        const browser = page();
        const storage = createCookieStorage();
        if (tossed) browser.toss("theirs");
        storage.setItem("session", "first");
        browser.before("renewed");
        expect(storage.getItem("session")).toBe("renewed");
        expect(storage.getItem("session")).toBe("renewed");
        browser.removed();
        expect(storage.getItem("session")).toBeNull();
    });
});

describe("the session cookie", () => {
    it("is still written under its own name, which a server of the app may read", () => {
        const browser = page();
        createCookieStorage().setItem("session", "mine");
        expect(browser.names()).toEqual(["__Host-session", "session"]);
    });

    it.each([
        ["a shared domain", { domain: "example.test" }, "https:"],
        ["no Secure", { secure: false }, "https:"],
        ["http://localhost", {}, "http:"]
    ])("is the plain one alone with %s", (_name, options, protocol) => {
        const browser = page(protocol);
        const storage = createCookieStorage(options);
        storage.setItem("session", "mine");
        expect(storage.getItem("session")).toBe("mine");
        expect(browser.names().filter(name => name !== "session")).toEqual([]);
        storage.removeItem("session");
        expect(storage.getItem("session")).toBeNull();
    });
});
