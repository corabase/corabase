/**
 * @jest-environment jsdom
 */
import React from "react";
import { useEnTranslation } from "./en-translation";
import { describe, expect, it, jest, beforeEach } from "@jest/globals";
import { render } from "@testing-library/react";

/**
 * The SQL console's completions, registered with Monaco's one page-wide
 * language registry.
 *
 * Monaco does not run in jsdom, so `@monaco-editor/react` is stood in for by
 * a component that mounts a fake editor and a fake `monaco` whose registry
 * records what is registered and what is disposed.
 */

type Provider = {
    provideCompletionItems: (model: unknown, position: unknown) => { suggestions: { label: string; detail: string }[] };
};

const registry: { provider: Provider; disposed: boolean }[] = [];

const fakeMonaco = {
    KeyMod: { CtrlCmd: 2048 },
    KeyCode: { Enter: 3 },
    typescript: {
        ScriptTarget: { ESNext: 99 },
        ModuleKind: { ESNext: 99 },
        typescriptDefaults: {
            setCompilerOptions: () => undefined,
            setDiagnosticsOptions: () => undefined,
            addExtraLib: () => ({ dispose: () => undefined })
        }
    },
    languages: {
        CompletionItemKind: { Field: 3, Class: 5, Keyword: 17 },
        registerCompletionItemProvider: (_language: string, provider: Provider) => {
            const entry = { provider, disposed: false };
            registry.push(entry);
            return { dispose: () => { entry.disposed = true; } };
        }
    }
};

/** Each action added to an editor, and whether it was disposed. */
const actions: { id: string; disposed: boolean }[] = [];

const fakeEditor = {
    addAction: ({ id }: { id: string }) => {
        const entry = { id, disposed: false };
        actions.push(entry);
        return { dispose: () => { entry.disposed = true; } };
    },
    focus: () => undefined,
    onKeyDown: () => undefined,
    onDidBlurEditorText: () => undefined,
    getSelection: () => null,
    getModel: () => null,
    getValue: () => ""
};

jest.mock("@monaco-editor/react", () => ({
    __esModule: true,
    loader: { init: () => Promise.resolve(fakeMonaco) },
    default: function Editor({ onMount }: { onMount: (editor: unknown, monaco: unknown) => void }) {
        // Once per editor, as the real one calls it.
        const mount = React.useRef(onMount);
        React.useEffect(() => { mount.current(fakeEditor, fakeMonaco); }, []);
        return <div data-testid="editor"/>;
    }
}));

jest.mock("@corabase/app", () => ({
    useTranslation: () => useEnTranslation(),
    useModeController: () => ({ mode: "light", setMode: () => undefined })
}));

import { MonacoEditor } from "../src/components/SQLEditor/MonacoEditor";
import { JSMonacoEditor } from "../src/components/JSEditor/JSMonacoEditor";

/** A model holding `text`, with the cursor at its end on one line. */
function modelOf(text: string) {
    return {
        getWordUntilPosition: () => ({ startColumn: text.length + 1, endColumn: text.length + 1 }),
        getValueInRange: () => text,
        getValue: () => text
    };
}

const position = { lineNumber: 1, column: 1 };

beforeEach(() => {
    registry.length = 0;
    actions.length = 0;
});

/**
 * Monaco keeps an action's command, menu entry and shortcut in registries of
 * the whole page. One that is not disposed holds its editor, and the editor
 * its elements: every visit to a console left 400 of them behind.
 */
describe("a console's run action", () => {
    it.each([
        ["SQL", () => <MonacoEditor value="" onChange={() => undefined}/>],
        ["JS", () => <JSMonacoEditor value="" onChange={() => undefined}/>]
    ])("%s: is disposed when the editor unmounts", (_console, view) => {
        const { unmount } = render(view());
        expect(actions.map(action => action.disposed)).toEqual([false]);
        unmount();
        expect(actions.map(action => action.disposed)).toEqual([true]);
    });
});

describe("the SQL console's completion provider", () => {
    it("is disposed when the editor unmounts, so a second visit offers each name once", () => {
        const schemas = { public: [{ schemaName: "public", tableName: "posts", columns: [{ name: "id", dataType: "integer" }] }] };

        const first = render(<MonacoEditor value="" onChange={() => undefined} schemas={schemas}/>);
        first.unmount();
        render(<MonacoEditor value="" onChange={() => undefined} schemas={schemas}/>);

        const live = registry.filter(entry => !entry.disposed);
        expect(registry).toHaveLength(2);
        expect(live).toHaveLength(1);

        const offered = live.flatMap(entry =>
            entry.provider.provideCompletionItems(modelOf("SELECT * FROM "), position).suggestions
        ).filter(suggestion => suggestion.label === "posts");
        expect(offered).toHaveLength(1);
    });

    it("offers suggestions when a table's name holds a regular-expression character", () => {
        const schemas = {
            public: [
                { schemaName: "public", tableName: "legacy(2019", columns: [{ name: "old_id", dataType: "integer" }] },
                { schemaName: "public", tableName: "posts", columns: [{ name: "title", dataType: "text" }] }
            ]
        };
        render(<MonacoEditor value="" onChange={() => undefined} schemas={schemas}/>);

        const [{ provider }] = registry;
        const labels = provider.provideCompletionItems(modelOf("SELECT  FROM posts"), position)
            .suggestions.map(suggestion => suggestion.label);
        expect(labels).toContain("posts");
        // A column of the table the text names, and none of the one it does not.
        expect(labels).toContain("title");
        expect(labels).not.toContain("old_id");
    });
});
