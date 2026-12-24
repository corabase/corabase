import React from "react";
import { act, render } from "@testing-library/react";
import type { AdminCollection, AdminRow } from "@corabase/cms-types";
import { clearFetchCache, populateFetchCache, useFetch } from "../../src/hooks/data/useFetch";
import { type DataTables, fakeTableAccessor } from "../helpers/fakes";

/**
 * A record opened from a list is on screen at once, from the row that was
 * clicked, and its subscription's first frame then brings the same values in a
 * new object. The form followed the object: every field of an open record drew
 * a second time to show what it showed.
 */

let mockDataClient: DataTables | undefined;

jest.mock("../../src/hooks/data/useData", () => ({ useData: () => mockDataClient }));
jest.mock("../../src/hooks/useCorabaseContext", () => ({ useCorabaseContext: () => ({}) }));

const collection: AdminCollection = { slug: "posts", name: "Posts", properties: {} };
const row = (title: string) => ({ id: "p1", path: "posts", values: { title, at: new Date("2026-01-02T03:04:05Z"), tags: ["a"] } });

describe("useFetch, handed the record it already shows", () => {
    afterEach(() => clearFetchCache());

    it("keeps the record it has, and takes one that differs", async () => {
        let deliver: ((record: AdminRow<Record<string, unknown>> | undefined) => void) | undefined;
        mockDataClient = {
            table: (slug) => fakeTableAccessor(slug, {
                listenById: (_id, onUpdate) => {
                    deliver = onUpdate;
                    return () => undefined;
                }
            })
        };
        const clicked = row("Hello");
        populateFetchCache("posts", [clicked]);
        const seen: unknown[] = [];
        function Probe() {
            const { entity, dataLoading } = useFetch({ path: "posts", entityId: "p1", collection });
            seen.push(entity);
            return <span>{String(dataLoading)}</span>;
        }
        const { container } = render(<Probe/>);
        expect(seen.at(-1)).toBe(clicked);

        await act(async () => deliver?.(row("Hello")));
        expect(new Set(seen).size).toBe(1);
        expect(container.textContent).toBe("false");

        const changed = row("Hello again");
        await act(async () => deliver?.(changed));
        expect(seen.at(-1)).toBe(changed);

        await act(async () => deliver?.(undefined));
        expect(seen.at(-1)).toBeUndefined();
    });
});
