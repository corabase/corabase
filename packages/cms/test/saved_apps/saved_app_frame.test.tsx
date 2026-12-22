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
 *   address, so it cannot carry rows away by navigating; once the frame has
 *   loaded anything else, no message of its is answered or sent.
 */
import React from "react";
import { describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render } from "@testing-library/react";
import { SavedAppFrame, hostDocument, sandboxedViewDocument } from "../../src/saved_apps/saved_app_frame";
import type { AdminAppsClient, AdminToolResult } from "../../src/saved_apps/admin_apps_client";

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
        const html = sandboxedViewDocument("<html><head><title>v</title></head></html>");
        expect(html).toMatch(/^<html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none';[^"]*connect-src 'none'/);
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
    const parsed = () => new DOMParser().parseFromString(hostDocument(VIEW), "text/html");

    it("holds the app's document, unchanged, in a frame its own policy allows no address", () => {
        const host = parsed();
        const policy = host.querySelector("meta[http-equiv='Content-Security-Policy']")?.getAttribute("content");
        expect(policy).toContain("frame-src 'none'");
        const app = host.querySelector("iframe");
        expect(app?.getAttribute("srcdoc")).toBe(VIEW);
        expect(app?.getAttribute("sandbox")).toBe("allow-scripts allow-forms");
    });

    it("passes messages on between the page and the app, until the app's frame loads a second time", async () => {
        const parent = Object.getOwnPropertyDescriptor(window, "parent");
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
        Object.defineProperty(window, "parent", { configurable: true, value: panelWindow });
        try {
            const script = document.createElement("script");
            script.textContent = parsed().querySelector("script")?.textContent ?? "";
            document.head.append(script);
            const say = (data: unknown, source: Window) => window.dispatchEvent(new MessageEvent("message", { data, source }));

            app.dispatchEvent(new Event("load"));
            say("from the app", appWindow);
            expect(toPage.mock.calls).toEqual([["from the app", "*"]]);
            say("from the page", panelWindow);
            expect(toApp.mock.calls).toEqual([["from the page", "*"]]);
            say("from anyone else", window);
            expect(toPage).toHaveBeenCalledTimes(1);
            expect(toApp).toHaveBeenCalledTimes(1);

            app.dispatchEvent(new Event("load"));
            expect(toPage).toHaveBeenLastCalledWith({ jsonrpc: "2.0", method: "corabase/frame-left" }, "*");
            say("after it left", appWindow);
            say("rows for it", panelWindow);
            expect(toPage).toHaveBeenCalledTimes(2);
            expect(toApp).toHaveBeenCalledTimes(1);
        } finally {
            if (parent) Object.defineProperty(window, "parent", parent);
        }
    });
});
