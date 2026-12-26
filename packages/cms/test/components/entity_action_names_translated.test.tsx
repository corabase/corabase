/**
 * @jest-environment jsdom
 */
import React from "react";
import { beforeAll, describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react";
import type { RowAction, AdminRow } from "@corabase/cms-types";

/**
 * The built-in record actions are named in the admin's language.
 *
 * "Edit", "Copy", "Delete", "Remove" and "Reset Password" were English
 * literals on the actions themselves, rendered as `action.name` beside a row
 * menu otherwise in Italian. They carry a `nameKey` now; an action of the
 * project's own, without one, still shows its `name` as written. The row's
 * icon-only controls are named in the same language.
 */

jest.mock("../../src/hooks/useAdminContext", () => {
    const context = { sidePanelController: {} };
    return { useAdminContext: () => context };
});

jest.mock("@corabase/app", () => {
    const overrides: Record<string, unknown> = {
        useSlot: () => [],
        getIcon: () => null,
        getRowFromCache: () => undefined,
        getLocalChangesBackup: () => false
    };
    return new Proxy({}, {
        get: (_t, key: string | symbol) =>
            (typeof key === "string" && key in overrides)
                ? overrides[key]
                : (jest.requireActual("@corabase/app") as Record<string | symbol, unknown>)[key]
    });
});

import { CorabaseI18nProvider } from "@corabase/app";
import { CollectionRowActions } from "../../src/components/CollectionTableBinding/CollectionRowActions";
import { copyRowAction, editRowAction } from "../../src/components/common/default_entity_actions";
import { mergeRowActions } from "../../src/util/entity_actions";

beforeAll(() => {
    Object.assign(Element.prototype, {
        hasPointerCapture: () => false,
        setPointerCapture: () => undefined,
        releasePointerCapture: () => undefined,
        scrollIntoView: () => undefined
    });
});

const post: AdminRow<Record<string, unknown>> = { id: "7", path: "posts", values: {} };

const publish: RowAction = { key: "publish", name: "Publish", collapsed: true, onClick: () => undefined };

function renderRow(actions: RowAction[]) {
    return render(
        <CorabaseI18nProvider locale="it">
            <CollectionRowActions
                adminRow={post}
                path="posts"
                width={140}
                size="m"
                actions={actions}
                openRowMode="side_panel"/>
        </CorabaseI18nProvider>
    );
}

describe("entity action names, in Italian", () => {
    it("names the built-in Edit button in Italian, and a custom action as written", async () => {
        renderRow([editRowAction, { ...copyRowAction, collapsed: true }, publish]);

        expect(await screen.findByRole("button", { name: "Modifica" })).toBeTruthy();
        expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();

        const trigger = screen.getAllByRole("button").find(b => b.hasAttribute("aria-haspopup"))!;
        fireEvent.keyDown(trigger, { key: "Enter" });
        const items = screen.getAllByRole("menuitem").map(item => item.textContent);
        expect(items).toContain("Copia");
        expect(items).toContain("Publish");
    });

    it("names the row's menu button and its selection checkbox", async () => {
        render(
            <CorabaseI18nProvider locale="it">
                <CollectionRowActions
                    adminRow={post}
                    path="posts"
                    width={140}
                    size="m"
                    actions={[publish]}
                    selectionEnabled
                    isSelected={false}
                    openRowMode="side_panel"/>
            </CorabaseI18nProvider>
        );
        expect(await screen.findByRole("button", { name: "Altre azioni" })).toBeTruthy();
        expect(screen.getByRole("checkbox", { name: "Seleziona 7" })).toBeTruthy();
    });

    it("an override that renames a built-in shows its own name", async () => {
        const [renamed] = mergeRowActions([editRowAction], [{ ...editRowAction, nameKey: undefined, name: "Open" }]);
        const [plain] = mergeRowActions([editRowAction], [{ key: "edit", name: "Open", onClick: () => undefined }]);
        expect(renamed.nameKey).toBeUndefined();
        expect(plain.nameKey).toBeUndefined();

        renderRow([plain]);
        expect(await screen.findByRole("button", { name: "Open" })).toBeTruthy();
    });
});
