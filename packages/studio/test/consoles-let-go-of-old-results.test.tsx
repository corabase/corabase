/**
 * @jest-environment jsdom
 */
import React from "react";
import v8 from "node:v8";
import vm from "node:vm";
import { useEnTranslation } from "./en-translation";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

/**
 * A console left open all day must not keep the rows of every query it ran.
 *
 * Every function a render makes sees that render's variables, the rows on
 * screen among them. Two memoised functions that change at different moments
 * then hold each other's renders in a chain without end: a day of queries in
 * one tab held the results of all of them, half a megabyte a run for fifty
 * rows of articles.
 */

/** Each run's result, held weakly: what is still here after a collection is kept by the console. */
const results: WeakRef<object>[] = [];
const newResult = (): Record<string, unknown>[] => {
    const rows = [{ n: results.length, body: "x" }];
    results.push(new WeakRef(rows));
    return rows;
};

const databaseAdmin = {
    executeSql: async (sql: string) => sql.startsWith("select ") ? newResult() : [],
    fetchAvailableDatabases: async () => ["postgres"],
    fetchAvailableRoles: async () => ["postgres"],
    fetchCurrentDatabase: async () => "postgres"
};
const appContext = {
    databaseAdmin,
    authController: { user: { uid: "admin-1", email: "admin@example.test", displayName: null, roles: ["admin"] } }
};
const appClient = {
    admin: { listUsersPaginated: async () => ({ users: [], total: 0, limit: 50, offset: 0 }) },
    data: { rows: newResult }
};
const apiConfig = { apiUrl: "http://api.test", getAuthToken: async () => "admin-token" };
const registry = { collections: [], getCollection: () => undefined };
const snackbar = { open: () => undefined, close: () => undefined };
const sidePanel = { open: () => undefined, close: () => undefined };

import { NO_TABLES } from "./helpers/tableDescriptors";

jest.mock("@corabase/app", () => ({
    useTranslation: () => useEnTranslation(),
    useStudioCapabilities: () => ({ codebase: true }),
    useCorabaseContext: () => appContext,
    useCorabaseClient: () => appClient,
    useApiBase: () => "http://api.test/api",
    useApiConfig: () => apiConfig,
    useSnackbarController: () => snackbar,
    useModeController: () => ({ mode: "light", setMode: () => undefined }),
    useStudioUrlController: () => ({}),
    useStudioCollectionRegistry: () => registry,
    useTableDescriptors: () => NO_TABLES,
    useStudioSidePanelController: () => sidePanel,
    IconForView: () => null,
    ErrorView: ({ error }: { error: unknown }) => <div role="alert">{String(error)}</div>,
    ConfirmationDialog: () => null,
    UserSelectPopover: () => null
}));

const editorModel: { text: string; onRun?: (selectedText?: string) => void } = { text: "" };

function FakeEditor({ ref, value, onChange, onRun }: {
    ref?: React.Ref<{ getSelectedText: () => string | undefined; getValue: () => string }>;
    value: string;
    onChange: (value: string) => void;
    onRun?: (selectedText?: string) => void;
}) {
    editorModel.onRun = onRun;
    React.useLayoutEffect(() => { editorModel.text = value; }, [value]);
    React.useImperativeHandle(ref, () => ({
        getSelectedText: () => undefined,
        getValue: () => editorModel.text
    }));
    return <textarea aria-label="Editor" value={value} onChange={(e) => {
        editorModel.text = e.target.value;
        onChange(e.target.value);
    }}/>;
}

jest.mock("../src/components/SQLEditor/MonacoEditor", () => ({ MonacoEditor: FakeEditor }));
jest.mock("../src/components/JSEditor/JSMonacoEditor", () => ({ JSMonacoEditor: FakeEditor }));

import { SQLEditor } from "../src/components/SQLEditor/SQLEditor";
import { JSEditor } from "../src/components/JSEditor/JSEditor";

v8.setFlagsFromString("--expose_gc");
const collectGarbage: () => void = vm.runInNewContext("gc");

const RUNS = 12;
/**
 * The result on screen, the one before it (React keeps the last render beside
 * the current one), and one more for a memoised function that has not changed
 * since. Without the fix all twelve are alive.
 */
const MAY_LIVE = 3;

async function runEach(text: (run: number) => string): Promise<number> {
    for (let run = 0; run < RUNS; run++) {
        fireEvent.change(await screen.findByLabelText("Editor"), { target: { value: text(run) } });
        await act(async () => { editorModel.onRun?.(); });
        await waitFor(() => expect(results).toHaveLength(run + 1));
        await act(async () => undefined);
    }
    // A WeakRef made or read in this turn is held until the turn ends.
    await new Promise(resolve => setTimeout(resolve, 0));
    collectGarbage();
    return results.filter(ref => ref.deref() !== undefined).length;
}

beforeEach(() => {
    localStorage.clear();
    results.length = 0;
    editorModel.text = "";
});
afterEach(cleanup);

describe("a console that ran many queries", () => {
    it("SQL: holds the last results, not every one since it was opened", async () => {
        render(<SQLEditor/>);
        expect(await runEach(run => `select ${run} as n`)).toBeLessThanOrEqual(MAY_LIVE);
    });

    it("JS: holds the last results, not every one since it was opened", async () => {
        render(<JSEditor/>);
        expect(await runEach(run => `return client.data.rows(${run})`)).toBeLessThanOrEqual(MAY_LIVE);
    });
});
