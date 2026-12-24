import React from "react";
import { act, render, waitFor } from "@testing-library/react";
import { useRelationSelector } from "../../src/hooks/data/useRelationSelector";
import type { AdminCollection } from "@corabase/cms-types";

/**
 * A picker kept mounted while its `path` changes read its options from the
 * new path and handed them out as relations to the old one, so picking one
 * stored a reference to a record of the wrong collection.
 */

jest.mock("../../src/hooks/data/useData", () => ({
    useData: () => (globalThis as { __mockDataClient?: unknown }).__mockDataClient
}));

const collection: AdminCollection = { slug: "targets", name: "Targets", properties: { name: { type: "string" } } };

describe("useRelationSelector — the target path", () => {

    beforeEach(() => {
        (globalThis as { __mockDataClient?: unknown }).__mockDataClient = {
            table: (path: string) => ({
                find: async () => ({ data: [{ id: `${path}-1`, path, values: { name: `${path} one` } }], meta: { hasMore: false } })
            })
        };
    });

    afterEach(() => {
        delete (globalThis as { __mockDataClient?: unknown }).__mockDataClient;
    });

    it("hands out relations to the collection it read the options from", async () => {
        const state: { current?: ReturnType<typeof useRelationSelector> } = {};
        function Probe({ path }: { path: string }) {
            state.current = useRelationSelector({ path, collection });
            return null;
        }
        const { rerender } = render(<Probe path="authors"/>);
        await waitFor(() => expect(state.current!.items[0]?.id).toBe("authors-1"));
        expect(state.current!.items[0].relation.path).toBe("authors");

        rerender(<Probe path="editors"/>);
        await waitFor(() => expect(state.current!.items[0]?.id).toBe("editors-1"));
        expect(state.current!.items[0].relation.path).toBe("editors");
    });

    it("offers no option of the filter before, not while the new one is read and not when that fails", async () => {
        // The cities of the country chosen above: another country, other cities.
        const reads: { country: unknown; answer: (rows: string[]) => void; fail: () => void }[] = [];
        (globalThis as { __mockDataClient?: unknown }).__mockDataClient = {
            table: (path: string) => ({
                find: ({ where }: { where: { country: [string, string] } }) => new Promise((resolve, reject) => reads.push({
                    country: where.country[1],
                    answer: (rows) => resolve({ data: rows.map((id) => ({ id, path, values: { name: id } })), meta: { hasMore: false } }),
                    fail: () => reject(new Error("Failed to fetch"))
                }))
            })
        };
        const logged = jest.spyOn(console, "error").mockImplementation(() => undefined);
        const shown: string[] = [];
        const state: { current?: ReturnType<typeof useRelationSelector> } = {};
        function Probe({ country }: { country: string }) {
            state.current = useRelationSelector({ path: "cities", collection, fixedFilter: { country: ["==", country] } });
            shown.push(`${country}: ${state.current.items.map((item) => item.id).join(" ")}${state.current.isLoading ? "…" : ""}`);
            return null;
        }
        const { rerender } = render(<Probe country="es"/>);
        await waitFor(() => expect(reads).toHaveLength(1));
        await act(async () => reads[0].answer(["Madrid", "Vigo"]));
        expect(shown.at(-1)).toBe("es: Madrid Vigo");

        shown.length = 0;
        rerender(<Probe country="it"/>);
        await waitFor(() => expect(reads.at(-1)?.country).toBe("it"));
        expect([...new Set(shown)]).toEqual(["it: …"]);
        await act(async () => reads.at(-1)!.fail());
        expect(shown.at(-1)).toBe("it: ");
        expect(state.current!.error?.message).toBe("Failed to fetch");

        rerender(<Probe country="es"/>);
        await waitFor(() => expect(reads.at(-1)?.country).toBe("es"));
        await act(async () => reads.at(-1)!.answer(["Madrid", "Vigo"]));
        expect(shown.at(-1)).toBe("es: Madrid Vigo");
        logged.mockRestore();
    });
});
