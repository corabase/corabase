/**
 * @jest-environment jsdom
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { useEnTranslation } from "./en-translation";

/**
 * Monaco's script comes from a CDN. Where it is refused (a company network, no
 * internet) or never arrives, its component says "Loading..." for good, and
 * the SQL and JavaScript consoles could not be used at all.
 */
let init: () => Promise<unknown>;

jest.mock("@monaco-editor/react", () => ({
    __esModule: true,
    default: function Editor({ loading }: { loading?: React.ReactNode }) {
        return <div data-testid="monaco">{loading ?? "Loading..."}</div>;
    },
    loader: { init: () => init() }
}));

jest.mock("@corabase/app", () => ({
    useTranslation: () => useEnTranslation(),
    useModeController: () => ({ mode: "light", setMode: () => undefined })
}));

import { JSMonacoEditor, type JSMonacoEditorHandle } from "../src/components/JSEditor/JSMonacoEditor";
import { MonacoEditor, type MonacoEditorHandle } from "../src/components/SQLEditor/MonacoEditor";

function Console({ handle, onRun }: { handle: React.Ref<MonacoEditorHandle>; onRun: (selected?: string) => void }) {
    const [value, setValue] = React.useState("select 1");
    return <MonacoEditor ref={handle} value={value} onChange={(next) => setValue(next ?? "")} onRun={onRun}/>;
}

function Script({ handle }: { handle: React.Ref<JSMonacoEditorHandle> }) {
    const [value, setValue] = React.useState("a c");
    return <JSMonacoEditor ref={handle} value={value} onChange={(next) => setValue(next ?? "")}/>;
}

describe("a code editor whose script cannot be fetched", () => {
    beforeEach(() => { jest.useFakeTimers(); });
    afterEach(() => { jest.useRealTimers(); });

    it("is a text field that says so, runs with Cmd+Enter and hands the host its text", async () => {
        init = () => Promise.reject(new Event("error"));
        const handle = React.createRef<MonacoEditorHandle>();
        const onRun = jest.fn();
        await act(async () => { render(<Console handle={handle} onRun={onRun}/>); });

        expect(screen.getByRole("status").textContent).toMatch(/could not be loaded/);
        const field = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Code, as plain text" });
        fireEvent.change(field, { target: { value: "select 2; select 3" } });
        expect(handle.current?.getValue()).toBe("select 2; select 3");

        field.setSelectionRange(0, 9);
        expect(handle.current?.getSelectedText()).toBe("select 2;");
        fireEvent.keyDown(field, { key: "Enter", metaKey: true });
        expect(onRun).toHaveBeenCalledWith("select 2;");
    });

    it("takes what the sidebar inserts, where the caret is", async () => {
        init = () => Promise.reject(new Event("error"));
        const handle = React.createRef<JSMonacoEditorHandle>();
        await act(async () => { render(<Script handle={handle}/>); });
        const field = screen.getByRole<HTMLTextAreaElement>("textbox");
        field.setSelectionRange(2, 2);
        act(() => handle.current?.insertText("b "));
        expect(field.value).toBe("a b c");
    });

    it("waits for a slow one, and not for ever", async () => {
        init = () => new Promise(() => undefined);
        await act(async () => { render(<Console handle={null} onRun={() => undefined}/>); });
        act(() => { jest.advanceTimersByTime(10_000); });
        expect(screen.getByTestId("monaco")).toBeTruthy();
        act(() => { jest.advanceTimersByTime(6_000); });
        expect(screen.getByRole("textbox")).toBeTruthy();
    });

    it("is Monaco when it arrives", async () => {
        init = () => Promise.resolve({});
        await act(async () => { render(<Console handle={null} onRun={() => undefined}/>); });
        act(() => { jest.advanceTimersByTime(60_000); });
        expect(screen.getByTestId("monaco")).toBeTruthy();
        expect(screen.queryByRole("textbox")).toBeNull();
    });
});
