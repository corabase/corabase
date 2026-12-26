/**
 * @jest-environment jsdom
 */
import React, { useEffect, useState } from "react";
import { expect, it, jest } from "@jest/globals";
import { render, waitFor } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import type { AuthClient, CorabaseClient, DataDriver, SchemaAPI, TableDescriptor } from "@corabase/types";
import { buildSdkData } from "@corabase/common";
import type { AuthController } from "@corabase/cms-types";
import { Corabase, CorabaseAuth } from "@corabase/app";
import { CorabaseCMS, CorabaseShell } from "@corabase/cms";
import { fakeStorageSource } from "../helpers/fakes";
import { fakeFetch, jsonResponse } from "../helpers/http";

/**
 * What builds the collections is a chunk of its own, kept off the first paint.
 * It was asked for once the server had answered with the tables: two round
 * trips, one after the other, before the first table showed.
 */

const mockComposer = { loads: 0 };
jest.mock("../../src/hooks/navigation/compose_collections", () => {
    mockComposer.loads++;
    return jest.requireActual("../../src/hooks/navigation/compose_collections");
});

const driver: DataDriver = {
    key: "(default)",
    fetchCollection: async () => [],
    fetchOne: async () => undefined,
    save: async ({ values }) => values,
    delete: async () => undefined,
    count: async () => 0,
    checkUniqueField: async () => true
};
const auth: AuthClient = {
    getUser: async () => null,
    getSession: () => null,
    signOut: async () => undefined,
    onAuthStateChange: () => () => undefined,
    refreshSession: async () => { throw new Error("no session to refresh in this test"); }
};
const signedIn: AuthController = {
    user: { uid: "u1", email: "ana@acme.test", displayName: "Ana", photoURL: null, providerId: "password", isAnonymous: false, roles: ["admin"] },
    initialLoading: false,
    authLoading: false,
    loginSkipped: false,
    getAuthToken: async () => "t",
    signOut: async () => undefined,
    extra: null,
    setExtra: () => undefined
};

/** A page opened with a session to restore: who it is comes a moment later. */
const restoring: AuthController = { ...signedIn, user: null, initialLoading: true };

function App({ client }: { client: CorabaseClient }) {
    const [authController, setAuthController] = useState(restoring);
    useEffect(() => {
        const timer = setTimeout(() => setAuthController(signedIn), 50);
        return () => clearTimeout(timer);
    }, []);
    return <Corabase client={client} authController={authController} storageSource={fakeStorageSource()}>
        <CorabaseAuth/>
        <CorabaseCMS/>
        <CorabaseShell title="Acme"/>
    </Corabase>;
}

it("loads what builds the collections while the tables are on their way", async () => {
    global.fetch = fakeFetch(async () => jsonResponse({ error: { message: "Not found", code: "NOT_FOUND" } }, { status: 404 }));
    // A server that has not answered yet, for the whole test.
    const schema: SchemaAPI = { tables: jest.fn(() => new Promise<TableDescriptor[]>(() => undefined)) };
    const client: CorabaseClient = { data: buildSdkData(driver), auth, schema };
    const router = createMemoryRouter([{
        path: "*",
        element: <App client={client}/>
    }], { initialEntries: ["/c/posts"] });
    render(<RouterProvider router={router}/>);

    await waitFor(() => expect(schema.tables).toHaveBeenCalled());
    await waitFor(() => expect(mockComposer.loads).toBe(1), { timeout: 3000 });
});
