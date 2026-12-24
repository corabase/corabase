/**
 * @jest-environment jsdom
 */
import React from "react";
import { describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react";

/**
 * The rows of the SQL and JS consoles' sidebars from the keyboard.
 *
 * Schemas, tables, columns, saved snippets, past queries and reference cards
 * were a `div` with a click handler: no tab stop, no role, and an open row
 * looked no different from a closed one to a screen reader.
 */
jest.mock("@corabase/app", () => {
    const translation = { t: (key: string, vars?: { count?: number }) => vars?.count === undefined ? key : `${key} ${vars.count}`, i18n: { language: "en" } };
    return {
        useTranslation: () => translation,
        ErrorView: () => null,
        ConfirmationDialog: ({ title, body, onAccept }: { title: React.ReactNode, body: React.ReactNode, onAccept: () => void }) =>
            <div role="alertdialog">{title}{body}<button onClick={onAccept}>accept it</button></div>
    };
});

import { SQLEditorSidebar } from "../src/components/SQLEditor/SQLEditorSidebar";
import { JSEditorSidebar } from "../src/components/JSEditor/JSEditorSidebar";

const row = (name: string | RegExp) => {
    const found = screen.getByRole("button", { name });
    // A row with controls of its own must not hold them: a button in a button
    // is out of reach.
    expect(found.querySelector("button, [role='button']")).toBeNull();
    expect(found.parentElement?.closest("button")).toBeNull();
    return found;
};
const tab = (name: string) => fireEvent.click(screen.getByRole("tab", { name }));

describe("the SQL console's sidebar", () => {
    const select = jest.fn<(sql: string) => void>();
    const remove = jest.fn<(id: string) => void>();
    const show = () => render(<SQLEditorSidebar
        onSelectSnippet={select}
        onTableClick={() => undefined}
        snippets={[{ id: "s1", name: "Top posts", sql: "select 1", isFavorite: false, createdAt: 0 }]}
        history={["select 2"]}
        onDeleteSnippet={remove}
        schemas={{ public: [{ schemaName: "public", tableName: "posts", columns: [{ name: "title", dataType: "text", isPrimaryKey: false }] }] }}
        isSchemaLoading={false}
        schemaError={null}
        onRetrySchema={() => undefined}/>);

    it("opens and closes a schema and a table, and says which are open", () => {
        show();
        expect(row("public").getAttribute("aria-expanded")).toBe("true");
        expect(row("posts").getAttribute("aria-expanded")).toBe("false");
        fireEvent.click(row("posts"));
        expect(row("posts").getAttribute("aria-expanded")).toBe("true");
        expect(screen.getByText("title")).toBeTruthy();
        fireEvent.click(row("public"));
        expect(row("public").getAttribute("aria-expanded")).toBe("false");
        expect(screen.queryByText("posts")).toBeNull();
    });

    it("opens a saved snippet and a past query", () => {
        show();
        tab("studio_sql_sidebar_snippets");
        fireEvent.click(row("Top posts"));
        expect(select).toHaveBeenLastCalledWith("select 1");
        // Asked about by name first: a team's snippet is deleted for the team.
        fireEvent.click(row("studio_sql_sidebar_delete_snippet"));
        expect(remove).not.toHaveBeenCalled();
        expect(screen.getByRole("alertdialog").textContent).toContain("Top posts");
        fireEvent.click(row("accept it"));
        expect(remove).toHaveBeenCalledWith("s1");
        expect(screen.queryByRole("alertdialog")).toBeNull();
        expect(select).toHaveBeenCalledTimes(1);
        tab("studio_sql_sidebar_history");
        fireEvent.click(row("select 2"));
        expect(select).toHaveBeenLastCalledWith("select 2");
    });
});

describe("the JS console's sidebar", () => {
    const select = jest.fn<(code: string) => void>();
    const insert = jest.fn<(code: string) => void>();
    const insertText = jest.fn<(text: string) => void>();
    const remove = jest.fn<(id: string) => void>();
    const show = () => render(<JSEditorSidebar
        tables={[{ slug: "posts", name: "posts", columns: ["title"], primaryKey: ["id"] }]}
        snippets={[{ id: "s1", name: "Find posts", code: "return 1", isFavorite: false, createdAt: 0 }]}
        history={["return 2"]}
        onSelectSnippet={select}
        onDeleteSnippet={remove}
        onInsertCode={insert}
        onInsertText={insertText}/>);

    it("opens a table and inserts a column", () => {
        show();
        expect(row("posts").getAttribute("aria-expanded")).toBe("false");
        fireEvent.click(row("posts"));
        expect(row("posts").getAttribute("aria-expanded")).toBe("true");
        fireEvent.click(row("title"));
        expect(insertText).toHaveBeenLastCalledWith("\"title\"");
        expect(insert).not.toHaveBeenCalled();
    });

    it("inserts a reference card, and opens a snippet and a past run", () => {
        show();
        tab("studio_js_reference_title");
        fireEvent.click(row(/^studio_js_ref_who_am_i/));
        expect(insert).toHaveBeenLastCalledWith("return context.user;");
        tab("studio_sql_sidebar_snippets");
        fireEvent.click(row("Find posts"));
        expect(select).toHaveBeenLastCalledWith("return 1");
        // Asked about by name first: a team's snippet is deleted for the team.
        fireEvent.click(row("delete"));
        expect(remove).not.toHaveBeenCalled();
        expect(screen.getByRole("alertdialog").textContent).toContain("Find posts");
        fireEvent.click(row("accept it"));
        expect(remove).toHaveBeenCalledWith("s1");
        expect(screen.queryByRole("alertdialog")).toBeNull();
        expect(select).toHaveBeenCalledTimes(1);
        tab("studio_sql_sidebar_history");
        fireEvent.click(row("return 2"));
        expect(select).toHaveBeenLastCalledWith("return 2");
    });
});
