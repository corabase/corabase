import React from "react";
import { Outlet } from "react-router";
import {
    useAdminModeController,
    useSlotComponent,
    useCorabaseRegistry
} from "@corabase/app";

import { Scaffold } from "./app/Scaffold";
import { AppBar } from "./app/AppBar";
import { Drawer } from "./app/Drawer";
import { DefaultAppBar } from "./DefaultAppBar";
import { SideDialogs } from "./SideDialogs";
import { AdminModeSyncer } from "./AdminModeSyncer";
import { CommandPalette } from "./CommandPalette";
import type { AppView } from "@corabase/cms-types";
import { useUrlController } from "../hooks/navigation/contexts/UrlContext";
import { modePath } from "../util/mode_path";
import { useBrandColors } from "../hooks/useBrandColors";

export interface CorabaseLayoutProps {
    /** Title shown in the drawer. */
    title?: string;
    /** Expand the drawer while the pointer is over it. On by default; pass `false` to opt out. Not a load-time default — that is `defaultDrawerOpen`. */
    autoOpenDrawer?: boolean;
    /** Start with the drawer expanded instead of collapsed to icons. Ignored on small layouts. */
    defaultDrawerOpen?: boolean;
    /** Path to the logo shown in the drawer and top bar. Falls back to the Corabase mark. */
    logo?: string;
    /** The logo for the dark theme, when `logo` would not read on a dark background. Falls back to `logo`. */
    logoDark?: string;
    /** Primary brand color applied to `--color-primary` on `:root`. */
    primaryColor?: string;
    /** Secondary accent color applied to `--color-secondary` on `:root`. */
    secondaryColor?: string;
    /** Dev views passed to AdminModeSyncer (resolved from CorabaseNavigation). */
    devViews?: AppView[];
}

/**
 * Layout layer — provides the Scaffold, Drawer, and SideDialogs.
 *
 * Wraps the route outlet with the standard Corabase admin layout.
 * The drawer is the `shell.drawer` slot. There is no top bar by default — the
 * drawer owns navigation and user actions — so a component in the
 * `shell.app-bar` slot is also the ask for one; it is handed the built-in bar
 * as `OriginalComponent`.
 *
 * **Independently usable**: Use this when you want the Corabase layout
 * without its default route definitions.
 *
 * It takes no children: the routed view arrives through react-router's
 * `<Outlet/>`. This example used to pass `<Route>` elements, which is neither
 * what the component renders nor something `CorabaseLayoutProps` accepts — a
 * reader following it wrote a type error whose message was about `children`,
 * not about routes.
 *
 * Hand it to `<CorabaseRouteDefs layout>`, which renders the routes inside it:
 *
 * @example
 * ```tsx
 * <CorabaseRouteDefs layout={<CorabaseLayout title="My Admin"/>}>
 *     <Route path="/custom" element={<CustomView/>}/>
 * </CorabaseRouteDefs>
 * ```
 */
export function CorabaseLayout(props: CorabaseLayoutProps) {
    const {
        title = "Corabase",
        autoOpenDrawer = true,
        defaultDrawerOpen = false,
        logo,
        logoDark,
        primaryColor,
        secondaryColor,
        devViews = []
    } = props;

    useBrandColors({ primaryColor, secondaryColor });

    const adminModeController = useAdminModeController();
    const urlController = useUrlController();
    const ResolvedDrawer = useSlotComponent("shell.drawer", Drawer);
    const ResolvedAppBar = useSlotComponent("shell.app-bar", DefaultAppBar);

    // Both parts go to the Scaffold inside its own `AppBar` and `Drawer`: it
    // places them by a mark on those, and what is in the slot has none, so it
    // was drawn inside the page.
    //
    // There is no top bar by default, so a component in its slot is also the
    // ask for one: a replacement renders on its own, and a wrapper is handed
    // the default bar as `OriginalComponent`.
    const ActiveAppBar = ResolvedAppBar !== DefaultAppBar
        ? <AppBar><ResolvedAppBar title={title} logo={logo} logoDark={logoDark}/></AppBar>
        : null;

    const ActiveDrawer = (
        <Drawer>
            <ResolvedDrawer
                title={title}
                logoDestination={modePath(adminModeController.mode, urlController.basePath)}
            />
        </Drawer>
    );

    return (
        <Scaffold autoOpenDrawer={autoOpenDrawer} defaultDrawerOpen={defaultDrawerOpen} logo={logo} logoDark={logoDark}>
            <AdminModeSyncer devViews={devViews}/>
            {ActiveAppBar}
            {ActiveDrawer}
            <Outlet/>
            <SideDialogs/>
            <CommandPalette/>
        </Scaffold>
    );
}
