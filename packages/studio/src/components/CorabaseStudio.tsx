import { Navigate } from "react-router";
import React, { Suspense, useLayoutEffect, useMemo } from "react";
import { loadStudioTexts, useAuthController, useCorabaseEmbedHost, useCorabaseRegistryDispatch, useSlotComponent, useTranslation, type AppView, type CorabaseStudioConfig } from "@corabase/app";
import { scopeGrants } from "@corabase/types";
import { CircularProgressCenter, lazyChunk } from "@corabase/ui";

// Lazy-loaded studio tools — each fetched only when its route is visited.
// This keeps Monaco, @xyflow/react, dagre, pgsql-ast-parser etc. out of the initial bundle.
// The words the tools show are not in the first load either: they come at the
// same time as the first tool, not after it.
const withTexts = <M,>(load: () => Promise<M>) => (): Promise<M> => Promise.all([load(), loadStudioTexts()]).then(([tool]) => tool);
const SchemaDiagramView = lazyChunk(withTexts(() => import("./SchemaVisualizer/SchemaDiagramView").then(m => ({ default: m.SchemaDiagramView }))));
const TableEditorView = lazyChunk(withTexts(() => import("./TableEditor/TableEditorView").then(m => ({ default: m.TableEditorView }))));
const SQLEditor = lazyChunk(withTexts(() => import("./SQLEditor/SQLEditorRoute").then(m => ({ default: m.SQLEditorRoute }))));
const JSEditor = lazyChunk(withTexts(() => import("./JSEditor/JSEditor").then(m => ({ default: m.JSEditor }))));
const RLSEditor = lazyChunk(withTexts(() => import("./RLSEditor/RLSEditor").then(m => ({ default: m.RLSEditor }))));
const StorageView = lazyChunk(withTexts(() => import("./StorageView/StorageView").then(m => ({ default: m.StorageView }))));
const CronJobsView = lazyChunk(withTexts(() => import("./CronJobs/CronJobsView").then(m => ({ default: m.CronJobsView }))));
const BranchesView = lazyChunk(withTexts(() => import("./Branches/BranchesView").then(m => ({ default: m.BranchesView }))));
const BackupsView = lazyChunk(withTexts(() => import("./Backups/BackupsView").then(m => ({ default: m.BackupsView }))));
const ApiExplorer = lazyChunk(withTexts(() => import("./ApiExplorer/ApiExplorer").then(m => ({ default: m.ApiExplorer }))));
const WebhooksView = lazyChunk(withTexts(() => import("./Webhooks/WebhooksView").then(m => ({ default: m.WebhooksView }))));
const LogsExplorer = lazyChunk(withTexts(() => import("./LogsExplorer/LogsExplorer").then(m => ({ default: m.LogsExplorer }))));
const RolesView = lazyChunk(withTexts(() => import("./Roles/RolesView").then(m => ({ default: m.RolesView }))));
const ApiKeysView = lazyChunk(withTexts(() => import("./ApiKeys/ApiKeysView").then(m => ({ default: m.ApiKeysView }))));
const DatabaseView = lazyChunk(withTexts(() => import("./Database/DatabaseView").then(m => ({ default: m.DatabaseView }))));

import { StudioHomePage } from "./StudioHomePage";

/**
 * The Studio landing page: the built-in one, or what the app put in the
 * `studio.home` slot.
 */
function StudioHome() {
    const Home = useSlotComponent("studio.home", StudioHomePage);
    return <Home/>;
}

const HOME_PAGE = <StudioHome/>;


/**
 * The scope the server asks for what a tool opens with. A tool missing here
 * runs on the caller's own data access (JavaScript, API, Storage), or draws
 * what it can without one (the schema diagram).
 */
const TOOL_SCOPES: Readonly<Record<string, string>> = {
    tables: "database:read",
    sql: "database:write",
    rls: "database:write",
    branches: "database:read",
    database: "database:read",
    webhooks: "database:read",
    backups: "backups:read",
    cron: "cron:read",
    logs: "logs:read",
    roles: "users:read",
    "api-keys": "keys:read"
};

/** The scopes an auth controller reports, or `undefined` while unknown and when it reports none. */
function heldScopesOf(authController: object): string[] | undefined {
    const held = "heldScopes" in authController ? authController.heldScopes : undefined;
    return Array.isArray(held) ? held.filter((scope): scope is string => typeof scope === "string") : undefined;
}

/** The role identifiers on the currently signed-in user, or `undefined` while signed out. */
function userRolesOf(authController: object): string[] | undefined {
    if (!("user" in authController)) return undefined;
    const user = authController.user;
    if (typeof user !== "object" || user === null || !("roles" in user)) return undefined;
    const roles = user.roles;
    return Array.isArray(roles) ? roles.filter((role): role is string => typeof role === "string") : undefined;
}

/**
 * Whether the current caller holds a role permitted by `allowedRoles`.
 * When `allowedRoles` is omitted (`undefined`), Studio is permitted for any
 * caller (subject to per-tool scopes). An empty `allowedRoles={[]}` disables
 * Studio for everyone.
 *
 * It decides what the browser shows, never what the server allows: an `admin`
 * whom it hides Studio from can still call the API behind each tool. Keep
 * somebody out with a role that lacks the scopes.
 */
export function isStudioRolePermitted(
    allowedRoles: readonly string[] | undefined,
    userRoles: readonly string[] | undefined
): boolean {
    if (allowedRoles === undefined) return true;
    const permittedSet = new Set(allowedRoles.map(role => role.trim()).filter(Boolean));
    if (permittedSet.size === 0) return false;
    return (userRoles ?? []).some(role => permittedSet.has(role));
}

/**
 * Studio: the developer tools, registered beside the admin.
 *
 * Not in an embedding (an MCP App view, `embed_host.ts` in `@corabase/app`):
 * there the app is shown to the person it runs as, and Studio's tools change
 * the project.
 */
export function CorabaseStudio(props: CorabaseStudioConfig) {
    const embed = useCorabaseEmbedHost();
    return embed ? null : <CorabaseStudioRegistration {...props}/>;
}

let usersToolWarned = false;
/** Said once per page: `tools: ["users"]` is the old name of `"roles"`. */
function warnUsersToolRenamed(): void {
    if (usersToolWarned) return;
    usersToolWarned = true;
    console.warn("[Corabase] The Studio tool \"users\" is now \"roles\": users are a table, edited in the CMS. " +
        "Pass \"roles\" in `tools`; \"users\" still works and will be removed in a future release.");
}

function CorabaseStudioRegistration({ tools, devViews: extraViews, allowedRoles }: CorabaseStudioConfig) {
    const dispatch = useCorabaseRegistryDispatch();
    const { t, i18n } = useTranslation();
    const authController = useAuthController();

    /**
     * The tools whose first request the server refuses this user, as a value
     * (see `toolsKey`). They leave the navigation and keep their route, so a
     * link to one still opens on the server's reason. Empty until the scopes
     * are known, and for an auth controller that does not report them.
     */
    const heldScopes = heldScopesOf(authController);
    const permittedByRole = isStudioRolePermitted(allowedRoles, userRolesOf(authController));
    const refusedToolsKey = heldScopes
        ? Object.keys(TOOL_SCOPES).filter(slug => !scopeGrants(heldScopes, TOOL_SCOPES[slug])).join(",")
        : "";

    /**
     * The tool list reduced to a value, so that re-rendering the host does not
     * republish the registry.
     *
     * `tools` is an array, and callers write it inline — `tools={[...TOOLS]}`
     * in the hosted console. A fresh array every render meant a fresh
     * `devViews` every render, which meant the effect below unregistered and
     * re-registered on every render. Because each registration builds *new*
     * `<Suspense><SQLEditor/></Suspense>` elements, whatever view was on screen
     * was torn down and remounted each time: a half-typed SQL query, a storage
     * folder you had navigated into, an open policy editor — all discarded, and
     * every mount reissued the view's initial requests.
     */
    const toolsKey = tools ? tools.join(",") : "";

    const devViews: AppView[] = useMemo(() => {
        const views: AppView[] = [];
        const activeTools = tools ?? ["tables", "sql", "js", "rls", "storage", "cron", "schema-visualizer", "branches", "backups", "database", "api", "webhooks", "logs", "roles", "api-keys"];
        const suspense = (el: React.ReactNode) => <Suspense fallback={<CircularProgressCenter/>}>{el}</Suspense>;
        const hasTables = activeTools.includes("tables");

        if (hasTables) {
            views.push({ slug: "tables",
name: t("studio_tool_tables"),
group: "Database",
icon: "Table",
description: t("studio_tool_tables_description"),
view: suspense(<TableEditorView/>) });
        }
        if (activeTools.includes("sql")) {
            views.push({ slug: "sql",
name: t("studio_tool_sql"),
group: "Database",
icon: "terminal",
description: t("studio_tool_sql_description"),
view: suspense(<SQLEditor/>) });
        }
        if (activeTools.includes("js")) {
            views.push({ slug: "js",
name: t("studio_tool_js"),
group: "Compute",
icon: "code",
description: t("studio_tool_js_description"),
view: suspense(<JSEditor/>) });
        }
        if (activeTools.includes("rls")) {
            views.push({ slug: "rls",
name: t("studio_tool_rls"),
group: "Database",
icon: "ShieldCheck",
description: t("studio_tool_rls_description"),
view: suspense(<RLSEditor/>) });
        }
        if (activeTools.includes("storage")) {
            views.push({ slug: "storage",
name: t("studio_tool_storage"),
group: "Storage",
icon: "HardDrive",
description: t("studio_tool_storage_description"),
view: suspense(<StorageView/>) });
        }
        if (activeTools.includes("cron")) {
            views.push({ slug: "cron",
name: t("studio_tool_cron"),
group: "Compute",
icon: "Clock",
description: t("studio_tool_cron_description"),
view: suspense(<CronJobsView/>) });
        }
        // With the Tables view, the schema diagram is one of its modes, so this
        // stays out of the navigation (its route still answers old links).
        // Without it — a host that does not serve the table editor — it is a
        // tool of its own.
        if (activeTools.includes("schema-visualizer")) {
            views.push({ slug: "schema-visualizer",
name: t("studio_tool_schema_visualizer"),
group: "Database",
icon: "Network",
hideFromNavigation: hasTables,
description: t("studio_tool_schema_visualizer_description"),
view: suspense(<SchemaDiagramView linksToTables={hasTables}/>) });
        }
        if (activeTools.includes("branches")) {
            views.push({ slug: "branches",
name: t("studio_tool_branches"),
group: "Database",
icon: "GitBranch",
description: t("studio_tool_branches_description"),
view: suspense(<BranchesView/>) });
        }
        if (activeTools.includes("backups")) {
            views.push({ slug: "backups",
name: t("studio_tool_backups"),
group: "Database",
icon: "Database",
description: t("studio_tool_backups_description"),
view: suspense(<BackupsView/>) });
        }
        if (activeTools.includes("database")) {
            views.push({ slug: "database",
name: t("studio_tool_database"),
group: "Database",
icon: "ServerCog",
description: t("studio_tool_database_description"),
view: suspense(<DatabaseView/>) });
        }
        if (activeTools.includes("api")) {
            views.push({ slug: "api",
name: t("studio_tool_api"),
group: "API",
icon: "BookOpen",
description: t("studio_tool_api_description"),
view: suspense(<ApiExplorer/>) });
        }
        if (activeTools.includes("webhooks")) {
            views.push({ slug: "webhooks",
name: t("studio_tool_webhooks"),
group: "API",
icon: "Webhook",
description: t("studio_tool_webhooks_description"),
view: suspense(<WebhooksView/>) });
        }
        // Filed under API, not Database: the server's log carries every source
        // it serves (api, auth, storage, realtime, system), not only queries.
        if (activeTools.includes("logs")) {
            views.push({ slug: "logs",
name: t("studio_tool_logs"),
group: "API",
icon: "Activity",
description: t("studio_tool_logs_description"),
view: suspense(<LogsExplorer/>) });
        }
        // `"users"` is the old name of the tool, from when it also listed the
        // accounts; users are a collection now. Its links (`/users`) still
        // open the roles.
        if (activeTools.includes("users")) warnUsersToolRenamed();
        if (activeTools.includes("roles") || activeTools.includes("users")) {
            views.push({ slug: "roles",
name: t("studio_tool_roles"),
group: "Access Control",
icon: "Shield",
description: t("studio_tool_roles_description"),
view: suspense(<RolesView/>) });
            // The old address: links and bookmarks to it land on the roles.
            views.push({ slug: "users",
name: t("studio_tool_roles"),
hideFromNavigation: true,
view: <Navigate to="../roles" relative="path" replace/> });
        }
        if (activeTools.includes("api-keys")) {
            views.push({ slug: "api-keys",
name: t("studio_tool_api_keys"),
group: "Access Control",
icon: "KeyRound",
description: t("studio_tool_api_keys_description"),
view: suspense(<ApiKeysView/>) });
        }
        const refused = refusedToolsKey.split(",");
        return views.map(view => refused.includes(view.slug) ? { ...view, hideFromNavigation: true } : view);
        // Keyed by the tool list's *contents*; see `toolsKey`. `tools` itself is
        // read inside, and is exactly determined by the key.
        // The strings are now translated, so the active language is part of
        // what this list is.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [toolsKey, refusedToolsKey, t, i18n.language]);

    /**
     * Your own tools, keyed the same way `tools` is and for the same reason:
     * callers write `devViews={[…]}` inline, so the array is new on every
     * render. Re-registering would tear down and remount whichever Studio view
     * was on screen — a half-typed SQL query, an open policy editor.
     *
     * The key is the identity of each view, not its element: a view's `view` is
     * resolved by the router at render time, so a fresh element for the same
     * slug is not a configuration change.
     */
    const extraViewsKey = (extraViews ?? [])
        .map((v) => `${v.slug}|${v.name}|${v.group ?? ""}|${v.hideFromNavigation ?? false}`)
        .join(",");
    const extraViewsRef = React.useRef(extraViews);
    extraViewsRef.current = extraViews;

    const allDevViews: AppView[] = useMemo(
        () => [...devViews, ...(extraViewsRef.current ?? [])],
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [devViews, extraViewsKey]
    );

    // Same reasoning for `tools` and `allowedRoles`: registered as config, but
    // a new inline array with the same contents must not count as a change.
    const toolsRef = React.useRef(tools);
    toolsRef.current = tools;
    const allowedRolesRef = React.useRef(allowedRoles);
    allowedRolesRef.current = allowedRoles;

    useLayoutEffect(() => {
        if (!permittedByRole) {
            dispatch.unregisterStudio();
            return;
        }
        dispatch.registerStudio({
            tools: toolsRef.current,
            allowedRoles: allowedRolesRef.current,
            homePage: HOME_PAGE,
            devViews: allDevViews
        });
        return () => dispatch.unregisterStudio();
    }, [dispatch, allDevViews, permittedByRole]);

    return null;
}
