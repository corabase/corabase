/**
 * @jest-environment jsdom
 */
import React, { Suspense } from "react";
import { act, render } from "@testing-library/react";
import { createBrowserRouter, useLocation, useSearchParams } from "react-router";
import { RouterProvider } from "react-router/dom";
import type { AdminCollection, EntityTableController } from "@corabase/cms-types";
import type { FilterValues } from "@corabase/types";

/**
 * react-router writes a navigation's history entry at once, but hands the new
 * `location` to React inside `startTransition`. On a busy page that render can
 * commit seconds later; a filter-preset e2e run under CPU load showed the view
 * mode's `?__view=list` reaching the table 2.5 s after the click, after the
 * user had clicked a preset on and off again.
 *
 * Meanwhile the table keeps the address bar current with `replaceState`, which
 * react-router never sees. So the location that finally commits is older than
 * the address bar, and the table read it as "the URL changed": a preset clicked
 * on in that window switched itself off when the late location landed, and the
 * next click on it switched it back on. That turned the 0.42.0 release's admin
 * e2e lane red.
 *
 * Here the late commit is made deterministic: the list suspends while the view
 * mode's navigation is in flight, so react-router's transition cannot commit
 * until the test lets it.
 */

// jsdom has no fetch primitives; the data router builds a Request per navigation.
if (typeof globalThis.Request === "undefined") {
    class TestRequest {
        url: string;
        method: string;
        signal: unknown;
        constructor(url: string, init: { method?: string, signal?: unknown } = {}) {
            this.url = String(url);
            this.method = init.method ?? "GET";
            this.signal = init.signal;
        }
    }
    Object.defineProperty(globalThis, "Request", {
        value: TestRequest,
        configurable: true
    });
}

const mockData = { table: () => ({ find: () => new Promise(() => undefined) }) };
const mockContext = {};
jest.mock("../../src/hooks", () => ({
    useCorabaseContext: () => mockContext
}));
jest.mock("../../src/hooks/data/useData", () => ({
    useData: () => mockData
}));
jest.mock("../../src/hooks/data/useFetch", () => ({ populateFetchCache: jest.fn() }));

import { useDataTableController } from "../../src/components/common/useDataTableController";

const collection: AdminCollection = {
    slug: "orders",
    name: "Orders",
    table: "orders",
    properties: {}
};

const SHIPPED: FilterValues<string> = { status: ["==", "shipped"] };

let controller: EntityTableController;
let committedSearch = "";
let setSearchParams: ReturnType<typeof useSearchParams>[1];

/**
 * Holds react-router's transition open while it is set: a component the list
 * renders only once the view mode's location arrives, which loads when the
 * test opens the gate.
 */
let gate: { Held: React.ComponentType, open: () => void } | undefined;

function hold() {
    let open!: () => void;
    const loaded = new Promise<{ default: React.ComponentType }>(resolve => {
        open = () => resolve({ default: () => null });
    });
    gate = {
        Held: React.lazy(() => loaded),
        open
    };
    return gate;
}

function List() {
    controller = useDataTableController({
        path: "orders",
        collection,
        updateUrl: true
    });
    const location = useLocation();
    [, setSearchParams] = useSearchParams();
    const held = gate && new URLSearchParams(location.search).get("__view") === "list";
    React.useLayoutEffect(() => {
        committedSearch = location.search;
    }, [location.search]);
    return <div>list{held && gate && <gate.Held/>}</div>;
}

/** What `useCollectionViewState` does when the view mode is switched. */
function switchViewModeToList() {
    setSearchParams(() => {
        const next = new URLSearchParams(window.location.search);
        next.set("__view", "list");
        return next;
    });
}

const settle = (ms: number) => act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms));
});

async function mountList() {
    window.history.replaceState(null, "", "/c/orders");
    const router = createBrowserRouter([{
        path: "/c/orders",
        element: <Suspense fallback={null}><List/></Suspense>
    }]);
    const view = render(<RouterProvider router={router}/>);
    await settle(20);
    return () => {
        view.unmount();
        router.dispose();
    };
}

describe("useDataTableController — a location that commits after the address bar moved on", () => {

    afterEach(() => {
        gate = undefined;
    });

    it("does not switch off a filter set while the view mode's navigation was still committing", async () => {
        const unmount = await mountList();

        const { open } = hold();
        await act(async () => switchViewModeToList());
        await settle(10);
        // The entry is written; the location has not reached the list yet.
        expect(window.location.search).toBe("?__view=list");
        expect(committedSearch).toBe("");

        act(() => controller.setFilterValues!(SHIPPED));
        expect(window.location.search).toContain("status_value=shipped");

        await act(async () => open());
        await settle(20);
        expect(committedSearch).toBe("?__view=list");

        expect(controller.filterValues).toEqual(SHIPPED);
        expect(window.location.search).toContain("status_value=shipped");
        unmount();
    });

    it("does not switch back on a filter cleared while the view mode's navigation was still committing", async () => {
        const unmount = await mountList();
        act(() => controller.setFilterValues!(SHIPPED));

        // The view mode's URL is built from the address bar, filter included.
        const { open } = hold();
        await act(async () => switchViewModeToList());
        await settle(10);
        expect(window.location.search).toContain("status_value=shipped");

        act(() => controller.clearFilter!());
        expect(window.location.search).toBe("?__view=list");

        await act(async () => open());
        await settle(20);
        expect(committedSearch).toContain("status_value=shipped");

        expect(controller.filterValues).toBeUndefined();
        expect(window.location.search).toBe("?__view=list");
        unmount();
    });

    it("still follows a navigation to a filter URL", async () => {
        const unmount = await mountList();

        await act(async () => setSearchParams("status_op=%3D%3D&status_value=delivered"));
        await settle(20);

        expect(controller.filterValues).toEqual({ status: ["==", "delivered"] });
        unmount();
    });

    it("still follows Back to the filters the earlier entry holds", async () => {
        const unmount = await mountList();
        act(() => controller.setFilterValues!(SHIPPED));
        // A new entry for the view mode, carrying the filter; then another filter on it.
        await act(async () => switchViewModeToList());
        await settle(20);
        act(() => controller.setFilterValues!({ status: ["==", "delivered"] }));
        expect(window.location.search).toContain("status_value=delivered");

        await act(async () => {
            window.history.back();
        });
        await settle(100);

        expect(window.location.search).toContain("status_value=shipped");
        expect(controller.filterValues).toEqual(SHIPPED);
        unmount();
    });
});
