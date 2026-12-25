/**
 * @jest-environment jsdom
 *
 * A cell's popup whose row cannot be read says so.
 *
 * The popup reads the row before it opens. When the read was refused, or the
 * row was deleted by then, the click on the cell's button did nothing at all.
 */
import React from "react";
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, render } from "@testing-library/react";
import type { AdminCollection } from "@corabase/cms-types";

const toasts: { type?: string; title?: string; message?: string }[] = [];
const mockRead: { answer: () => Promise<unknown> } = { answer: async () => undefined };

jest.mock("@corabase/app", () => {
    const data = { table: () => ({ findById: () => mockRead.answer() }) };
    const t = (key: string) => key;
    const overrides: Record<string, unknown> = {
        useData: () => data,
        useTranslation: () => ({ t }),
        useSnackbarController: () => ({ open: (toast: (typeof toasts)[number]) => toasts.push(toast), close: () => undefined })
    };
    return new Proxy({}, {
        get: (_t, key: string | symbol) =>
            (typeof key === "string" && key in overrides)
                ? overrides[key]
                : (jest.requireActual("@corabase/app") as Record<string | symbol, unknown>)[key]
    });
});

import { PopupFormField } from "../../src/components/CollectionTableBinding/internal/popup_field/PopupFormField";

const collection: AdminCollection<{ tags: string[] }> = {
    slug: "items",
    name: "Items",
    properties: { tags: { type: "array", of: { type: "string" } } }
};

async function open(whenStored?: () => Promise<void>) {
    const onClose = jest.fn();
    await act(async () => {
        render(<PopupFormField<{ tags: string[] }>
            tableKey="t"
            entityId="1"
            propertyKey="tags"
            collection={collection}
            path="items"
            open
            onClose={onClose}
            whenStored={whenStored}
            container={document.body}/>);
    });
    return onClose;
}

describe("a cell's popup whose row cannot be read", () => {
    beforeEach(() => {
        toasts.length = 0;
    });

    it("says why, and closes", async () => {
        mockRead.answer = async () => { throw new Error("Failed to fetch"); };
        const onClose = await open();
        expect(toasts).toEqual([{ type: "error", title: "error_loading_data", message: "Failed to fetch" }]);
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    // Read before the last popup's save was stored, the row lacked it, and the
    // next save of that list undid it.
    it("is not read before what was saved in it is stored", async () => {
        const read = jest.fn(async () => undefined);
        mockRead.answer = read;
        let land = () => undefined as void;
        await open(() => new Promise<void>(resolve => { land = resolve; }));
        expect(read).not.toHaveBeenCalled();
        await act(async () => land());
        expect(read).toHaveBeenCalledTimes(1);
    });

    it("says that the row is gone, and closes", async () => {
        mockRead.answer = async () => undefined;
        const onClose = await open();
        expect(toasts).toEqual([{ type: "error", title: "entity_not_found", message: "entity_not_found_body" }]);
        expect(onClose).toHaveBeenCalledTimes(1);
    });
});
