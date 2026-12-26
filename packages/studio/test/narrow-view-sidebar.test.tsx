/**
 * @jest-environment jsdom
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { lookupEn } from "./en-translation";
import { NO_TABLES } from "./helpers/tableDescriptors";

const translation = { t: (key: string) => lookupEn(key) ?? key, i18n: { language: "en" } };

jest.mock("@corabase/app", () => ({
    useApiBase: () => "/api",
    useApiConfig: () => ({ apiUrl: "http://localhost:3000", getAuthToken: async () => "test-token" }),
    useAuthController: () => ({ getAuthToken: async () => "test-token" }),
    useSnackbarController: () => ({ open: jest.fn() }),
    useTranslation: () => translation,
    useCorabaseContext: () => ({ authController: { user: null } }),
    useCorabaseClient: () => undefined,
    useTableDescriptors: () => NO_TABLES,
    ConfirmationDialog: () => null
}));

// The panels as they are laid out, and not both drawn whatever they are told.
jest.mock("@corabase/ui", () => {
    const stub = jest.requireActual<Record<string, unknown>>("@corabase/ui");
    const { ResizablePanels } = jest.requireActual<Record<string, unknown>>("../../ui/src/components/ResizablePanels");
    return new Proxy(stub, { get: (target, key: string) => key === "ResizablePanels" ? ResizablePanels : target[key] });
});

import { SidebarPanels } from "../src/components/SidebarPanels";
import { TableEditorView } from "../src/components/TableEditor/TableEditorView";

const originalFetch = globalThis.fetch;

/** Lays every element out at this width: jsdom lays out nothing. */
function setViewWidth(width: number) {
    jest.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() => ({
        width, height: 600, top: 0, left: 0, right: width, bottom: 600, x: 0, y: 0, toJSON: () => ({})
    }));
}

/** Whether the element, or what it is in, has the class that takes it off the page. */
const isHidden = (element: HTMLElement) => element.closest(".hidden") !== null;

afterEach(() => {
    jest.restoreAllMocks();
});

describe("a tool with a sidebar", () => {
    function Tool() {
        const [open, setOpen] = React.useState(false);
        return <SidebarPanels
            sidebarLabel="Schema"
            sidebarOpen={open}
            onSidebarOpenChange={setOpen}
            sizePercent={20}
            onSizeChange={() => undefined}
            minSizePx={220}
            sidebar={<button type="button" onClick={() => setOpen(false)}>orders</button>}
            content={<p>the editor</p>}
        />;
    }

    it("shows one at a time on a phone, the content first", () => {
        setViewWidth(375);
        render(<Tool/>);
        const toggle = screen.getByRole("button", { name: "Schema" });

        expect(isHidden(screen.getByText("the editor"))).toBe(false);
        expect(isHidden(screen.getByText("orders"))).toBe(true);
        expect(toggle.getAttribute("aria-expanded")).toBe("false");

        fireEvent.click(toggle);
        expect(isHidden(screen.getByText("the editor"))).toBe(true);
        expect(isHidden(screen.getByText("orders"))).toBe(false);
        expect(toggle.getAttribute("aria-expanded")).toBe("true");

        fireEvent.click(screen.getByText("orders"));
        expect(isHidden(screen.getByText("the editor"))).toBe(false);
    });

    it("shows both side by side where there is room", () => {
        setViewWidth(727);
        render(<Tool/>);
        expect(screen.queryByRole("button", { name: "Schema" })).toBeNull();
        expect(isHidden(screen.getByText("the editor"))).toBe(false);
        expect(isHidden(screen.getByText("orders"))).toBe(false);
    });
});

describe("the tables view", () => {
    const table = (name: string) => ({
        schema: "public", name, slug: name, rlsEnabled: true, rlsForced: false, exposed: true, served: true,
        columns: [{ name: "id", key: "id", dataType: "uuid", udtName: "uuid", nullable: false, default: null, primaryKey: true, unique: true }],
        policies: [], indexes: [], meta: null
    });

    beforeEach(() => {
        const answer = (body: unknown) => ({ ok: true, status: 200, statusText: "OK", text: async () => JSON.stringify(body), json: async () => body });
        Object.defineProperty(globalThis, "fetch", {
            configurable: true,
            writable: true,
            value: async (input: RequestInfo | URL) => answer(String(input).endsWith("/admin/db/tables")
                ? { tables: [table("authors"), table("posts")] }
                : { columns: [], rows: [], count: { value: 0, exact: true }, primaryKey: ["id"], readOnly: false, readOnlyReason: null })
        });
    });

    afterEach(() => {
        Object.defineProperty(globalThis, "fetch", { configurable: true, writable: true, value: originalFetch });
    });

    it("opens on the list on a phone, and goes back to it from a table", async () => {
        setViewWidth(375);
        render(<TableEditorView/>);
        const row = await screen.findByRole("button", { name: /^posts/ });
        expect(isHidden(row)).toBe(false);
        expect(screen.queryByText("public.authors")).toBeNull();

        fireEvent.click(row);
        expect(isHidden(await screen.findByText("public.posts"))).toBe(false);
        expect(isHidden(screen.getByRole("button", { name: /^posts/ }))).toBe(true);

        // The list's own "Tables | Diagram" switch is off the page with the list.
        const back = screen.getAllByRole("button", { name: "Tables" }).filter(button => !isHidden(button));
        expect(back).toHaveLength(1);
        fireEvent.click(back[0]);
        await waitFor(() => expect(screen.queryByText("public.posts")).toBeNull());
        expect(isHidden(screen.getByRole("button", { name: /^posts/ }))).toBe(false);
    });

    it("selects the first table beside the list where there is room", async () => {
        setViewWidth(727);
        render(<TableEditorView/>);
        expect(isHidden(await screen.findByText("public.authors"))).toBe(false);
        expect(isHidden(screen.getByRole("button", { name: /^posts/ }))).toBe(false);
    });
});
