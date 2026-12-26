/**
 * EXPERIMENTAL. The admin panel's MCP endpoint: `POST /api/admin/apps/mcp`,
 * for the person signed in to the admin panel.
 *
 * The admin panel opens a saved app (`apps/saved-apps.ts`) the way Claude
 * opens one: the MCP App view in a sandboxed frame, its tool calls relayed
 * here. So an app runs in the admin panel exactly as in the conversation —
 * the same compiled code, the same view, the same data tools as the same
 * person under their RLS — and the frame holds no session: it has no network
 * of its own, and the page relays its calls.
 *
 * What it accepts: the backend's own session, through the auth adapter as
 * every data request is authenticated, with the roles the database holds now.
 * Not an anonymous session. A caller gets the `data:*` scopes, which reach no
 * further than the REST data API does for the same person: every call still
 * runs under their RLS. A session its auth adapter narrowed (`scopes` on the
 * user it answers) keeps the `data:*` scopes it holds, as on `/api/data`.
 *
 * A saved app's own session is narrower. The page relays the app's calls with
 * the {@link SAVED_APP_HEADER} naming it, and the session then reaches only
 * the tables the app declared (its `collections`), each with `data:read`,
 * `data:write` and `data:delete` and nothing unqualified: the app is loaded
 * as the viewer, so one they may not open opens no session at all. Without
 * this, code saved by a token narrowed to one table ran, as whoever opened
 * it, on every table they reach — and could save or delete apps of theirs.
 *
 * Independent of `CORABASE_MCP_ENABLED`: no credential leaves the backend.
 *
 * @module
 */
import type { Hono } from "hono";
import { scopeGrants } from "@corabase/types";
import type { HonoEnv } from "../api/types.js";
import { createMcpRoutes, type McpRoutesConfig } from "./mcp-routes.js";
import { withCallerClaims } from "./mcp-caller-claims.js";
import type { McpCaller } from "./mcp-tools.js";
import { savedAppStore, SavedAppError } from "../apps/saved-apps.js";
import { adapterRefusal } from "../auth/adapter-middleware.js";
import { warnLegacyHeader } from "../auth/identity-headers.js";

/** Where it is mounted, under `basePath`. */
export const ADMIN_APPS_MCP_PATH = "/admin/apps/mcp";

/** What the admin panel's session may do through it: what the REST data API lets the same person do. */
const ADMIN_PANEL_SCOPES = ["data:read", "data:write", "data:delete"];

/** The header naming the saved app a request is relayed for: its session reaches that app's tables alone. */
export const SAVED_APP_HEADER = "x-corabase-saved-app";

/**
 * {@link SAVED_APP_HEADER} before the rename to Corabase. Read the same way:
 * an admin panel from before the rename names its app with it, and ignoring
 * it would open that app's session on every table the viewer reaches.
 */
export const LEGACY_SAVED_APP_HEADER = "x-rebase-saved-app";

/** What a saved app's session may do: the panel's scopes, on each table the app declared and no other. */
export function savedAppScopes(tables: readonly string[]): string[] {
    return [...new Set(tables)].flatMap(table => ADMIN_PANEL_SCOPES.map(scope => `${scope}:${table}`));
}

/** `ADMIN_PANEL_SCOPES` as a session holds them: all of them, unless its auth adapter narrowed it to `held`. */
function panelScopes(held: readonly string[] | undefined): string[] {
    if (!held) return ADMIN_PANEL_SCOPES;
    return held.filter(entry => ADMIN_PANEL_SCOPES.some(scope => entry === scope || entry.startsWith(`${scope}:`)));
}

/** A saved app's scopes ({@link savedAppScopes}), those its viewer's session holds. */
function viewerAppScopes(tables: readonly string[], held: readonly string[]): string[] {
    return savedAppScopes(tables).filter(scope => {
        const base = ADMIN_PANEL_SCOPES.find(candidate => scope.startsWith(`${candidate}:`));
        return base !== undefined && scopeGrants(held, base, scope.slice(base.length + 1));
    });
}

export type AdminAppsMcpConfig = Omit<McpRoutesConfig, "authenticate" | "resolveApiKey" | "identity" | "jwt" | "vocabulary">;

export function createAdminAppsMcpRoutes(config: AdminAppsMcpConfig): Hono<HonoEnv> {
    return createMcpRoutes({
        ...config,
        async authenticate(request): Promise<McpCaller | { refusal: string }> {
            const adapter = config.getAuthAdapter?.();
            if (!adapter) return { refusal: "This backend has no sign-in." };
            const user = await adapter.verifyRequest(request.raw).catch((error: unknown) => {
                // The adapter could not check the session: signing in again would not help.
                const refused = adapterRefusal(error);
                if (refused.statusCode >= 500) throw refused;
                return null;
            });
            if (!user) return { refusal: "Sign in to the admin panel to open saved apps." };
            if (user.isAnonymous) return { refusal: "An anonymous session cannot open saved apps." };
            const roles = [...(user.roles ?? [])];
            const scopes = panelScopes(user.scopes);
            let appId = request.header(SAVED_APP_HEADER);
            if (appId === undefined) {
                appId = request.header(LEGACY_SAVED_APP_HEADER);
                if (appId !== undefined) warnLegacyHeader(LEGACY_SAVED_APP_HEADER, SAVED_APP_HEADER);
            }
            if (appId === undefined) {
                return withCallerClaims({ uid: user.uid, roles, scopes, clientId: "admin-panel" }, async () => user.claims);
            }
            // A saved app's calls: the app as this viewer may open it, and its tables alone.
            const driver = config.getDriver();
            const store = driver ? savedAppStore(driver) : undefined;
            if (!store) return { refusal: "Saved apps need a SQL database, and this project's has none." };
            const app = await store.get(appId, { uid: user.uid, roles }).catch((error: unknown) => {
                if (error instanceof SavedAppError) return undefined;
                throw error;
            });
            if (!app) return { refusal: `No saved app with id "${appId}" that you may open.` };
            return withCallerClaims(
                { uid: user.uid, roles, scopes: viewerAppScopes(app.collections, scopes), clientId: `saved-app:${app.id}` },
                async () => user.claims
            );
        }
    });
}
