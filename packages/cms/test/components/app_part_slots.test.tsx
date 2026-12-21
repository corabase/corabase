/**
 * @jest-environment jsdom
 */
/**
 * The app's part slots that were once declared, documented, and resolved
 * nowhere: `shell.app-bar`, `home.collection-card` and `auth.login` (then the
 * overrides `"Shell.AppBar"`, `"HomePage.CollectionCard"` and
 * `"Auth.LoginView"`), so putting a component there did nothing, silently.
 * `slot-render-sites.test.ts` in `@corabase/cms-types` keeps every declared
 * slot rendered somewhere; this renders the three and checks the contribution
 * is what arrives.
 */
import React from "react";
import { describe, expect, jest, test } from "@jest/globals";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import type { AnySlotContribution, CustomizationController, NavigationEntry, SlotComponentProps } from "@corabase/cms-types";

const authState: { user: unknown, initialLoading: boolean } = { user: null, initialLoading: false };
const registry = {};

jest.mock("@corabase/app", () => {
    const actual = jest.requireActual("@corabase/app") as Record<string, unknown>;
    const overrides: Record<string, unknown> = {
        useAdminModeController: () => ({ mode: "cms" }),
        useCorabaseRegistry: () => registry,
        useAuthController: () => authState,
        LoginView: () => <div>built-in login</div>
    };
    return new Proxy({}, {
        get: (_t, key: string | symbol) =>
            (typeof key === "string" && key in overrides) ? overrides[key] : actual[key as string]
    });
});

jest.mock("../../src/components/app/Scaffold", () => ({
    Scaffold: ({ children }: { children: React.ReactNode }) => <div>{children}</div>
}));
jest.mock("../../src/components/app/Drawer", () => ({ Drawer: () => <nav>drawer</nav> }));
jest.mock("../../src/components/SideDialogs", () => ({ SideDialogs: () => null }));
jest.mock("../../src/components/AdminModeSyncer", () => ({ AdminModeSyncer: () => null }));
jest.mock("../../src/components/DefaultAppBar", () => ({
    DefaultAppBar: ({ title }: { title?: string }) => <header>default app bar: {title}</header>
}));
jest.mock("../../src/components/HomePage/NavigationCardBinding", () => ({
    NavigationCardBinding: ({ name }: { name: string }) => <div>default card: {name}</div>
}));

import { CustomizationControllerContext } from "@corabase/app";
import { CorabaseLayout } from "../../src/components/CorabaseLayout";
import { CorabaseAuthGate } from "../../src/components/CorabaseAuthGate";
import { SortableNavigationCard } from "../../src/components/HomePage/HomePageDnD";

function withSlots(slots: AnySlotContribution[], node: React.ReactNode) {
    const customization: CustomizationController = { plugins: [], resolvedSlots: slots, propertyConfigs: {} };
    return render(
        <MemoryRouter>
            <CustomizationControllerContext.Provider value={customization}>{node}</CustomizationControllerContext.Provider>
        </MemoryRouter>
    );
}

describe("shell.app-bar", () => {

    test("with nothing in the slot there is no top bar", () => {
        withSlots([], <CorabaseLayout title={"Admin"}/>);
        expect(screen.queryByRole("banner")).toBeNull();
    });

    test("a replacement renders as the top bar, with the layout's title", () => {
        const MyAppBar = ({ title }: SlotComponentProps<"shell.app-bar">) => <header>my app bar: {title}</header>;
        withSlots([{ slot: "shell.app-bar", Component: MyAppBar }], <CorabaseLayout title={"Admin"}/>);
        expect(screen.getByRole("banner").textContent).toBe("my app bar: Admin");
    });

    test("a wrapper is handed the default bar", () => {
        const Wrapper = ({ OriginalComponent, ...props }: SlotComponentProps<"shell.app-bar">) =>
            <div data-testid={"wrapper"}><OriginalComponent {...props}/></div>;
        withSlots([{ slot: "shell.app-bar", Component: Wrapper }], <CorabaseLayout title={"Admin"}/>);
        expect(screen.getByTestId("wrapper").textContent).toBe("default app bar: Admin");
    });
});

describe("auth.login", () => {

    test("a replacement is the login screen", () => {
        const MyLogin = () => <div>my login</div>;
        withSlots([{ slot: "auth.login", Component: MyLogin }],
            <CorabaseAuthGate><div>app</div></CorabaseAuthGate>);
        expect(screen.getByText("my login")).toBeTruthy();
        expect(screen.queryByText("built-in login")).toBeNull();
    });

    test("a wrapper is handed the built-in screen", () => {
        const Wrapper = ({ OriginalComponent, ...props }: SlotComponentProps<"auth.login">) =>
            <div data-testid={"brand"}><OriginalComponent {...props}/></div>;
        withSlots([{ slot: "auth.login", Component: Wrapper }],
            <CorabaseAuthGate><div>app</div></CorabaseAuthGate>);
        expect(screen.getByTestId("brand").textContent).toBe("built-in login");
    });
});

describe("home.collection-card", () => {

    const entry: NavigationEntry = { id: "posts", slug: "posts", url: "/c/posts", name: "Posts", type: "collection", group: "Content" };

    test("with nothing in the slot the built-in card renders", () => {
        withSlots([], <SortableNavigationCard entry={entry}/>);
        expect(screen.getByText("default card: Posts")).toBeTruthy();
    });

    test("a replacement renders for each home page entry, handed the entry", () => {
        const MyCard = ({ name }: SlotComponentProps<"home.collection-card">) => <div>my card: {name}</div>;
        withSlots([{ slot: "home.collection-card", Component: MyCard }],
            <SortableNavigationCard entry={entry}/>);
        expect(screen.getByText("my card: Posts")).toBeTruthy();
    });
});
