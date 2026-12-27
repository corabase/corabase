/**
 * @jest-environment jsdom
 */
import React from "react";
import { beforeAll, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { AdminCollection, AdminRow } from "@corabase/cms-types";
import type * as App from "@corabase/app";
import { fakeFetch, jsonResponse } from "../../helpers/http";

/**
 * A page of history that fails says so and is asked for again on Retry. The
 * tab read "No history available", asked again for as long as the server
 * failed, and went on from the page after the failed one.
 */

jest.mock("@corabase/app", () => {
    const apiConfig = { apiUrl: "http://api.test", getAuthToken: async () => "token" };
    return {
        ...jest.requireActual<typeof App>("@corabase/app"),
        useApiBase: () => "http://api.test/api",
        useApiConfig: () => apiConfig,
        useAuthController: () => ({ user: null }),
        useCustomizationController: () => ({}),
        usePermissions: () => ({ canEdit: () => false }),
        useSnackbarController: () => ({ open: () => undefined }),
        useTranslation: () => ({ t: (key: string) => key }),
        ConfirmationDialog: () => null
    };
});
jest.mock("../../../src/components/history/EntityHistoryEntry", () => ({
    EntityHistoryEntry: ({ entry }: { entry: { id: string } }) => <div data-testid="revision">{entry.id}</div>
}));

import { EntityHistoryView } from "../../../src/components/history/EntityHistoryView";
import { LastEditedByIndicator } from "../../../src/components/history/LastEditedByIndicator";
import { fakeFormContext } from "../../helpers/fakes";

// The end of the list is always in view.
beforeAll(() => {
    class AlwaysInView {
        constructor(private readonly callback: (entries: { isIntersecting: boolean }[]) => void) {}
        observe() { this.callback([{ isIntersecting: true }]); }
        unobserve() { /* nothing scrolls in jsdom */ }
        disconnect() { /* nothing scrolls in jsdom */ }
    }
    Object.defineProperty(globalThis, "IntersectionObserver", { value: AlwaysInView, configurable: true });
});

const TOTAL = 25;
let failingOffsets: number[] = [];
let requested: URL[] = [];
beforeEach(() => {
    failingOffsets = [];
    requested = [];
    global.fetch = fakeFetch(url => {
        requested.push(new URL(url));
        const offset = Number(new URL(url).searchParams.get("offset"));
        if (failingOffsets.includes(offset)) return jsonResponse({ error: { message: "upstream down" } }, { status: 503 });
        const data = Array.from({ length: Math.min(10, TOTAL - offset) }, (_, i) => ({ id: `r${offset + i}` }));
        return jsonResponse({ data, meta: { total: TOTAL, limit: 10, offset, hasMore: offset + data.length < TOTAL } });
    });
});

const posts: AdminCollection = { slug: "posts", name: "Posts", properties: { title: { type: "string", name: "Title" } } };
const entity = (id: string): AdminRow<Record<string, unknown>> => ({ id, path: "posts", values: { title: "Now" } });
const open = (id = "p1") => render(
    <EntityHistoryView collection={posts} entity={entity(id)} formContext={fakeFormContext<Record<string, unknown>>({ title: "Now" })}/>);
const revisions = () => screen.queryAllByTestId("revision").map(node => node.textContent);
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
const all = Array.from({ length: TOTAL }, (_, i) => `r${i}`);

describe("the History tab, when a page fails to load", () => {

    it("shows the error instead of an empty history, and loads it on Retry", async () => {
        failingOffsets = [0];
        open();
        expect(await screen.findByText("upstream down")).toBeTruthy();
        expect(screen.queryByText("history_empty")).toBeNull();

        failingOffsets = [];
        fireEvent.click(screen.getByRole("button", { name: "retry" }));
        await waitFor(() => expect(revisions()).toEqual(all));
        expect(screen.queryByText("upstream down")).toBeNull();
    });

    it("asks for the page that failed once, and for that one again on Retry", async () => {
        failingOffsets = [10];
        open();
        await screen.findByText("upstream down");
        await settle();
        expect(requested.map(url => url.searchParams.get("offset"))).toEqual(["0", "10"]);

        failingOffsets = [];
        fireEvent.click(screen.getByRole("button", { name: "retry" }));
        await waitFor(() => expect(revisions()).toEqual(all));
    });
});

describe("a record id with URL characters in it", () => {

    it("is one segment of the history's address", async () => {
        open("a#b?c/d");
        await waitFor(() => expect(requested.length).toBeGreaterThan(0));
        expect(requested[0].pathname).toBe("/api/data/posts/a%23b%3Fc%2Fd/history");
    });

    it("is one segment of the last edit's address", async () => {
        render(<LastEditedByIndicator path="posts" entityId="a#b?c/d" collection={posts}/>);
        await waitFor(() => expect(requested.length).toBeGreaterThan(0));
        expect(requested[0].pathname).toBe("/api/data/posts/a%23b%3Fc%2Fd/history");
        await settle();
    });
});
