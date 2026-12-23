/**
 * @jest-environment jsdom
 */
import React from "react";
import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import { render, waitFor } from "@testing-library/react";
import { resetDeprecationWarningsForTests } from "@corabase/common";
import type { AdminCollection } from "@corabase/cms-types";
import { CollectionPanel, RowDetail, RowForm } from "@corabase/cms";
import { db, InCorabase } from "../recipes/recipe_harness";

// jsdom measures nothing: give the table a laptop-sized viewport.
jest.mock("react-use-measure", () => () => [() => undefined, { width: 1440, height: 900, top: 0, left: 0, bottom: 0, right: 0, x: 0, y: 0 }]);

if (typeof globalThis.IntersectionObserver === "undefined") {
    class NoopIntersectionObserver {
        observe() { /* nothing scrolls in jsdom */ }
        unobserve() { /* nothing scrolls in jsdom */ }
        disconnect() { /* nothing scrolls in jsdom */ }
    }
    Object.defineProperty(globalThis, "IntersectionObserver", { value: NoopIntersectionObserver, configurable: true });
}

/**
 * The panel never warns about itself. A name kept for the apps written against
 * it warns whoever reads it, and one of our own functions that still reads it
 * would tell every app to change code that is not theirs.
 */
const posts: AdminCollection = {
    slug: "posts",
    name: "Posts",
    singularName: "Post",
    properties: {
        id: { type: "string", name: "Id", isId: true },
        title: { type: "string", name: "Title" },
        status: { type: "string", name: "Status", enum: [{ id: "draft", label: "Draft" }, { id: "live", label: "Live" }] }
    }
};

let warned: string[];
beforeEach(() => {
    resetDeprecationWarningsForTests();
    warned = [];
    jest.spyOn(console, "warn").mockImplementation(message => {
        if (String(message).startsWith("[Corabase] Deprecated")) warned.push(String(message));
    });
    db.rows.posts = [{ id: "p1", title: "Hello world", status: "draft" }];
});
afterEach(() => {
    jest.restoreAllMocks();
});

const panel = (defaultViewMode: AdminCollection["defaultViewMode"]) =>
    <CollectionPanel collection={{ ...posts, defaultViewMode, kanban: { columnProperty: "status" } }}/>;

it.each<[string, () => React.ReactNode]>([
    ["a table", () => panel("table")],
    ["a list", () => panel("list")],
    ["cards", () => panel("cards")],
    ["a board", () => panel("kanban")],
    ["a form", () => <RowForm collection={posts} id="p1"/>],
    ["a record", () => <RowDetail collection={posts} id="p1"/>]
])("%s is drawn without a deprecation warning", async (_name, draw) => {
    const { container } = render(<InCorabase>{draw()}</InCorabase>);
    await waitFor(() => expect(container.innerHTML).toContain("Hello world"), { timeout: 10_000 });
    expect(warned).toEqual([]);
});
