/**
 * @jest-environment jsdom
 */
import React from "react";
import type { AdminCollection, AdminRow } from "@corabase/cms-types";
import { describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { KanbanView } from "@corabase/ui";
import { CorabaseI18nProvider } from "@corabase/app";

import { createBoardCardBindingComponent } from "../../src/components/CollectionViewBinding/BoardCardBinding";

/**
 * A board card opens its record, so it is a button with the record's name, as
 * a list row and a card are.
 *
 * The only role it had was the one of dnd-kit's drag handle, which the
 * keyboard could not use. With that gone, a screen reader found loose text and
 * the end-to-end helpers (`itemFor`, `items` in tests/e2e/tests/admin-helpers.ts)
 * found nothing.
 */

jest.mock("@corabase/app", () => {
    const overrides: Record<string, unknown> = {
        useAuthController: () => ({ user: { uid: "u1" } }),
        useCustomizationController: () => ({ plugins: [], propertyConfigs: {}, locale: undefined }),
        useAnalyticsController: () => ({}),
        useCorabaseContext: () => ({}),
        useStorageSource: () => ({}),
        IconForView: () => <svg/>
    };
    return new Proxy({}, {
        get: (_t, key: string | symbol) =>
            (typeof key === "string" && key in overrides)
                ? overrides[key]
                : (jest.requireActual("@corabase/app") as Record<string | symbol, unknown>)[key]
    });
});

class NoObserver {
    observe() { /* nothing laid out */ }
    unobserve() { /* nothing laid out */ }
    disconnect() { /* nothing laid out */ }
}
Object.assign(global, { ResizeObserver: NoObserver, IntersectionObserver: NoObserver });

const collection: AdminCollection = {
    slug: "tickets",
    name: "Tickets",
    properties: { subject: { type: "string", name: "Subject" }, status: { type: "string", name: "Status" } }
};
const id = "0b7f6a52-6f0e-4b8e-9d55-0a1f3f1f2c11";
const ticket: AdminRow = { id, path: "tickets", values: { subject: "Broken screen", status: "open" } };

function board(options: Partial<Parameters<typeof createBoardCardBindingComponent>[1]> = {}) {
    const opened: string[] = [];
    const Card = createBoardCardBindingComponent(collection, {
        onClick: (entity) => { opened.push(String(entity.id)); },
        selectionEnabled: true,
        renderActions: () => <button type="button">Resolve</button>,
        ...options
    });
    render(<CorabaseI18nProvider locale="en">
        <KanbanView
            columns={["open", "done"]}
            columnLabels={{ open: "Open", done: "Done" }}
            data={[{ id, data: ticket }]}
            assignColumn={(item) => String(item.data.values?.status)}
            ItemComponent={Card}/>
    </CorabaseI18nProvider>);
    return { opened };
}

// The locators of the end-to-end helpers, as they are written there.
const itemFor = () => screen.getByRole("button", { name: new RegExp(`^Select ${id}\\b`) });
const items = () => screen.getAllByRole("button", { name: /^Select [0-9a-f-]{36}\b/ });

describe("a board card", () => {
    it("is found by the end-to-end helpers, in its column, with its controls inside", () => {
        board();
        expect(items()).toEqual([itemFor()]);
        expect(within(screen.getByRole("group", { name: "Open" })).getByRole("button", { name: /^Select/ })).toBe(itemFor());
        expect(itemFor().textContent).toContain("Broken screen");
        within(itemFor()).getByRole("button", { name: "Resolve" });
        within(itemFor()).getByRole("checkbox");
    });

    it("is reached with Tab, and Enter and Space open its record", () => {
        const { opened } = board();
        expect(itemFor().tabIndex).toBe(0);
        fireEvent.keyDown(itemFor(), { key: "Enter" });
        fireEvent.keyDown(itemFor(), { key: " " });
        expect(opened).toEqual([id, id]);
    });

    it("leaves the keys of its own controls to them", () => {
        const { opened } = board();
        fireEvent.keyDown(screen.getByRole("button", { name: "Resolve" }), { key: "Enter" });
        fireEvent.keyDown(screen.getByRole("checkbox"), { key: " " });
        expect(opened).toEqual([]);
    });

    it("opens its record once per click", () => {
        const { opened } = board();
        fireEvent.click(itemFor());
        expect(opened).toEqual([id]);
    });

    it("that opens nothing is no button", () => {
        board({ onClick: undefined });
        expect(screen.queryByRole("button", { name: /^Select/ })).toBeNull();
    });
});
