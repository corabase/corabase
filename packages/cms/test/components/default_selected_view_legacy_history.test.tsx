/**
 * @jest-environment jsdom
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { render, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import type { AdminCollection, AdminCollectionOptions, CustomizationController } from "@corabase/cms-types";

/**
 * A record of a table whose `defaultSelectedView` is `"__rebase_history"`.
 *
 * That was the history tab's value until the rename to Corabase; it is
 * `__corabase_history` since. A customization that wrote the literal (not the
 * `HISTORY_TAB_VALUE` constant) kept it, and its records opened on the form:
 * the old value was mapped for an address and for `rowViews`, and went
 * through unmapped here, where it matched nothing.
 *
 * History is a pane of the record's inspector, so "opens on history" is the
 * inspector opening on that pane. The inspector is replaced by a recorder of
 * the pane it was asked for; everything above it is the real view.
 */

// The tab strip measures itself; jsdom has no ResizeObserver.
class ResizeObserverStub {
    observe() { /* no-op */ }
    unobserve() { /* no-op */ }
    disconnect() { /* no-op */ }
}
Object.assign(global, { ResizeObserver: ResizeObserverStub });

const ENTITY = {
    id: "o1",
    path: "orders",
    values: { name: "First order" }
};

const customization: CustomizationController = {
    plugins: [],
    propertyConfigs: {},
    rowActions: [],
    rowViews: [],
    resolvedSlots: []
};

jest.mock("@corabase/app", () => {
    const overrides: Record<string, unknown> = {
        useFetch: ({ entityId }: { entityId?: string }) =>
            ({ entity: entityId ? ENTITY : undefined, dataLoading: false, dataLoadingError: undefined }),
        usePermissions: () => ({
            canEdit: () => true,
            canCreate: () => false,
            canDelete: () => false
        }),
        useAuthController: () => ({ user: { uid: "u1" } }),
        useCustomizationController: () => customization,
        useData: () => ({ table: () => ({ find: async () => ({ data: [] }) }) }),
        useSnackbarController: () => ({ open: () => undefined }),
        useAnalyticsController: () => ({}),
        useCorabaseContext: () => ({})
    };
    return new Proxy({}, {
        get: (_t, key: string | symbol) =>
            (typeof key === "string" && key in overrides)
                ? overrides[key]
                : (jest.requireActual("@corabase/app") as Record<string | symbol, unknown>)[key]
    });
});

jest.mock("../../src/hooks/useAdminContext", () => ({
    useAdminContext: () => ({ sidePanelController: {} })
}));

/** The pane each render of the inspector was asked to show; null is closed. */
const inspectorTabs: (string | null)[] = [];
/** Whether it was given the history pane at all, each time. */
const inspectorHistory: boolean[] = [];

jest.mock("../../src/components/EntityInspector", () => ({
    EntityInspector: ({ tab, includeHistory }: { tab: string | null; includeHistory: boolean }) => {
        inspectorTabs.push(tab);
        inspectorHistory.push(includeHistory);
        return null;
    }
}));

import { AuthControllerContext, CustomizationControllerContext, CorabaseI18nProvider } from "@corabase/app";
import { EditViewBinding } from "../../src/components/EditViewBinding";
import { DetailViewBinding } from "../../src/components/DetailViewBinding";
import { UrlContext } from "../../src/hooks/navigation/contexts/UrlContext";
import { CollectionRegistryContext } from "../../src/hooks/navigation/contexts/CollectionRegistryContext";
import { HISTORY_TAB_VALUE } from "../../src/util/view_constants";
import { fakeAuthController, fakeCollectionRegistry, fakeUser } from "../helpers/fakes";

const urlController = {
    basePath: "/",
    baseCollectionPath: "/c",
    urlPathToDataPath: () => "",
    homeUrl: "/",
    isUrlCollectionPath: () => true,
    buildUrlCollectionPath: (p: string) => `/c/${p}`,
    buildAppUrlPath: () => "",
    resolveDatabasePathsFrom: () => "",
    navigate: () => undefined
};

const collectionRegistry = fakeCollectionRegistry([], { getCollection: () => undefined });

function ordersWith(admin: AdminCollectionOptions): AdminCollection {
    return {
        name: "Orders",
        singularName: "Order",
        slug: "orders",
        history: true,
        properties: {
            name: { type: "string", name: "Name" }
        },
        ...admin
    };
}

function renderIn(view: React.ReactNode) {
    return render(
        <CorabaseI18nProvider locale={"en"}>
            <AuthControllerContext.Provider value={fakeAuthController({ user: fakeUser("u1") })}>
            <CustomizationControllerContext.Provider value={customization}>
                <MemoryRouter>
                    <UrlContext.Provider value={urlController}>
                        <CollectionRegistryContext.Provider value={collectionRegistry}>
                            {view}
                        </CollectionRegistryContext.Provider>
                    </UrlContext.Provider>
                </MemoryRouter>
            </CustomizationControllerContext.Provider>
            </AuthControllerContext.Provider>
        </CorabaseI18nProvider>
    );
}

const renderEdit = (collection: AdminCollection, selectedTab?: string) => renderIn(
    <EditViewBinding
        path="orders"
        collection={collection}
        rowId={"o1"}
        selectedTab={selectedTab}
        parentCollectionSlugs={[]}
        parentRowIds={[]}
    />
);

const renderDetail = (collection: AdminCollection, selectedTab?: string) => renderIn(
    <DetailViewBinding
        path="orders"
        collection={collection}
        rowId={"o1"}
        selectedTab={selectedTab}
        parentCollectionSlugs={[]}
        parentRowIds={[]}
    />
);

const latestInspectorTab = () => inspectorTabs[inspectorTabs.length - 1];

/** The inspector has rendered, and its effects have had their turn. */
async function inspectorSettledOn(tab: string | null) {
    await waitFor(() => expect(inspectorTabs.length).toBeGreaterThan(0));
    await waitFor(() => expect(latestInspectorTab()).toBe(tab));
}

beforeEach(() => {
    inspectorTabs.length = 0;
    inspectorHistory.length = 0;
});

afterEach(() => {
    jest.restoreAllMocks();
});

describe.each([
    ["the edit view", renderEdit],
    ["the read-only detail view", renderDetail]
])("%s of a table with history", (_label, renderRecord) => {

    // The backend keeps history for the default database's tables only.
    it.each([[undefined, true], ["(default)", true], ["analytics", false]])("has a history pane in the database %s: %s", async (dataSource, shown) => {
        renderRecord({ ...ordersWith({}), dataSource });
        await waitFor(() => expect(inspectorHistory.length).toBeGreaterThan(0));
        expect(inspectorHistory.at(-1)).toBe(shown);
    });

    it("opens on history when defaultSelectedView is the pre-rename literal", async () => {
        renderRecord(ordersWith({ defaultSelectedView: "__rebase_history" }));
        await inspectorSettledOn("history");
    });

    it("opens on history when a defaultSelectedView builder returns the pre-rename literal", async () => {
        renderRecord(ordersWith({ defaultSelectedView: ({ status }) => status === "existing" ? "__rebase_history" : undefined }));
        await inspectorSettledOn("history");
    });

    it("opens on history when the panel hands it the pre-rename literal as the tab", async () => {
        // The row's edit action and the side panel's own correction resolve
        // `defaultSelectedView` themselves and pass the result as the tab.
        renderRecord(ordersWith({}), "__rebase_history");
        await inspectorSettledOn("history");
    });

    it("opens on history for the current value, as before", async () => {
        renderRecord(ordersWith({ defaultSelectedView: HISTORY_TAB_VALUE }));
        await inspectorSettledOn("history");
    });

    it("leaves the inspector closed when nothing names it", async () => {
        renderRecord(ordersWith({}));
        await inspectorSettledOn(null);
        // Give a late effect the chance to open it: it must stay closed.
        await new Promise(resolve => setTimeout(resolve, 20));
        expect(latestInspectorTab()).toBeNull();
    });
});
