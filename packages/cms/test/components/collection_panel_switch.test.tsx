/**
 * @jest-environment jsdom
 */
/**
 * A `CollectionPanel` given another collection shows that one as it opens on
 * its own: with its own filter, and nothing ticked. The rows ticked in the
 * table before were kept, and Delete deleted them.
 */
import React from "react";
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react";
import { BrowserRouter } from "react-router";
import type { DataDriver, FetchCollectionProps } from "@corabase/types";
import type { AdminCollection } from "@corabase/cms-types";
import { Corabase } from "@corabase/app";
import { CollectionPanel, CollectionsProvider } from "@corabase/cms";
import { fakeStorageSource } from "../helpers/fakes";
import { NO_TABLES } from "../helpers/tables";

if (typeof globalThis.IntersectionObserver === "undefined") {
    class NoopIntersectionObserver {
        observe() { /* nothing scrolls in jsdom */ }
        unobserve() { /* nothing scrolls in jsdom */ }
        disconnect() { /* nothing scrolls in jsdom */ }
        takeRecords() { return []; }
    }
    Object.defineProperty(globalThis, "IntersectionObserver", { value: NoopIntersectionObserver, configurable: true });
}

if (typeof globalThis.ResizeObserver === "undefined") {
    class NoopResizeObserver {
        observe() { /* nothing to observe in jsdom */ }
        unobserve() { /* nothing to observe in jsdom */ }
        disconnect() { /* nothing to observe in jsdom */ }
    }
    Object.defineProperty(globalThis, "ResizeObserver", { value: NoopResizeObserver, configurable: true });
}

// jsdom measures nothing: give the table a laptop-sized viewport.
jest.mock("react-use-measure", () => {
    const mod = jest.requireActual("react-use-measure") as { default?: (o?: unknown) => unknown };
    const actual = (typeof mod === "function" ? mod : mod.default) as (o?: unknown) => unknown;
    return (options?: { offsetSize?: boolean }) => {
        const real = actual(options) as [unknown, unknown];
        if (options?.offsetSize) return [real[0], { width: 1440, height: 900, top: 0, left: 0, bottom: 0, right: 0, x: 0, y: 0 }];
        return real;
    };
});

const tasks: AdminCollection = {
    slug: "tasks",
    name: "Tasks",
    singularName: "Task",
    table: "tasks",
    properties: {
        id: { type: "string", name: "Id", isId: true },
        title: { type: "string", name: "Title" }
    }
};
const clients: AdminCollection = {
    slug: "clients",
    name: "Clients",
    singularName: "Client",
    table: "clients",
    defaultFilter: { active: ["==", true] },
    properties: {
        id: { type: "string", name: "Id", isId: true },
        name: { type: "string", name: "Name" },
        active: { type: "boolean", name: "Active" }
    }
};

const read = jest.fn<(props: FetchCollectionProps) => void>();
const driver: DataDriver = {
    key: "memory",
    fetchCollection: async (props) => {
        read(props);
        return props.path === "clients"
            ? [{ id: "c1", name: "Acme", active: true }]
            : [{ id: "t1", title: "Write the plan" }];
    },
    fetchOne: async () => undefined,
    save: async ({ values }) => values,
    delete: async () => undefined,
    count: async () => 1,
    checkUniqueField: async () => true
};

const authController = {
    user: { uid: "u1", email: "u1@corabase.dev", displayName: "u1", photoURL: null, providerId: "password", isAnonymous: false, roles: ["admin"] },
    initialLoading: false,
    authLoading: false,
    loginSkipped: false,
    getAuthToken: async () => "t",
    signOut: async () => undefined,
    extra: null,
    setExtra: () => undefined
};

function Tabs() {
    const [collection, setCollection] = React.useState("tasks");
    return <>
        <button onClick={() => setCollection("clients")}>go to clients</button>
        <CollectionPanel collection={collection} viewMode={"list"}/>
    </>;
}

async function openTasks() {
    render(
        <Corabase authController={authController} storageSource={fakeStorageSource()}
            dataSources={[{ key: "(default)", engine: "postgres", driver }]}>
            <BrowserRouter>
                <CollectionsProvider externalCollections={[tasks, clients]} tables={NO_TABLES}><Tabs/></CollectionsProvider>
            </BrowserRouter>
        </Corabase>
    );
    await screen.findByText("Write the plan");
}
async function goToClients() {
    fireEvent.click(screen.getByText("go to clients"));
    await screen.findByText("Acme");
}
const tickedRows = () => screen.queryAllByRole("checkbox", { name: /select/i, checked: true });
const deleteButtons = () => screen.queryAllByRole("button", { name: /delete/i });

describe("a CollectionPanel given another collection", () => {

    beforeEach(() => {
        read.mockClear();
        window.history.replaceState(null, "", "/my-page");
    });

    it("reads it with its own default filter", async () => {
        await openTasks();
        await goToClients();
        const clientReads = read.mock.calls.map(([props]) => props).filter(props => props.path === "clients");
        expect(clientReads.length).toBeGreaterThan(0);
        for (const props of clientReads) expect(props.filter).toEqual({ active: ["==", true] });
    });

    it("keeps nothing ticked from the one before", async () => {
        await openTasks();
        const boxes = screen.getAllByRole("checkbox");
        fireEvent.click(boxes[boxes.length - 1]);
        expect(tickedRows().length).toBeGreaterThan(0);
        expect(deleteButtons().length).toBeGreaterThan(0);

        await goToClients();
        expect(tickedRows()).toEqual([]);
        expect(deleteButtons()).toEqual([]);
    });
});
