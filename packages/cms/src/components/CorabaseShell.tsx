import React, { useMemo } from "react";
import { MemoryRouter } from "react-router";
import {
    useCorabaseEmbedHost,
    useCorabaseRegistry
} from "@corabase/app";
import { ErrorBoundary } from "@corabase/ui";

import { CorabaseAuthGate } from "./CorabaseAuthGate";
import { CorabaseNavigation } from "./CorabaseNavigation";
import { SideDialogs } from "./SideDialogs";
import { CorabaseLayout } from "./CorabaseLayout";
import { CorabaseRouteDefs } from "./CorabaseRouteDefs";
import { useBrandColors } from "../hooks/useBrandColors";

export interface CorabaseShellProps {
    title?: string;
    /** Expand the drawer while the pointer is over it. On by default; pass `false` to opt out. Not a load-time default — that is `defaultDrawerOpen`. */
    autoOpenDrawer?: boolean;
    /** Start with the drawer expanded instead of collapsed to icons. Ignored on small layouts. */
    defaultDrawerOpen?: boolean;
    /** Path to the logo shown in the drawer, the top bar and the sign-in screen. Falls back to the Corabase mark. */
    logo?: string;
    /**
     * The logo for the dark theme, for a logo drawn in dark ink that would
     * disappear on the dark admin. Falls back to `logo`.
     */
    logoDark?: string;
    /**
     * Primary brand color (any valid CSS color, e.g. `"#0D9488"`), applied to
     * `--color-primary` on `:root` across the sign-in screen, controls, and portals.
     */
    primaryColor?: string;
    /**
     * Secondary accent color (any valid CSS color), applied to
     * `--color-secondary` on `:root`.
     */
    secondaryColor?: string;
    children?: React.ReactNode;
}

/**
 * Convenience component that composes all four admin layers:
 *
 * ```
 * <CorabaseAuthGate>
 *   <CorabaseNavigation>
 *     <CorabaseRouteDefs layout={<CorabaseLayout>}>
 *       {children}
 *     </CorabaseRouteDefs>
 *   </CorabaseNavigation>
 * </CorabaseAuthGate>
 * ```
 *
 * Each layer is independently usable — see their individual docs.
 * CorabaseShell is sugar that composes them all with sensible defaults.
 */
export function CorabaseShell(props: CorabaseShellProps) {
    const {
        title = "Corabase",
        autoOpenDrawer = true,
        defaultDrawerOpen = false,
        logo,
        logoDark,
        primaryColor,
        secondaryColor,
        children
    } = props;

    useBrandColors({ primaryColor, secondaryColor });

    const registry = useCorabaseRegistry();
    const embed = useCorabaseEmbedHost();

    // Compute devViews for the layout's AdminModeSyncer
    const devViews = useMemo(() => {
        return registry.studioConfig?.devViews ?? [];
    }, [registry.studioConfig?.devViews]);

    // In an embedding (an MCP App view, `embed_host.ts`) the person is signed
    // in by the host and there is no address bar: the providers stay, and the
    // host's screen takes the place of the gate, the routes and the layout.
    if (embed) {
        return (
            <MemoryRouter>
                <CorabaseNavigation>
                    <ErrorBoundary>{embed.renderCms()}</ErrorBoundary>
                    {/* Where records open over the screen; the layout draws it otherwise. */}
                    <SideDialogs/>
                </CorabaseNavigation>
            </MemoryRouter>
        );
    }

    return (
        <CorabaseAuthGate logo={logo} logoDark={logoDark}>
            <CorabaseNavigation>
                <ErrorBoundary fullPage>
                    <CorabaseRouteDefs
                        layout={
                            <CorabaseLayout
                                title={title}
                                autoOpenDrawer={autoOpenDrawer}
                                defaultDrawerOpen={defaultDrawerOpen}
                                logo={logo}
                                logoDark={logoDark}
                                devViews={devViews}
                            />
                        }
                    >
                        {children}
                    </CorabaseRouteDefs>
                </ErrorBoundary>
            </CorabaseNavigation>
        </CorabaseAuthGate>
    );
}
