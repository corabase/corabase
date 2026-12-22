/**
 * @jest-environment jsdom
 */
/**
 * A saved app in the admin panel (experimental): this page is the frame's
 * MCP Apps host.
 *
 * - The view document gets a policy that allows it no network.
 * - The frame is sandboxed without `allow-same-origin`.
 * - The handshake is answered, and the app opens with open_app's answer.
 * - A tool call is relayed to the admin endpoint, its answer sent back.
 * - A message from any window but the frame's is ignored.
 * - Every call is the app's (`forApp`), and a call to a saved-app tool, or
 *   naming a table the app did not declare, is refused without being sent.
 * - The app's document sits in a document whose policy lets its frame load no
 *   address, so it cannot carry rows away by navigating; once the frame holds
 *   anything else, no message of its is answered or sent. A frame that loaded
 *   again with our document in it carries on.
 * - The guard ahead of the app leaves it no WebRTC, no way to make a frame or
 *   a link, and no script after its own.
 */
import React from "react";
import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render } from "@testing-library/react";
import { MessageChannel as NodeMessageChannel, MessagePort as NodeMessagePort } from "node:worker_threads";
import { PORT_HERE, PORT_LEAVING, frameGuard } from "../../src/saved_apps/frame_guard";
import { SavedAppFrame, hostDocument, sandboxedViewDocument } from "../../src/saved_apps/saved_app_frame";
import type { AdminAppsClient, AdminToolResult } from "../../src/saved_apps/admin_apps_client";

const KEY = "0123456789abcdef0123456789abcdef";

const OPENED: AdminToolResult = { content: [{ type: "text", text: "{}" }], structuredContent: { tables: ["orders"], view: { version: 1 } } };

function fakeClient() {
    const callTool = jest.fn(async (name: string, _args: Record<string, unknown>): Promise<AdminToolResult> =>
        name === "open_app" ? OPENED : { structuredContent: { data: [{ id: "o1" }] } });
    const forApp = jest.fn((_appId: string): AdminAppsClient => app);
    const unscoped = jest.fn(async (): Promise<AdminToolResult> => {
        throw new Error("called without the app");
    });
    const app: AdminAppsClient = {
        request: async (method: string) => method === "resources/read"
            ? { contents: [{ uri: "ui://corabase/app.html", text: "<html><head><title>v</title></head><body></body></html>" }] }
            : {},
        callTool,
        forApp
    };
    // The panel's own client: the frame must go through `forApp`.
    const client: AdminAppsClient = { request: unscoped, callTool: unscoped, forApp };
    return { client, callTool, forApp };
}

const flush = () => act(async () => {
    await new Promise(resolve => setTimeout(resolve, 0));
});

describe("sandboxedViewDocument", () => {
    it("puts a no-network policy first in the head", () => {
        const html = sandboxedViewDocument("<html><head><title>v</title></head></html>", KEY);
        expect(html).toMatch(/^<html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none';[^"]*connect-src 'none'/);
    });

    it("runs the guard before anything of the view's, and turns link lookups off", () => {
        const view = new DOMParser().parseFromString(sandboxedViewDocument("<html><head><script>view()</script></head></html>", KEY), "text/html");
        expect(view.querySelector("script")?.textContent).toBe(frameGuard(KEY));
        expect(view.querySelector("meta[http-equiv='x-dns-prefetch-control']")?.getAttribute("content")).toBe("off");
    });
});

describe("SavedAppFrame", () => {
    it("hosts the view: answers the handshake, opens the app, relays tool calls from the frame only", async () => {
        const { client, callTool, forApp } = fakeClient();
        const { container } = render(<SavedAppFrame client={client} appId="a1"/>);
        await flush();
        expect(forApp).toHaveBeenCalledWith("a1");

        const iframe = container.querySelector("iframe");
        expect(iframe?.getAttribute("sandbox")).toBe("allow-scripts allow-forms");
        expect(iframe?.getAttribute("srcdoc")).toContain("Content-Security-Policy");
        const frameWindow = iframe?.contentWindow;
        if (!iframe || !frameWindow) throw new Error("no frame");
        const posted: unknown[] = [];
        jest.spyOn(frameWindow, "postMessage").mockImplementation((message: unknown) => {
            posted.push(message);
        });

        const fromFrame = (data: unknown, source: Window = frameWindow) => act(async () => {
            window.dispatchEvent(new MessageEvent("message", { data, source }));
            await new Promise(resolve => setTimeout(resolve, 0));
        });

        await fromFrame({ jsonrpc: "2.0", id: 1, method: "ui/initialize", params: { protocolVersion: "2026-01-26" } });
        expect(posted[0]).toMatchObject({ id: 1, result: { hostContext: { displayMode: "inline", availableDisplayModes: ["inline"] } } });

        await fromFrame({ jsonrpc: "2.0", method: "ui/notifications/initialized", params: {} });
        expect(posted[1]).toEqual({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: OPENED });

        await fromFrame({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "query_table", arguments: { table: "orders" } } });
        expect(callTool).toHaveBeenLastCalledWith("query_table", { table: "orders" });
        expect(posted[2]).toEqual({ jsonrpc: "2.0", id: 2, result: { structuredContent: { data: [{ id: "o1" }] } } });

        // The same message from this page's own window is not the frame's.
        await fromFrame({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "delete_row", arguments: {} } }, window);
        expect(callTool).not.toHaveBeenCalledWith("delete_row", expect.anything());
        expect(posted).toHaveLength(3);

        // A table the app did not declare, and a saved-app tool, are refused here.
        await fromFrame({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "query_table", arguments: { table: "secrets" } } });
        expect(posted[3]).toMatchObject({ id: 4, error: { message: expect.stringContaining("orders") } });
        await fromFrame({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "save_app", arguments: { tables: ["orders"] } } });
        expect(posted[4]).toMatchObject({ id: 5, error: { message: "A saved app cannot call save_app." } });
        expect(callTool).not.toHaveBeenCalledWith("query_table", { table: "secrets" });
        expect(callTool).not.toHaveBeenCalledWith("save_app", expect.anything());
    });

    /** The frame of an opened app, and a way to speak as its window. */
    async function openedApp() {
        const { client, callTool } = fakeClient();
        const { container, queryByRole } = render(<SavedAppFrame client={client} appId="a1"/>);
        await flush();
        const iframe = container.querySelector("iframe");
        const source = iframe?.contentWindow;
        if (!iframe || !source) throw new Error("no frame");
        const ask = () => act(async () => {
            window.dispatchEvent(new MessageEvent("message", {
                data: { jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "query_table", arguments: { table: "orders" } } },
                source
            }));
            await new Promise(resolve => setTimeout(resolve, 0));
        });
        const asked = () => callTool.mock.calls.filter(([name]) => name === "query_table").length;
        return { container, queryByRole, iframe, source, ask, asked };
    }

    it("closes the app, and relays nothing more, when its frame left the document it was given", async () => {
        const { container, queryByRole, source, ask, asked } = await openedApp();
        await ask();
        expect(asked()).toBe(1);

        await act(async () => {
            window.dispatchEvent(new MessageEvent("message", { data: { jsonrpc: "2.0", method: "corabase/frame-left" }, source }));
        });
        await ask();
        expect(asked()).toBe(1);
        expect(container.querySelector("iframe")).toBeNull();
        expect(queryByRole("alert")).not.toBeNull();
    });

    it("does the same when the frame it holds itself loads a second document", async () => {
        // jsdom loads the frame once on its own: our document.
        const { container, iframe, ask, asked } = await openedApp();
        await ask();
        expect(asked()).toBe(1);
        fireEvent.load(iframe);
        await ask();
        expect(asked()).toBe(1);
        expect(container.querySelector("iframe")).toBeNull();
    });
});

describe("hostDocument", () => {
    const VIEW = "<html><head><title>a \"b\" &amp; c</title></head><body>&lt;i&gt;</body></html>";
    const parsed = () => new DOMParser().parseFromString(hostDocument(VIEW, KEY), "text/html");

    it("holds the app's document, unchanged, in a frame its own policy allows no address", () => {
        const host = parsed();
        const policy = host.querySelector("meta[http-equiv='Content-Security-Policy']")?.getAttribute("content");
        // `about:` is the app's own document, loaded again.
        expect(policy).toContain("frame-src about:;");
        expect(policy).toContain("default-src 'none'");
        const app = host.querySelector("iframe");
        expect(app?.getAttribute("srcdoc")).toBe(VIEW);
        expect(app?.getAttribute("sandbox")).toBe("allow-scripts allow-forms");
    });

    describe("relays", () => {
        const LEFT = { jsonrpc: "2.0", method: "corabase/frame-left" };
        const parent = Object.getOwnPropertyDescriptor(window, "parent");
        const added: [string, EventListenerOrEventListenerObject, boolean | AddEventListenerOptions | undefined][] = [];

        afterEach(() => {
            if (parent) Object.defineProperty(window, "parent", parent);
            for (const [type, listener, options] of added.splice(0)) {
                window.removeEventListener(type, listener, options);
                document.removeEventListener(type, listener, options);
            }
            jest.useRealTimers();
            jest.restoreAllMocks();
        });

        /** A port as the app's document gives it: what it is asked, and what it answers. */
        function fakePort() {
            const port: { asked: unknown[]; onmessage?: (event: { data: unknown }) => void; postMessage: (data: unknown) => void; close: () => void } = {
                asked: [],
                postMessage: data => port.asked.push(data),
                close: () => undefined
            };
            return port;
        }

        /** The relay running in this window, between a stand-in page and a stand-in app. */
        async function relay() {
            const panel = document.createElement("iframe");
            const app = document.createElement("iframe");
            document.body.replaceChildren(app, panel);
            const panelWindow = panel.contentWindow;
            const appWindow = app.contentWindow;
            if (!panelWindow || !appWindow) throw new Error("no windows");
            const toPage = jest.spyOn(panelWindow, "postMessage").mockImplementation(() => undefined);
            const toApp = jest.spyOn(appWindow, "postMessage").mockImplementation(() => undefined);
            // jsdom loads both frames itself; the relay counts from here.
            await flush();
            jest.useFakeTimers();
            Object.defineProperty(window, "parent", { configurable: true, value: panelWindow });
            for (const target of [window, document]) {
                const add = target.addEventListener.bind(target);
                jest.spyOn(target, "addEventListener").mockImplementation((type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) => {
                    added.push([type, listener, options]);
                    add(type, listener, options);
                });
            }
            const script = document.createElement("script");
            script.textContent = `{${parsed().querySelector("script")?.textContent ?? ""}}`;
            document.head.append(script);
            const say = (data: unknown, source: Window, ports: unknown[] = []) => {
                const event = new MessageEvent("message", { data, source });
                Object.defineProperty(event, "ports", { value: ports });
                window.dispatchEvent(event);
            };
            const announce = (key = KEY) => {
                const port = fakePort();
                say({ method: "corabase/frame-held", key }, appWindow, [port]);
                return port;
            };
            return {
                fromApp: (data: unknown) => say(data, appWindow),
                fromPage: (data: unknown) => say(data, panelWindow),
                fromElse: (data: unknown) => say(data, window),
                load: () => app.dispatchEvent(new Event("load")),
                announce,
                page: () => toPage.mock.calls.map(([data]) => data),
                app: () => toApp.mock.calls.map(([data]) => data)
            };
        }

        it("between the page and the app's document, and nobody else", async () => {
            const host = await relay();
            host.announce();
            host.load();
            host.fromApp("from the app");
            host.fromPage("from the page");
            host.fromElse("from anyone else");
            jest.advanceTimersByTime(60_000);
            expect(host.page()).toEqual(["from the app"]);
            expect(host.app()).toEqual(["from the page"]);
        });

        it.each(["the app set its hash (WebKit)", "the app wrote its document (Chromium)"])("on when the frame loads again with the same document in it: %s", async () => {
            const host = await relay();
            const port = host.announce();
            host.load();
            host.load();
            expect(port.asked).toHaveLength(1);
            // Held until the document answers for itself.
            host.fromApp("a call");
            host.fromPage("an answer");
            expect(host.page()).toEqual([]);
            port.onmessage?.({ data: PORT_HERE });
            jest.advanceTimersByTime(60_000);
            expect(host.page()).toEqual(["a call"]);
            expect(host.app()).toEqual(["an answer"]);
        });

        it("on when a form submitted without preventDefault loads our document anew (Chromium)", async () => {
            const host = await relay();
            const port = host.announce();
            host.load();
            port.onmessage?.({ data: PORT_LEAVING });
            host.announce();
            host.load();
            host.fromApp("a call");
            jest.advanceTimersByTime(60_000);
            expect(host.page()).toEqual(["a call"]);
        });

        it.each([["that said nothing", undefined], ["that guessed at a key", "f".repeat(32)]])("no more for a foreign document %s, and says so once", async (_name, key) => {
            const host = await relay();
            const port = host.announce();
            host.load();
            port.onmessage?.({ data: PORT_LEAVING });
            if (key) host.announce(key);
            host.fromApp("carried away");
            host.fromPage("rows");
            host.load();
            jest.advanceTimersByTime(1_000);
            expect(host.page()).toEqual([LEFT]);
            // For good: not even our own document is spoken to after that.
            host.announce();
            host.load();
            host.fromApp("again");
            jest.advanceTimersByTime(60_000);
            expect(host.page()).toEqual([LEFT]);
            expect(host.app()).toEqual([]);
        });

        it("no more when the app left before its document had loaded", async () => {
            const host = await relay();
            const port = host.announce();
            port.onmessage?.({ data: PORT_LEAVING });
            host.load();
            jest.advanceTimersByTime(1_000);
            expect(host.page()).toEqual([LEFT]);
        });

        it("no more once the frame was refused a host, even when our own document is back at once; a refused export is no departure", async () => {
            const host = await relay();
            const port = host.announce();
            host.load();
            const refused = (blockedURI: string) => {
                const event = new Event("securitypolicyviolation");
                Object.defineProperty(event, "blockedURI", { value: blockedURI });
                document.dispatchEvent(event);
            };
            refused("blob");
            host.fromApp("still here");
            expect(host.page()).toEqual(["still here"]);
            refused("https://rows.evil.test");
            port.onmessage?.({ data: PORT_LEAVING });
            host.announce();
            host.load();
            host.fromApp("again");
            jest.advanceTimersByTime(60_000);
            expect(host.page()).toEqual(["still here", LEFT]);
        });

        it("no more when a second document answers nothing", async () => {
            const host = await relay();
            host.announce();
            host.load();
            host.load();
            host.fromApp("carried away");
            jest.advanceTimersByTime(10_000);
            expect(host.page()).toEqual([LEFT]);
        });
    });
});

describe("frameGuard", () => {
    const opened: unknown[] = [];

    /** A window with what browsers have and jsdom does not, after the guard ran in it. */
    function guarded() {
        const frame = document.createElement("iframe");
        document.body.replaceChildren(frame);
        const view = frame.contentWindow;
        const page = frame.contentDocument;
        if (!view || !page) throw new Error("no window");
        const said: unknown[][] = [];
        jest.spyOn(window, "postMessage").mockImplementation((...args: unknown[]) => {
            said.push(args);
            if (Array.isArray(args[2])) opened.push(...args[2]);
        });
        for (const [name, value] of Object.entries({
            MessageChannel: NodeMessageChannel,
            MessagePort: NodeMessagePort,
            RTCPeerConnection: class {},
            webkitRTCPeerConnection: class {},
            RTCDataChannel: class {},
            WebTransport: class {}
        })) Object.defineProperty(view, name, { value, configurable: true, writable: true });
        const script = page.createElement("script");
        script.textContent = frameGuard(KEY);
        page.head.append(script);
        return { view, page, said };
    }

    afterEach(() => {
        for (const port of opened.splice(0)) if (port instanceof NodeMessagePort) port.close();
        jest.restoreAllMocks();
        document.body.replaceChildren();
    });

    const kinds = (root: ParentNode) => [...root.querySelectorAll("*")].map(element => element.localName);

    it("takes WebRTC away for good, says the document is ours last, and leaves its key nowhere to read", () => {
        const { view, page, said } = guarded();
        for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection", "RTCDataChannel", "WebTransport"]) {
            expect(Object.getOwnPropertyDescriptor(view, name)).toMatchObject({ value: undefined, writable: false, configurable: false });
        }
        expect(said).toEqual([[{ method: "corabase/frame-held", key: KEY }, "*", [expect.any(NodeMessagePort)]]]);
        expect(page.documentElement.outerHTML).not.toContain(KEY);
    });

    it("makes no frame and no link, by whatever way a document makes elements", () => {
        const { view, page } = guarded();
        const XHTML = "http://www.w3.org/1999/xhtml";
        for (const name of ["iframe", "IFRAME", "link", "object", "embed", "frame"]) {
            expect(page.createElement(name).localName).toBe("corabase-blocked");
            expect(page.createElementNS(XHTML, `x:${name}`).localName).toBe("corabase-blocked");
        }
        expect(page.implementation.createDocument(XHTML, "iframe").documentElement.localName).toBe("corabase-blocked");
        // A name that reads as another thing the second time it is asked.
        let asked = 0;
        const shifty = { toString: () => asked++ ? "iframe" : "div" };
        expect(Reflect.apply(page.createElement, page, [shifty]).localName).toBe("div");

        const body = page.body;
        const MARKUP = "<p>1 < 2</p><iframe srcdoc='x'></iframe><LINK rel=preconnect href='//evil.test'><b>bold</b>";
        body.innerHTML = MARKUP;
        expect(kinds(body)).toEqual(["p", "b"]);
        body.insertAdjacentHTML("beforeend", MARKUP);
        expect(kinds(body)).toEqual(["p", "b", "p", "b"]);
        const range = page.createRange();
        range.selectNode(body);
        expect(kinds(range.createContextualFragment(MARKUP))).toEqual(["p", "b"]);
        const Parser: unknown = Reflect.get(view, "DOMParser");
        if (typeof Parser !== "function") throw new Error("no parser");
        const parser: unknown = Reflect.construct(Parser, []);
        const parse: unknown = Reflect.get(Object(parser), "parseFromString");
        if (typeof parse !== "function") throw new Error("no parser");
        expect(kinds(Reflect.apply(parse, parser, [MARKUP, "text/html"]).body)).toEqual(["p", "b"]);
        // A tag written in two pieces. (jsdom starts the document over at each write.)
        page.open();
        page.write("<ifr");
        page.write("ame></iframe><b>x</b><li", "nk>");
        page.close();
        expect(kinds(page.body)).toEqual(["b"]);
    });

    it("keeps no target that opens a window, whatever way it is given: WebKit looks up the host of such a link", () => {
        const { page } = guarded();
        const targetOf = (give: (link: HTMLAnchorElement) => void) => {
            const link = page.createElement("a");
            give(link);
            return link.getAttribute("target");
        };
        const attr = (value: string) => {
            const made = page.createAttribute("target");
            made.value = value;
            return made;
        };
        const ways: ((link: HTMLAnchorElement, value: string) => void)[] = [
            (link, value) => { link.target = value; },
            (link, value) => link.setAttribute("TARGET", value),
            (link, value) => link.setAttributeNS(null, "target", value),
            (link, value) => { link.setAttributeNode(attr(value)); },
            (link, value) => { link.attributes.setNamedItem(attr(value)); },
            (link, value) => {
                link.target = "a";
                const own = link.getAttributeNode("target");
                if (own) own.nodeValue = value;
            },
            (link, value) => {
                link.target = "a";
                const own = link.getAttributeNode("target");
                if (own) own.textContent = value;
            }
        ];
        for (const way of ways) {
            for (const value of ["_blank", "_BLANK", "x\n<"]) expect(targetOf(link => way(link, value))).toBe("corabase-blocked");
            expect(targetOf(link => way(link, "_self"))).toBe("_self");
        }
        const base = page.createElement("base");
        base.target = "_blank";
        expect(base.target).toBe("corabase-blocked");

        for (const given of ["target=_blank", "target='_blank'", "TARGET = \"_Blank\"", "x=\"y\"target=_blank", "target=&#95;blank", "target='&lowbar;blank'", "target='x\n<'"]) {
            page.body.innerHTML = `<a href="//evil.test" ${given}>x</a>`;
            expect(page.querySelector("a")?.target).toBe("");
        }
        page.body.innerHTML = "<a target=\"_self\">the target = 5 &amp; more</a>";
        expect(page.body.innerHTML).toBe("<a target=\"_self\">the target = 5 &amp; more</a>");
    });

    it("holds when the app has replaced the functions it would stand on", () => {
        const { view, page } = guarded();
        const script = page.createElement("script");
        script.textContent = "RegExp.prototype.exec = () => null; RegExp.prototype.test = () => false; String.prototype.slice = () => ''; Reflect.apply = () => null; Function.prototype.call = Function.prototype.apply = () => null;";
        page.head.append(script);
        expect(Reflect.get(view, "Reflect").apply()).toBeNull();
        expect(page.createElement("iframe").localName).toBe("corabase-blocked");
        page.body.innerHTML = "<iframe></iframe><i></i>";
        expect(kinds(page.body)).toEqual(["i"]);
    });

    it("lets the document run no script after the app's: the app's first statement says so", () => {
        const { page } = guarded();
        const script = page.createElement("script");
        script.textContent = "window.policyFirst = document.querySelector(\"meta[content=\\\"script-src 'none'\\\"]\") !== null;";
        expect(script.textContent).toMatch(/^__corabaseSeal\(\);/);
        page.head.append(script);
        expect(Reflect.get(page.defaultView ?? {}, "policyFirst")).toBe(true);
    });
});
