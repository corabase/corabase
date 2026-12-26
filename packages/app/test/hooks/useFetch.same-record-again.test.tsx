import React from "react";
import { act, render } from "@testing-library/react";
import type { AdminCollection, AdminRow } from "@corabase/cms-types";
import { useCreateFormex } from "@corabase/forms";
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

    // A record saved here and put back before its next frame, by a hook, a
    // trigger or another person: the frame holds what the first one held, and
    // it is news to a form that has shown the saved values since. Without it
    // the form kept them, and wrote them back with the next save.
    it.each(["a subscription", "a read after each change"])("moves a form that saved other values back to the stored ones, from %s", async (from) => {
        let deliver: ((record: AdminRow<Record<string, unknown>> | undefined) => void) | undefined;
        const client = (): DataTables => ({
            table: (slug) => fakeTableAccessor<Record<string, unknown>>(slug, from === "a subscription"
                ? {
                    listenById: (_id, onUpdate) => {
                        deliver = onUpdate;
                        return () => undefined;
                    }
                }
                : { findById: async () => row("Draft") })
        });
        const again = async (rerender: () => void) => {
            if (deliver) return deliver(row("Draft"));
            mockDataClient = client();
            rerender();
        };
        mockDataClient = client();
        populateFetchCache("posts", [row("Draft")]);
        let save: (() => void) | undefined;
        function Form() {
            const { entity } = useFetch({ path: "posts", entityId: "p1", collection });
            const formex = useCreateFormex<Record<string, unknown>>({ initialValues: entity?.values ?? {} });
            save = () => formex.resetForm({ values: { ...entity?.values, title: "Published" } });
            return <span>{String(formex.values.title)}</span>;
        }
        const { container, rerender } = render(<Form/>);
        await act(async () => deliver?.(row("Draft")));
        await act(async () => save?.());
        expect(container.textContent).toBe("Published");

        await act(async () => again(() => rerender(<Form/>)));
        expect(container.textContent).toBe("Draft");
    });
});
