/**
 * @jest-environment jsdom
 */
import React from "react";
import type { AdminCollection } from "@corabase/cms-types";
import { describe, expect, it, jest, beforeEach } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";

/**
 * Someone deletes a record while you have it open with edits of your own.
 *
 * The record's listener delivered `null`, the view took that for "this record
 * was never here" and swapped the whole form for "Entity not found" — with a
 * body blaming row-level security, the wrong cause. The edits were gone from
 * the screen, kept only in a local backup under a key no screen opens again.
 *
 * The form now stays, with what was typed in it, under a banner that says the
 * record was deleted elsewhere and offers to save the values as a new record.
 */

if (typeof globalThis.ResizeObserver === "undefined") {
    class NoopResizeObserver {
        observe() { /* nothing to observe in jsdom */ }
        unobserve() { /* nothing to observe in jsdom */ }
        disconnect() { /* nothing to observe in jsdom */ }
    }
    Object.defineProperty(globalThis, "ResizeObserver", { value: NoopResizeObserver, configurable: true });
}

/** What `useFetch` answers. Set per test. */
let fetched: { entity: unknown; dataLoading: boolean; dataLoadingError?: Error } = { entity: undefined, dataLoading: false };

/** The form, stubbed: what the view hands it is what is under test. */
function FormStub({ row, children }: { row?: { title?: unknown }, children?: React.ReactNode }) {
    return <div>
        <input aria-label={"title"} defaultValue={row ? String(row.title) : undefined}/>
        {children}
    </div>;
}

jest.mock("@corabase/app", () => {
    const data = { table: () => ({}) };
    const corabaseContext = {};
    const customization = { plugins: [], propertyConfigs: {}, rowActions: [], rowViews: [], resolvedSlots: [] };
    const noSlots: unknown[] = [];
    const snackbar = { open: () => undefined, close: () => undefined };
    const analytics = {};
    const overrides: Record<string, unknown> = {
        useData: () => data,
        useCorabaseContext: () => corabaseContext,
        useCustomizationController: () => customization,
        useSlot: () => noSlots,
        useSnackbarController: () => snackbar,
        useAnalyticsController: () => analytics,
        useFetch: () => ({ dataLoadingError: undefined, ...fetched }),
        usePermissions: () => ({ canEdit: () => true, canCreate: () => true, canDelete: () => true }),
        useAuthController: () => ({ user: { uid: "u1" } }),
        useSlotComponent: (name: string, Component: unknown) => name === "row.form" ? FormStub : Component
    };
    return new Proxy({}, {
        get: (_t, key: string | symbol) =>
            (typeof key === "string" && key in overrides)
                ? overrides[key]
                : (jest.requireActual("@corabase/app") as Record<string | symbol, unknown>)[key]
    });
});
jest.mock("../../src/hooks/useAdminContext", () => ({ useAdminContext: () => ({ sidePanelController: { open: () => undefined } }) }));
jest.mock("../../src/components/SideDialogs", () => ({
    useSideDialogContext: () => ({ close: () => undefined, setBlocked: () => undefined })
}));

import { AuthControllerContext, CorabaseI18nProvider } from "@corabase/app";
import { EditViewBinding } from "../../src/components/EditViewBinding";
import { DetailViewBinding } from "../../src/components/DetailViewBinding";
import { UrlContext } from "../../src/hooks/navigation/contexts/UrlContext";
import { fakeAuthController, fakeUser } from "../helpers/fakes";

const authors: AdminCollection = { name: "Authors", slug: "authors", properties: { id: { type: "string", name: "ID", isId: true } } };
const collection: AdminCollection = {
    name: "Posts",
    singularName: "Post",
    slug: "posts",
    properties: {
        title: { type: "string", name: "Title" },
        author: { type: "relation", name: "Author", relation: { kind: "belongsTo", target: () => authors, localKey: "author_id" } }
    }
};

const urlController = {
    basePath: "/",
    baseCollectionPath: "/c",
    urlPathToDataPath: () => "",
    homeUrl: "/",
    isUrlCollectionPath: () => true,
    buildUrlCollectionPath: (p: string) => `/c/${p}`,
    buildAppUrlPath: () => "",
    resolveDatabasePathsFrom: () => "",
    navigate: (...args: unknown[]) => navigated.push(args)
};

const navigated: unknown[][] = [];

function recordView(View: typeof EditViewBinding | typeof DetailViewBinding = EditViewBinding) {
    return <CorabaseI18nProvider locale={"en"}>
        <AuthControllerContext.Provider value={fakeAuthController({ user: fakeUser("u1") })}>
            <MemoryRouter>
                <UrlContext.Provider value={urlController}>
                    <View
                        path="posts"
                        collection={collection}
                        rowId={"42"}
                        layout={"full_screen"}
                        parentCollectionSlugs={[]}
                        parentRowIds={[]}
                    />
                </UrlContext.Provider>
            </MemoryRouter>
        </AuthControllerContext.Provider>
    </CorabaseI18nProvider>;
}

beforeEach(() => {
    jest.spyOn(console, "warn").mockImplementation(() => undefined);
});

describe("a record deleted elsewhere while it is open", () => {

    it("keeps the form and says what happened", async () => {
        fetched = { entity: { id: "42", path: "posts", values: { title: "Draft title" } }, dataLoading: false };
        const view = render(recordView());
        expect((screen.getByLabelText("title") as HTMLInputElement).value).toBe("Draft title");

        fetched = { entity: undefined, dataLoading: false };
        await act(async () => view.rerender(recordView()));

        expect(screen.queryByText("Entity not found")).toBeNull();
        expect((screen.getByLabelText("title") as HTMLInputElement).value).toBe("Draft title");
        expect(screen.getByText(/deleted elsewhere/)).toBeTruthy();
        expect(screen.getByRole("button", { name: "Save as new" })).toBeTruthy();
    });

    it("saves what the form holds as a new record", async () => {
        fetched = { entity: { id: "42", path: "posts", values: { title: "Draft title" } }, dataLoading: false };
        const view = render(recordView());
        fetched = { entity: undefined, dataLoading: false };
        await act(async () => view.rerender(recordView()));
        navigated.length = 0;

        fireEvent.click(screen.getByRole("button", { name: "Save as new" }));

        expect(navigated).toEqual([["/c/posts#new", { replace: true, state: { defaultValues: { title: "Draft title" } } }]]);
    });

    // The row holds the link and its foreign key column. Sent both, with
    // another author picked, the create was refused.
    it("names a related record once in the new record", async () => {
        const author = { id: "a-2", path: "authors", __type: "relation" };
        fetched = { entity: { id: "42", path: "posts", values: { title: "Draft title", author, author_id: "a-1" } }, dataLoading: false };
        const view = render(recordView());
        fetched = { entity: undefined, dataLoading: false };
        await act(async () => view.rerender(recordView()));
        navigated.length = 0;

        fireEvent.click(screen.getByRole("button", { name: "Save as new" }));

        expect(navigated).toEqual([["/c/posts#new", { replace: true, state: { defaultValues: { title: "Draft title", author } } }]]);
    });

    it.each([["edit", EditViewBinding], ["detail", DetailViewBinding]])("the %s view says a record that was never there is not found, and leads back to the table", (_name, View) => {
        fetched = { entity: undefined, dataLoading: false };
        render(recordView(View));
        expect(screen.getByText("Entity not found")).toBeTruthy();
        expect(screen.getByText(/does not exist/)).toBeTruthy();
        expect(screen.getByRole("link", { name: "Back to Posts" }).getAttribute("href")).toBe("/c/posts");
    });
});

/**
 * A live read of the open record fails: a grant or a policy changed, the
 * server answered an error. The error page used to replace the form, and the
 * next good read opened a fresh one on the stored values — what had been typed
 * was gone from the screen.
 */
describe("a live read that fails while the record is open", () => {

    it("keeps the form and what was typed in it, under the error, and through the recovery", async () => {
        const stored = { id: "42", path: "posts", values: { title: "Draft title" } };
        fetched = { entity: stored, dataLoading: false };
        const view = render(recordView());
        fireEvent.change(screen.getByLabelText("title"), { target: { value: "Typed" } });

        fetched = { entity: undefined, dataLoading: false, dataLoadingError: new Error("Permission denied") };
        await act(async () => view.rerender(recordView()));

        expect((screen.getByLabelText("title") as HTMLInputElement).value).toBe("Typed");
        expect(screen.getByText(/Permission denied/)).toBeTruthy();
        expect(screen.queryByText(/deleted elsewhere/)).toBeNull();

        fetched = { entity: stored, dataLoading: false };
        await act(async () => view.rerender(recordView()));

        expect((screen.getByLabelText("title") as HTMLInputElement).value).toBe("Typed");
        expect(screen.queryByText(/Permission denied/)).toBeNull();
    });

    it("still shows only the error for a record that never loaded", () => {
        fetched = { entity: undefined, dataLoading: false, dataLoadingError: new Error("Permission denied") };
        render(recordView());
        expect(screen.queryByLabelText("title")).toBeNull();
        expect(screen.getByText(/Permission denied/)).toBeTruthy();
    });
});
