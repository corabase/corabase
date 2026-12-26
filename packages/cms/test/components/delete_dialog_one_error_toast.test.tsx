/**
 * @jest-environment jsdom
 *
 * A bulk delete that fails row after row says so once.
 *
 * Each failed row opened its own error snackbar, from the per-row failure
 * handler, over a delete that can walk 20,000 rows: a mass foreign-key refusal
 * queued a toast per row, three on screen at a time for as long as it took.
 * The rows' failures are now collected, and the summary names how many and why.
 */
import React from "react";
import { describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { CorabaseApiError } from "@corabase/types";
import type { AdminCollection, AdminRowSelection, AdminRow } from "@corabase/cms-types";

const toasts: { type: string; title?: string; message?: string }[] = [];

jest.mock("@corabase/app", () => {
    const overrides: Record<string, unknown> = {
        useData: () => ({ table: () => ({}) }),
        useSnackbarController: () => ({ open: (t: { type: string; title?: string; message?: string }) => toasts.push(t), close: () => undefined }),
        deleteRowWithCallbacks: async ({ entity, onDeleteFailure }: {
            entity: AdminRow<Record<string, unknown>>;
            onDeleteFailure: (entity: AdminRow<Record<string, unknown>>, e: Error) => void;
        }) => {
            if (Number(entity.id) % 4 === 0) return true;
            if (entity.path === "guarded") {
                onDeleteFailure(entity, new CorabaseApiError("Internal Server Error", { status: 500, details: { dbCode: "P0001", dbMessage: "kept by law" } }));
                return false;
            }
            onDeleteFailure(entity, new Error(`Cannot delete: product ${entity.id} is referenced by "orders".`));
            return false;
        }
    };
    return new Proxy({}, {
        get: (_t, key: string | symbol) =>
            (typeof key === "string" && key in overrides)
                ? overrides[key]
                : (jest.requireActual("@corabase/app") as Record<string | symbol, unknown>)[key]
    });
});
jest.mock("../../src/hooks", () => ({ useAdminContext: () => ({}) }));
jest.mock("../../src/components/EntityViewBinding", () => ({ RowViewBinding: () => null }));

import { CorabaseI18nProvider } from "@corabase/app";
import { DeleteEntityDialog } from "../../src/components/DeleteEntityDialog";

const collection: AdminCollection<Record<string, unknown>> = { slug: "products", name: "Products", properties: {} };
const rows = Array.from({ length: 40 }, (_, i): AdminRow<Record<string, unknown>> => ({ id: String(i + 1), path: "products", values: {} }));

async function deleteAll(entities: AdminRow<Record<string, unknown>>[]) {
    jest.spyOn(console, "error").mockImplementation(() => undefined);
    toasts.length = 0;
    render(
        <CorabaseI18nProvider locale="en">
            <DeleteEntityDialog
                target={{ type: "entities", entities } as AdminRowSelection<Record<string, unknown>>}
                path="products"
                collection={collection}
                open={true}
                onClose={() => undefined}/>
        </CorabaseI18nProvider>
    );
    await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: /delete/i }));
        await new Promise(resolve => setTimeout(resolve, 20));
    });
}

describe("DeleteEntityDialog — a bulk delete with failures", () => {
    it("opens one snackbar, naming how many rows failed and the first reason", async () => {
        await deleteAll(rows);
        expect(toasts).toHaveLength(1);
        expect(toasts[0].type).toBe("warning");
        expect(toasts[0].message).toContain("30");
        expect(toasts[0].message).toContain(`Cannot delete: product 1 is referenced by "orders".`);
    });

    it.each([1, 2])("gives the database's reason where the server sent it: %s rows", async (count) => {
        await deleteAll([1, 2].slice(0, count).map(id => ({ id: String(id), path: "guarded", values: {} })));
        expect(toasts).toHaveLength(1);
        expect(toasts[0].message).toContain("kept by law");
    });
});
