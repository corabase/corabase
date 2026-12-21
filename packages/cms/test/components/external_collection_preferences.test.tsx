/**
 * @jest-environment jsdom
 *
 * The server keeps a user's preferences for the tables it serves, and refuses
 * them for a collection whose rows live elsewhere. Those stay in the browser.
 */
import React from "react";
import { beforeEach, expect, it } from "@jest/globals";
import { act, render, waitFor } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import type { AdminCollection, UserConfigurationPersistence } from "@corabase/cms-types";
import type { DataDriver } from "@corabase/types";
import { Corabase, useUserConfigurationPersistence } from "@corabase/app";

import { CorabaseCMS } from "../../src/components/CorabaseCMS";
import { CorabaseNavigation } from "../../src/components/CorabaseNavigation";
import { fakeAuthController, fakeStorageSource, fakeUser } from "../helpers/fakes";
import { fakeFetch, jsonResponse } from "../helpers/http";

const driver: DataDriver = {
    key: "memory",
    fetchCollection: async () => [],
    fetchOne: async () => undefined,
    save: async ({ values }) => values,
    delete: async () => undefined,
    checkUniqueField: async () => true
};
const orders: AdminCollection = { slug: "fs_orders", name: "Orders", properties: { title: { type: "string", name: "Title" } } };
const authController = fakeAuthController({ user: fakeUser("u1", { roles: ["admin"] }) });

let persistence: UserConfigurationPersistence | undefined;
function Probe() {
    persistence = useUserConfigurationPersistence();
    return null;
}

beforeEach(() => localStorage.clear());

it("a view of an external collection is remembered in the browser", async () => {
    let answered = false;
    global.fetch = fakeFetch(async (input) => {
        if (!String(input).endsWith("/admin/ui-config")) return jsonResponse({}, { status: 404 });
        answered = true;
        return jsonResponse({
            workspace: { tables: {} }, user: { tables: {} },
            workspaceTarget: "database", userTarget: "database", canWriteWorkspace: true
        });
    });
    const router = createMemoryRouter([{
        path: "*",
        element: (
            <Corabase authController={authController} storageSource={fakeStorageSource()}
                dataSources={[{ key: "(default)", engine: "postgres", driver }]}>
                <CorabaseCMS tables={[]} externalCollections={[orders]}/>
                <CorabaseNavigation><Probe/></CorabaseNavigation>
            </Corabase>
        )
    }]);
    render(<RouterProvider router={router}/>);
    await waitFor(() => expect(answered).toBe(true));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });

    act(() => persistence?.saveTablePreferences("fs_orders", { defaultViewMode: "cards" }));
    expect(persistence?.getTablePreferences("fs_orders")).toEqual({ defaultViewMode: "cards" });
    expect(localStorage.getItem("table_preferences::fs_orders")).toContain("cards");
});
