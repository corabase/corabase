/**
 * @jest-environment jsdom
 */
import React from "react";
import { col, defineTable } from "@corabase/types";
import type { TableDescriptorsState } from "@corabase/app";
import { useEnTranslation } from "./en-translation";
import { servedTables } from "./helpers/servedTables";
import { readyTables } from "./helpers/tableDescriptors";
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react";

/**
 * Everything in the JS console's sidebar replaced the script in the open tab:
 * a snippet, a history entry, and even a column's name, which left `"title"`
 * where the script had been.
 */

const posts = defineTable("posts", { columns: { id: col.serial().primaryKey(), title: col.text() }, rls: "admin-only" });
const tables: TableDescriptorsState = readyTables(servedTables([posts]));
const appContext = { authController: { user: { uid: "admin-1", email: "admin@example.test", displayName: null, roles: ["admin"] } } };
const appClient = { admin: { listUsersPaginated: async () => ({ users: [], total: 0, limit: 50, offset: 0 }) }, data: {} };
const apiConfig = { apiUrl: "http://api.test", getAuthToken: async () => "admin-token" };
const registry = { getCollection: () => undefined };

const snackbar = { open: jest.fn<(options: { message: string; action?: { label: string; onClick: () => void } }) => void>() };

jest.mock("@corabase/app", () => ({
    useStudioCapabilities: () => ({ codebase: true }),
    useCorabaseContext: () => appContext,
    useCorabaseClient: () => appClient,
    useApiConfig: () => apiConfig,
    useSnackbarController: () => snackbar,
    useTranslation: () => useEnTranslation(),
    useModeController: () => ({ mode: "light", setMode: jest.fn() }),
    useStudioUrlController: () => ({}),
    useStudioCollectionRegistry: () => registry,
    useTableDescriptors: () => tables,
    useStudioSidePanelController: () => ({ open: jest.fn(), close: jest.fn() }),
    IconForView: () => null,
    ErrorView: ({ error }: { error: unknown }) => <div role="alert">{String(error)}</div>,
    UserSelectPopover: () => null
}));

jest.mock("@corabase/client", () => ({
    createCorabaseClient: () => ({ data: {}, setAuthTokenGetter: () => undefined, close: () => undefined }),
    createMemoryStorage: () => ({ getItem: () => null, setItem: () => undefined, removeItem: () => undefined })
}));

/** Monaco with the caret at the end of its text. */
jest.mock("../src/components/JSEditor/JSMonacoEditor", () => ({
    JSMonacoEditor: ({ ref, value, onChange }: {
        ref?: React.Ref<{ getSelectedText: () => undefined; getValue: () => string; insertText: (text: string) => void }>;
        value: string;
        onChange: (value: string) => void;
    }) => {
        React.useImperativeHandle(ref, () => ({
            getSelectedText: () => undefined,
            getValue: () => value,
            insertText: (text: string) => onChange(value + text)
        }));
        return <textarea aria-label="Script" value={value} onChange={(e) => onChange(e.target.value)}/>;
    }
}));

import { JSEditor } from "../src/components/JSEditor/JSEditor";

const script = () => (screen.getByLabelText("Script") as HTMLTextAreaElement).value;
const type = (text: string) => fireEvent.change(screen.getByLabelText("Script"), { target: { value: text } });
const scriptTabs = () => screen.getAllByRole("tab").filter(tab => /^Script \d/.test(tab.textContent ?? ""));

beforeEach(() => {
    localStorage.clear();
    snackbar.open.mockClear();
});

describe("the JS console's sidebar", () => {
    it("puts a column's name where the caret is, and keeps the script", () => {
        render(<JSEditor/>);
        type("return row.");
        fireEvent.click(screen.getByRole("button", { name: "posts" }));
        fireEvent.click(screen.getByRole("button", { name: "title" }));

        expect(script()).toBe("return row.\"title\"");
        expect(scriptTabs()).toHaveLength(1);
    });

    it("opens a picked script beside one that was typed and never run", () => {
        render(<JSEditor/>);
        type("// an hour of work");
        fireEvent.click(screen.getByRole("button", { name: /find\(\) snippet/i }));

        expect(script()).toContain("find({ limit: 20 })");
        expect(scriptTabs()).toHaveLength(2);
        fireEvent.click(scriptTabs()[0]);
        expect(script()).toBe("// an hour of work");
    });

    it("fills the tab when it holds only the starter script", () => {
        render(<JSEditor/>);
        fireEvent.click(screen.getByRole("button", { name: /find\(\) snippet/i }));

        expect(script()).toContain("find({ limit: 20 })");
        expect(scriptTabs()).toHaveLength(1);
    });

    it("brings back a closed tab whose script was typed and never run, and offers nothing for one that lost nothing", () => {
        render(<JSEditor/>);
        type("// an hour of work");
        fireEvent.click(screen.getByLabelText("New tab"));
        expect(scriptTabs()).toHaveLength(2);

        // The starter script: nothing to bring back.
        fireEvent.click(screen.getAllByLabelText(/^Close tab/)[1]);
        expect(scriptTabs()).toHaveLength(1);
        expect(snackbar.open).not.toHaveBeenCalled();

        fireEvent.click(screen.getByLabelText("New tab"));
        fireEvent.click(screen.getAllByLabelText(/^Close tab/)[0]);
        expect(scriptTabs()).toHaveLength(1);
        const offer = snackbar.open.mock.calls[0]?.[0];
        expect(offer?.message).toBe("Script 1 closed.");
        expect(offer?.action?.label).toBe("Undo");

        act(() => offer?.action?.onClick());
        expect(scriptTabs()).toHaveLength(2);
        expect(script()).toBe("// an hour of work");
    });
});
