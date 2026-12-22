/**
 * The endpoint index names every route the server mounts.
 *
 * `backend/api.md` documents the *data* API — the CRUD routes a collection
 * generates — and the OpenAPI document describes the same set, because it is
 * generated from the collections. Everything else the backend mounts was
 * documented in prose, on the page that happened to be about it, or nowhere:
 * the whole `/api/admin/*` surface (api keys, backups, the RLS audit, the log
 * stream, the schema editor, the captured dev mail) had no index at all. A
 * reader with a token and a question — *what can this key reach* — had the
 * source.
 *
 * So: one table, `backend/endpoints.md`, and this, which compares it to the
 * routes the source actually registers.
 *
 * ## How the inventory is built
 *
 * Statically, in two halves, because Hono's own route list needs a booted app
 * and a database, and shows only the surfaces that boot switched on.
 *
 *   1. {@link MOUNTS} maps each `new Hono()` **receiver** to the prefix it is
 *      mounted at. It is hand-written — the mounts are conditional on
 *      `surfaces` and spread across three thousand lines — but it is *checked*:
 *      a `new Hono()` anywhere under `packages/server/src` that this map does
 *      not mention is a finding, so a new router cannot be added in silence.
 *   2. Inside each module, every `x.get("/path", …)` and friend on a mapped
 *      receiver is a route. One that is registered any other way — on a router
 *      handed in, at a path held in a variable — is a finding until MOUNTS or
 *      {@link LISTED_ROUTES} accounts for it.
 *
 * What the scan reads is held to the truth by a boot:
 * `packages/server-postgres/test/surface-routes.test.ts` starts the server with
 * every surface on and compares `app.routes` with this list, both ways
 * (`tooling/scripts/live-routes.mjs`).
 *
 * The key is `<file>#<receiver>`, not the file, because the completeness rule
 * used to glob `**\/*route*.ts` — a filename test. `boot.ts`, `metrics/index.ts`,
 * `api/rest/api-generator.ts`, `functions/proxy.ts` and
 * `auth/reset-password-admin.ts` are all routers that are not called one, so the
 * gate printed "63/63" while `GET /livez` — the value of
 * `RUNTIME_LIVENESS_PATH`, and what five deploy guides tell an operator to probe
 * — was mounted and in no table. `init.ts` alone builds fourteen routers at
 * eleven different prefixes, which a file-keyed map cannot express at all.
 *
 * Route families whose paths come from data rather than from source — a
 * collection's CRUD, a project's custom functions — are one row each, marked as
 * such. Enumerating them would mean enumerating somebody's collections.
 */
import { readFileSync, globSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { stripCommentsLexically } from "../surfaces-lib.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(HERE, "..", "..", "..");
const PAGE = "website/src/content/docs/docs/backend/endpoints.md";
// The parser reads its reserved names from the one set `@corabase/common`
// shares with the SDK, which sends a filter on a column so named inside `?where=`.
const QUERY_PARSER = "packages/common/src/data/filter-dialect.ts";

/**
 * Every page that could declare a data-API query parameter, all six locales.
 *
 * A stale translation of a parameter table is the same lie in another language,
 * and the table this half of the guard exists for lived in five of them.
 */
const PARAM_DOC_GLOBS = [
    "website/src/content/docs/docs/**/*.md",
    "website/src/content/docs/docs/**/*.mdx",
    "website/src/content/docs/de/docs/**/*.md",
    "website/src/content/docs/es/docs/**/*.md",
    "website/src/content/docs/fr/docs/**/*.md",
    "website/src/content/docs/it/docs/**/*.md",
    "website/src/content/docs/pt/docs/**/*.md",
    "tooling/corabase-agent-skills/**/*.md"
];

/**
 * A table row that *declares* a query parameter: the first cell is a backticked
 * identifier and a later cell writes `?<that same identifier>=`.
 *
 * Narrow on purpose. `GET /api/data/products?price=gt.100` is a **column**
 * filter and correct — the parser falls through to a field filter for any key it
 * does not reserve (`query-parser.ts`), so the operator tables in `backend/filtering.md`
 * (`| `gt` | Greater than | `?price=gt.100` |`) must not be flagged. What is
 * never correct is a row saying "the parameter is called `filter`" when the
 * parser reserves no such key: `?filter=` was read as a filter on a column named
 * `filter`, matched nothing, and returned 200.
 */
const PARAM_ROW = /^\|\s*`([A-Za-z_$][\w$]*)`\s*\|/;

const GREEN = "[0;32m";
const RED = "[0;31m";
const DIM = "[2m";
const NC = "[0m";

/**
 * Where each `new Hono()` receiver is mounted, with `basePath` at `/api`.
 *
 * Keyed `<file>#<receiver>`: `create-backend.ts` builds fourteen routers at eleven
 * prefixes and `boot.ts` two at the root, so a file-keyed map cannot say where
 * any of them live. A module whose only router is a plain `const router = new
 * Hono()` still reads as one line. A router built once and mounted at several
 * paths lists them all.
 *
 * A `null` prefix means the receiver mounts nothing this index should carry —
 * a factory, a proxy, a stub whose only route is a catch-all error, or a family
 * whose paths come from a project's own data.
 */
const MOUNTS = new Map([
    ["packages/server/src/auth/routes.ts#router", "/api/auth"],
    ["packages/server/src/auth/api-keys/api-key-routes.ts#router", "/api/admin/api-keys"],
    ["packages/server/src/auth/jwks-routes.ts#router", "/.well-known"],
    ["packages/server/src/storage/routes.ts#router", "/api/storage"],
    ["packages/server/src/push/push-routes.ts#router", "/api/push"],
    ["packages/server/src/history/history-routes.ts#router", "/api/data"],
    ["packages/server/src/cron/cron-routes.ts#router", "/api/admin/cron"],
    ["packages/server/src/backup/backup-routes.ts#router", "/api/admin/backups"],
    ["packages/server/src/storage/maintenance-routes.ts#router", "/api/admin/storage"],
    ["packages/server/src/api/schema-editor-routes.ts#router", "/api/admin/schema-editor"],
    ["packages/server/src/api/live-schema-routes.ts#router", "/api/admin/schema"],
    ["packages/server/src/ui-config/ui-config-routes.ts#router", "/api/admin/ui-config"],
    ["packages/server/src/api/logs-routes.ts#app", "/api/admin/logs"],
    ["packages/server/src/api/contract-routes.ts#router", "/api/meta"],
    // `GET /api/schema/tables` — the table descriptors, redacted per caller.
    // Mounted beside `/api/meta` under the same `surfaces.meta` switch.
    ["packages/server/src/api/schema-tables-routes.ts#router", "/api/schema"],
    ["packages/server/src/api/sql-export-routes.ts#router", "/api/admin/sql"],
    ["packages/server/src/api/sql-snippet-routes.ts#router", "/api/admin/sql/snippets"],
    ["packages/server/src/auth/rls-simulator-routes.ts#router", "/api/admin/rls-simulator"],
    ["packages/server/src/api/branch-routes.ts#router", "/api/admin/branches"],
    // These build no router of their own: `createAuthRoutes` passes them
    // its own, so they register on the caller's `router` and share its prefix.
    ["packages/server/src/auth/mfa-routes.ts#router", "/api/auth"],
    ["packages/server/src/auth/session-routes.ts#router", "/api/auth"],
    ["packages/server/src/auth/magic-link-routes.ts#router", "/api/auth"],
    ["packages/server/src/auth/otp-routes.ts#router", "/api/auth"],
    ["packages/server/src/auth/device-login-routes.ts#router", "/api/auth"],
    ["packages/server/src/auth/email-change-routes.ts#router", "/api/auth"],
    ["packages/server/src/auth/platform-signin-routes.ts#router", "/api/auth"],
    // The built-in adapter's admin half, mounted by `createAdminRoutes`.
    ["packages/server/src/auth/admin-users-route.ts#router", "/api/admin"],
    ["packages/server/src/auth/admin-roles-route.ts#router", "/api/admin"],
    // Named for what it does rather than for being a router. The old glob was
    // `**/*route*.ts`, so this file — which mounts a real admin route — was
    // invisible to the completeness rule that was supposed to catch it.
    ["packages/server/src/auth/reset-password-admin.ts#router", "/api/admin"],
    // `GET /auth/scopes`: the scope catalogue and what the caller holds.
    ["packages/server/src/auth/scope-routes.ts#router", "/api/auth/scopes"],

    // ── The root app ──────────────────────────────────────────────────────
    // `boot.ts` builds the runtime's own Hono app twice: once for a backend
    // bundle and once for a static-app bundle. Both mount `/livez` and
    // `/health` at the root, outside `basePath`, because that is where an
    // orchestrator probes. `RUNTIME_LIVENESS_PATH` is `/livez`, and five deploy
    // guides tell operators to use it.
    ["packages/server/src/boot/boot.ts#app", ""],
    ["packages/server/src/metrics/index.ts#router", "/metrics"],

    // ── The MCP surface (opt-in, CORABASE_MCP_ENABLED) ──────────────────────
    // Three routers, two prefixes. The well-known metadata mounts at the ROOT
    // rather than under `basePath` because RFC 8414 and RFC 9728 define those
    // paths relative to the origin — the same reason `jwks.json` sits there —
    // and a client fetches them before it holds any token.
    ["packages/server/src/mcp/mcp-routes.ts#wellKnown", ""],
    // The protocol endpoint is also the platform's (`mcp/platform-mcp.ts`) and
    // the admin panel's (`mcp/admin-apps-mcp.ts`, experimental): both build it
    // with `createMcpRoutes`.
    ["packages/server/src/mcp/mcp-routes.ts#router", ["/mcp", "/api/admin/mcp", "/api/admin/apps/mcp"]],
    ["packages/server/src/mcp/oauth-routes.ts#router", "/api/oauth"],

    // Zero-code BaaS admin surfaces (`packages/server/src/baas/*`).
    ["packages/server/src/baas/db-admin-routes.ts#router", "/api/admin/db"],
    // `mountTableRoutes` adds the per-table routes to the db admin router itself.
    ["packages/server/src/baas/db-table-routes.ts#router", "/api/admin/db"],
    ["packages/server/src/baas/db-insights-routes.ts#router", "/api/admin/db/insights"],
    ["packages/server/src/baas/db-catalog-routes.ts#router", "/api/admin/db/catalog"],
    ["packages/server/src/baas/roles-and-crons-store.ts#rolesRouter", "/api/admin/roles"],
    ["packages/server/src/baas/roles-and-crons-store.ts#cronJobsRouter", "/api/admin/cron/jobs"],
    ["packages/server/src/baas/storage-policies-store.ts#router", "/api/admin/storage/policies"],
    ["packages/server/src/baas/webhooks-store.ts#router", "/api/admin/webhooks"],

    // ── backend/create-backend.ts, one line per router ────────────────────
    // `createCorabaseBackend` builds them; `mount()` puts them where
    // `initializeCorabaseBackend` always did, which is the layout this index
    // documents. The personal-key router is assigned to a `let` declared
    // earlier, so the scan does not see it build one: its routes are listed in
    // LISTED_ROUTES — see there.
    ["packages/server/src/backend/create-backend.ts#schemaEditorRouter", "/api/admin/schema-editor"],
    ["packages/server/src/backend/create-backend.ts#liveSchemaRouter", "/api/admin/schema"],
    ["packages/server/src/backend/create-backend.ts#uiConfigRouter", "/api/admin/ui-config"],
    ["packages/server/src/backend/create-backend.ts#storageRouter", "/api/storage"],
    ["packages/server/src/backend/create-backend.ts#dataRouter", "/api/data"],
    ["packages/server/src/backend/create-backend.ts#dataSurface", null],
    ["packages/server/src/backend/create-backend.ts#reloadRouter", "/api/admin/schema/reload"],
    ["packages/server/src/backend/create-backend.ts#dbRouter", "/api/admin/db"],
    ["packages/server/src/backend/create-backend.ts#rRouter", "/api/admin/roles"],
    ["packages/server/src/backend/create-backend.ts#spRouter", "/api/admin/storage/policies"],
    ["packages/server/src/backend/create-backend.ts#whRouter", "/api/admin/webhooks"],
    ["packages/server/src/backend/create-backend.ts#functionsRouter", "/api/functions"],
    ["packages/server/src/backend/create-backend.ts#cronRouter", "/api/admin/cron"],
    ["packages/server/src/backend/create-backend.ts#backupRouter", "/api/admin/backups"],
    ["packages/server/src/backend/create-backend.ts#maintenanceRouter", "/api/admin/storage"],
    ["packages/server/src/backend/create-backend.ts#rlsAuditRouter", "/api/admin/rls-audit"],
    ["packages/server/src/backend/create-backend.ts#rlsSimulatorRouter", "/api/admin/rls-simulator"],
    ["packages/server/src/backend/create-backend.ts#sqlExportRouter", "/api/admin/sql"],
    ["packages/server/src/backend/create-backend.ts#sqlSnippetsRouter", "/api/admin/sql/snippets"],
    ["packages/server/src/backend/create-backend.ts#branchRouter", "/api/admin/branches"],
    ["packages/server/src/backend/create-backend.ts#devMailRouter", "/api/admin/dev/emails"],
    ["packages/server/src/backend/create-backend.ts#logsRouter", "/api/admin/logs"],
    ["packages/server/src/backend/create-backend.ts#contractRouter", "/api/meta"],
    // `group()` composes every route group: a router (`composed`) that only
    // `use`s the backend's services and `route`s the group's handlers. The one
    // literal route a group registers itself is the auth group's `GET /config`.
    ["packages/server/src/backend/create-backend.ts#composed", null],
    ["packages/server/src/backend/create-backend.ts#authGroup", "/api/auth"],
    // Stubs: one `all("/*")` that answers with the reason the surface is off.
    // A 501 explaining itself is not an endpoint anyone looks up.
    ["packages/server/src/backend/create-backend.ts#unconfigured", null],
    ["packages/server/src/backend/create-backend.ts#storageStub", null],
    ["packages/server/src/backend/create-backend.ts#emptyDataStub", null],

    // ── Families and machinery ────────────────────────────────────────────
    // A table's slug, an RPC's or a function's name comes from a project's data
    // rather than from this source, so each is one parameter here. The tables'
    // own paths are read by DATA_FAMILY, a function's by LISTED_ROUTES.
    ["packages/server/src/functions/function-routes.ts#router", "/api/functions"],
    ["packages/server/src/rpc/rpc-routes.ts#router", "/api/rpc"],
    ["packages/server/src/api/rest/api-generator.ts#this.router", "/api/data"],
    // Live schema editing's stand-in for the data group: it re-mounts the
    // regenerated per-table routes above, so it has no path of its own.
    ["packages/server/src/backend/replaceable-routes.ts#router", null],
    // The router a *project's* own `defineFunction` returns, and the proxy that
    // forwards to a functions process. Neither has a path of its own.
    ["packages/server/src/functions/define-function.ts#app", null],
    // The same, wrapped to declare the function's own `timeoutMs`.
    ["packages/server/src/functions/define-function.ts#declared", null],
    // A project's app handed over in one of this copy of hono, to be mounted by
    // `function-routes.ts`: it takes the app's routes and registers none.
    ["packages/server/src/functions/hono-like.ts#own", null],
    ["packages/server/src/functions/proxy.ts#router", null],
    // `deprecatedAlias`'s forwarder, and the adapter's optional extra
    // router: both re-serve routes that are already counted where they are
    // defined.
    ["packages/server/src/api/mount.ts#alias", null],
    ["packages/server/src/auth/builtin-auth-adapter.ts#router", null]
]);

/**
 * A `new Hono()` and the name it is assigned to.
 *
 * `const router = new Hono<HonoEnv>()`, `this.router = new Hono()`. An
 * unassigned `new Hono()` — `root-error-handler.ts` builds one only to read its
 * default error handler off it — has no receiver and registers nothing.
 */
const ROUTER = /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*new Hono|(this\.[A-Za-z_$][\w$]*)\s*=\s*new Hono/g;

/**
 * A route registration: `router.get("/path", …)`.
 *
 * The receiver is captured and filtered, because Hono's *context* has a `get`
 * with the same shape — `c.get("user")` reads a context variable and is not a
 * route. Left in, it produced twenty phantom endpoints with names like
 * `/api/authuser`, which is the sort of finding that gets a gate ignored.
 */
const METHOD = /\b((?:this\.)?[A-Za-z_$][\w$]*)\.(get|post|put|patch|delete|options|head|all)\(\s*["'`](\/[^"'`]*)["'`]/g;

/** Receivers that are a Hono context, not a router. */
const NOT_A_ROUTER = new Set(["c", "ctx", "context"]);

/**
 * A registration whose path is not a literal: `app.get(healthPath, …)`,
 * `` app.get(`${basePath}/docs`, …) ``. {@link METHOD} cannot read it, so each
 * one has to be accounted for in {@link LISTED_ROUTES} or {@link DATA_FAMILY}.
 * The comma keeps a `Map`'s `get(key)` out, and the quote an example in a
 * message.
 */
const COMPUTED = /(?<!["'`])\b((?:this\.)?[A-Za-z_$][\w$]*)\.(get|post|put|patch|delete|options|head|all)\(\s*(`(?!\/)[^`]*`|[A-Za-z_$][\w$.]*)\s*,/g;

/** A path kept in a constant: `const NESTED = "/:parent/…";`. */
const PATH_CONSTANT = /\bconst\s+([A-Za-z_$][\w$]*)\s*=\s*("\/[^"\n]*")\s*;/g;

/**
 * The source with each such constant written out where a route is registered at
 * it, so the scan reads those routes like any other. A name the file declares
 * twice is left as it is, and stays a path the scan cannot read.
 *
 * @param {string} source
 */
function withConstantPaths(source) {
    const literals = new Map([...source.matchAll(PATH_CONSTANT)].map(m => [m[1], m[2]])
        .filter(([name]) => source.match(new RegExp(`\\b(?:const|let|var)\\s+${name.replace(/\$/g, "\\$")}(?![\\w$])`, "g"))?.length === 1));
    if (literals.size === 0) return source;
    return source.replace(COMPUTED, (written, receiver, method, name) =>
        literals.has(name) ? `${receiver}.${method}(${literals.get(name)},` : written);
}

/** What a router is called where MOUNTS does not map it: a `Map` or a store has a `get` too. */
const ROUTER_NAME = /^(?:this\.)?(?:app|hono|\w*[rR]outer|\w*Group)$/;

/**
 * The routes the scan cannot read, listed by hand.
 *
 * `from` is the source text that registers them. While it is there the routes
 * are real; when it goes they go from the list with it, so deleting one of them
 * from the server is a removal here too rather than a line nothing checks.
 */
const LISTED_ROUTES = [
    // `init/docs.ts` registers on the app it was handed, at an interpolated
    // prefix.
    {
        file: "packages/server/src/init/docs.ts",
        from: "app.get(`${basePath}/docs`",
        routes: ["GET /api/docs"]
    },
    {
        file: "packages/server/src/init/docs.ts",
        from: "app.get(`${basePath}/swagger`",
        routes: ["GET /api/swagger"]
    },
    // A person's own API keys. `createPersonalKeyRoutes` builds its router in
    // `api-key-routes.ts` under the same receiver name as the service-key
    // routes, so MOUNTS — keyed by file and receiver — reads its paths under
    // `/api/admin/api-keys`; the auth group mounts it at `/auth/keys`.
    {
        file: "packages/server/src/backend/create-backend.ts",
        from: "authGroup.route(\"/keys\", personalKeyRouter)",
        routes: ["GET /api/auth/keys", "POST /api/auth/keys", "DELETE /api/auth/keys/:id"]
    },
    // Readiness, at the root for an orchestrator and under the base path for a
    // person: one loop over both paths.
    {
        file: "packages/server/src/boot/boot.ts",
        from: "app.get(healthPath",
        routes: ["GET /health", "GET /api/health"]
    },
    // The form RFC 9728 gives a resource that has a path (`/mcp`).
    {
        file: "packages/server/src/mcp/mcp-routes.ts",
        from: "wellKnown.get(resourcePath",
        routes: ["GET /.well-known/oauth-protected-resource/mcp"]
    },
    // A project's functions. Each is an app of the project's own, mounted under
    // its name, so its methods and the paths below it are the project's too.
    {
        file: "packages/server/src/functions/function-routes.ts",
        from: "router.route(`/${fn.name}`",
        routes: ["ALL /api/functions/:name/*"]
    }
];

/**
 * A surface served again at the path it moved from:
 * `` app.route(`${basePath}/cron`, deprecatedAlias(cronSurface, `${basePath}/admin/cron`)) ``.
 */
const DEPRECATED_ALIAS = /\.route\(\s*`\$\{basePath\}([^`]+)`\s*,\s*deprecatedAlias\([^,]+,\s*`\$\{basePath\}([^`]+)`\s*\)/g;

/**
 * Mounted routes the endpoint index does not list yet, each with the reason.
 *
 * Only what is here may be missing from the page, and an entry whose route has
 * its row, or is gone, is a finding: the list can only shrink.
 */
const NESTED = "nested paths are described in `backend/api.md` (Nested routes) and have no row";
const PLATFORM = "called by the hosting platform with its own token, never by an application";
const MCP_PLUMBING = "the protocol's other two methods: GET answers 405, DELETE has nothing to end";
const UNDOCUMENTED = new Map([
    ["GET /api/data/:parent/:parentId/*", NESTED],
    ["GET /api/data/:parent/:parentId/*/count", NESTED],
    ["POST /api/data/:parent/:parentId/*", NESTED],
    ["POST /api/data/:parent/:parentId/*/count", NESTED],
    ["POST /api/data/:parent/:parentId/*/query", NESTED],
    ["PATCH /api/data/:parent/:parentId/*", NESTED],
    ["PUT /api/data/:parent/:parentId/*", NESTED],
    ["DELETE /api/data/:parent/:parentId/*", NESTED],
    ["POST /api/auth/platform-signin", PLATFORM],
    ["POST /api/auth/platform-revoke", PLATFORM],
    ["POST /api/admin/mcp", PLATFORM],
    ["GET /api/admin/mcp", MCP_PLUMBING],
    ["DELETE /api/admin/mcp", MCP_PLUMBING],
    ["GET /api/admin/apps/mcp", MCP_PLUMBING],
    ["DELETE /api/admin/apps/mcp", MCP_PLUMBING],
    ["GET /.well-known/oauth-protected-resource/mcp", "the RFC 9728 spelling of the bare path, which has its row"]
]);

/**
 * The data API's routes whose *tail* is static even though their prefix is not.
 *
 * `api-generator.ts` registers everything on `` `${basePath}/…` ``, where
 * `basePath` is a collection's slug, or on `basePath` itself. {@link METHOD}
 * cannot see those paths, because it requires a literal `/` right after the
 * quote. The slug is unknowable; the tail is not. Each one is read as
 * `/api/data/:slug<tail>`, which is how the index writes the family.
 *
 * A nested path (`authors/42/posts`) is one wildcard route per method. Its last
 * segment may still name an operation, which the handler compares
 * (`parsed.id === "count"`) where the router would have matched it.
 */
const DATA_FAMILY = {
    file: "packages/server/src/api/rest/api-generator.ts",
    prefix: "/api/data/:slug",
    /** `` this.router.get(`${basePath}/count`, … `` or `this.router.get(basePath, …`, capturing method and tail. */
    pattern: /this\.router\.(get|post|put|patch|delete)\(\s*(?:`\$\{basePath\}([^`]*)`|basePath\s*,)/g,
    /** A nested registration, up to the next one: its method, its path (where {@link asWritten} ends it in `*`) and its handler. */
    nested: /this\.router\.(get|post|put|patch|delete)\(\s*"(\/[^"]*\})"([\s\S]*?)(?=this\.router\.|$)/g,
    operation: /parsed\.id === "([a-z]+)"/g
};

/**
 * Prefixes whose paths come from a project's data, not from this source.
 *
 * A collection's CRUD and a project's custom functions are registered from
 * whatever the project declares, so no static scan can enumerate them and a
 * documented `/api/data/:slug` row cannot be resolved against a route table.
 * The data API is checked against the source by the OpenAPI parity gate
 * instead; this one only has to stop treating those rows as fiction.
 */
const DATA_DRIVEN_PREFIXES = ["/api/data", "/api/functions", "/api/rpc"];

/**
 * A docs table row that names an endpoint: `| \`GET\` | \`/api/…\` | … |`.
 *
 * Backticks optional on both cells, because five locales' translators do not
 * agree about them. A row whose path cell is not a path is not a finding — it
 * is a table about something else that happens to start with a method-shaped
 * word. One cell may name the same endpoint at two paths
 * (`` `/health`, `/api/health` ``), and `any` stands for every method.
 */
const ENDPOINT_ROW =
    /^\|\s*`?(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|any)`?\s*\|\s*(`?\/[^|]*)\|/;

/**
 * The endpoints one table line names, as `{ method, path, written }`: a query
 * string is not part of a route, and `<name>` is written `:name`.
 *
 * @param {string} line
 * @returns {{ method: string, path: string, written: string }[]}
 */
function endpointsOf(line) {
    const row = line.match(ENDPOINT_ROW);
    if (!row) return [];
    return [...row[2].matchAll(/(?:^|[\s,`])(\/[^`\s,]*)/g)].map(([, written]) => ({
        method: row[1] === "any" ? "ALL" : row[1],
        path: written.split("?")[0].replace(/<([\w-]+)>/g, ":$1").replace(/\/$/, "") || "/",
        written
    }));
}

/** Every docs page, in every locale, that could carry an endpoint table. */
const ENDPOINT_DOC_GLOBS = [
    "website/src/content/docs/docs/**/*.md",
    "website/src/content/docs/docs/**/*.mdx",
    "website/src/content/docs/de/docs/**/*.md",
    "website/src/content/docs/es/docs/**/*.md",
    "website/src/content/docs/fr/docs/**/*.md",
    "website/src/content/docs/it/docs/**/*.md",
    "website/src/content/docs/pt/docs/**/*.md"
];

/** A path segment that stands for anything: `:id`, `*`, `{id}`, `<key>`. */
const isWildcardSegment = (segment) =>
    segment === "*" || /^[:{<]/.test(segment);

/**
 * Does a documented path resolve to a mounted one?
 *
 * Segment by segment, with either side's parameter matching the other's
 * anything — the docs write `:path` where the router writes `*`, and `:slug`
 * where it writes `:collection`. A trailing `*` on the mounted side swallows
 * the rest, which is how `/api/storage/file/*` serves `products/a.jpg`.
 */
function pathResolves(documented, mounted) {
    const want = documented.split("/").filter(Boolean);
    const have = mounted.split("/").filter(Boolean);
    for (let i = 0; i < have.length; i++) {
        if (have[i] === "*") return want.length >= i;
        if (i >= want.length) return false;
        if (have[i] === want[i]) continue;
        if (isWildcardSegment(have[i]) || isWildcardSegment(want[i])) continue;
        return false;
    }
    return want.length === have.length;
}

/**
 * Hono answers HEAD by dispatching the GET handler (`hono-base.js`), so a table
 * documenting `HEAD /api/storage/tus/:id` — which is what the TUS protocol
 * calls it — is describing the registered GET route, not a missing one.
 */
const methodMatches = (documented, mounted) =>
    mounted === "ALL" || documented === "ALL" || mounted === documented || (documented === "HEAD" && mounted === "GET");

/**
 * Hono's `:rest{.+}`, which spans segments, is the rest of the path: `*`, as the
 * index writes it. Asked of the pattern itself, since `.+` is one spelling of
 * several (`(?:.|\n)+` takes line breaks too).
 *
 * @param {string} route
 */
export const asWritten = (route) => route.replace(/:\w+\{([^/]*)\}$/, (parameter, pattern) =>
    new RegExp(`^(?:${pattern})$`).test("a/b") ? "*" : parameter);

/**
 * The routes the server registers, read statically: `{method, path}` for each,
 * and the findings about the scan itself (an unmapped router, a stale MOUNTS
 * entry, a data API the generator no longer matches).
 *
 * Its own function because two gates read it: {@link checkEndpointIndex}
 * compares it with the docs, and `tooling/scripts/surfaces.mts` keeps it as the
 * HTTP route baseline, where removing a route from the code and the docs
 * together is still a removal. `aliasOf` names the path a deprecated alias
 * serves again.
 */
export function collectRoutes(root = DEFAULT_ROOT) {
    const findings = [];

    // ── the map covers every router in the server ─────────────────────────
    // Every `.ts`, not `**/*route*.ts`: the old glob was a filename test, and
    // `boot.ts`, `metrics/index.ts` and `api-generator.ts` are routers that are
    // not called one.
    const modules = globSync("packages/server/src/**/*.ts", { cwd: root })
        .filter(f => !/\.test\.ts$|(^|\/)test\//.test(f))
        .sort();
    // Without its comments: an example in one (`app.get("/x", …)`) is no route.
    /** @type {Map<string, string>} */
    const sources = new Map(modules.map(file => [file, withConstantPaths(stripCommentsLexically(readFileSync(path.join(root, file), "utf8")))]));
    /** @type {Map<string, string[]>} receivers declared per file */
    const receivers = new Map();
    for (const [file, source] of sources) {
        if (!source.includes("new Hono")) continue;
        const names = [...new Set(
            [...source.matchAll(ROUTER)].map(m => m[1] || m[2])
        )];
        if (names.length === 0) continue;   // an unassigned `new Hono()`
        receivers.set(file, names);
        for (const name of names) {
            if (MOUNTS.has(`${file}#${name}`)) continue;
            findings.push({
                kind: "unmapped",
                message:
                    `${file} builds a router \`${name}\` and MOUNTS does not say where it is ` +
                    "mounted — add `" + `${file}#${name}` + "` (or `null` if it mounts nothing), " +
                    "so the index cannot miss a surface."
            });
        }
    }

    // ── and every registration, whoever built the router ──────────────────
    // A router handed in (`mountEmailChangeRoutes({ router, … })`) builds none,
    // and a path in a variable is not one the scan can read. Both kinds of
    // route were in no list for years, and removing one passed every gate.
    for (const [file, source] of sources) {
        const unmapped = new Set([...source.matchAll(METHOD)].map(m => m[1])
            .filter(name => !NOT_A_ROUTER.has(name) && !MOUNTS.has(`${file}#${name}`) && !receivers.get(file)?.includes(name)));
        for (const name of unmapped) {
            findings.push({
                kind: "unmapped",
                message:
                    `${file} registers routes on \`${name}\` and MOUNTS does not say where it is ` +
                    "mounted — add `" + `${file}#${name}` + "`, so the index cannot miss them."
            });
        }
        for (const m of source.matchAll(COMPUTED)) {
            if (!MOUNTS.has(`${file}#${m[1]}`) && !receivers.get(file)?.includes(m[1]) && !ROUTER_NAME.test(m[1])) continue;
            if (m[2] === "all" && /\/\*`$/.test(m[3])) continue;   // a fallback, as below
            if (file === DATA_FAMILY.file && (m[3] === "basePath" || m[3].startsWith("`${basePath}"))) continue;
            if (LISTED_ROUTES.some(listed => listed.file === file && listed.from.replace(/\s/g, "").startsWith(`${m[1]}.${m[2]}(${m[3]}`.replace(/\s/g, "")))) continue;
            findings.push({
                kind: "unreadable",
                message:
                    `${file} registers \`${m[1]}.${m[2]}(${m[3]}, …)\`, a path the scan cannot read — ` +
                    "add the routes it stands for to LISTED_ROUTES."
            });
        }
    }

    // ── the routes each mapped receiver registers ─────────────────────────
    /** @type {Set<string>} */
    const routes = new Set();
    /** @type {{method: string, path: string}[]} every route with its method */
    const routeSpecs = [];
    const add = (/** @type {string} */ method, /** @type {string} */ route) => {
        routes.add(route);
        routeSpecs.push({ method: method.toUpperCase(), path: route });
    };
    for (const [key, mounted] of MOUNTS) {
        const [file, receiver] = key.split("#");
        const source = sources.get(file);
        if (source === undefined) {
            findings.push({
                kind: "gone",
                message: `MOUNTS names ${file}, which does not exist — delete the entry or fix the path.`
            });
            continue;
        }
        // A receiver is either built here or handed in: `createAuthRoutes`
        // passes its own router to `mfa-routes.ts` and friends, which register
        // on it and return nothing. Both are real; a name that is neither is a
        // stale entry.
        const built = (receivers.get(file) || []).includes(receiver);
        const escaped = receiver.replace(/\./g, "\\.");
        const registersOn = new RegExp(
            `\\b${escaped}\\.(get|post|put|patch|delete|all|use|route)\\(`
        ).test(source);
        if (!built && !registersOn) {
            findings.push({
                kind: "gone",
                message:
                    `MOUNTS names ${key}, and ${file} neither builds a router by that name nor ` +
                    "registers anything on one — delete the entry or fix the receiver."
            });
            continue;
        }
        if (mounted === null) continue;
        const prefixes = Array.isArray(mounted) ? mounted : [mounted];
        for (const m of source.matchAll(METHOD)) {
            if (NOT_A_ROUTER.has(m[1])) continue;
            if (m[1] !== receiver) continue;
            // An interpolated segment is a family — the OAuth provider routes
            // are registered in a loop over the configured providers — so it
            // becomes a parameter, which is how the index writes it.
            const sub = asWritten(m[3].replace(/\$\{[^}]*\}/g, ":provider"));
            // `all("/*")` is a fallback, not an endpoint: every admin surface
            // that can be switched off mounts one so a disabled feature answers
            // 501 with its reason instead of a 404 that reads as a broken
            // deploy, and a family ends in one that names what was not found.
            // There is nothing for a reader to look up.
            if (m[2] === "all" && sub === "/*") continue;
            for (const prefix of prefixes) add(m[2], (prefix + (sub === "/" ? "" : sub)) || "/");
        }
    }
    // The data API's static tails, which no MOUNTS prefix can reach.
    const dataSource = sources.get(DATA_FAMILY.file) ?? "";
    let dataTails = 0;
    for (const m of dataSource.matchAll(DATA_FAMILY.pattern)) {
        dataTails += 1;
        add(m[1], DATA_FAMILY.prefix + (m[2] ?? ""));
    }
    for (const m of dataSource.matchAll(DATA_FAMILY.nested)) {
        if (!asWritten(m[2]).endsWith("/*")) continue;
        for (const operation of new Set([...m[3].matchAll(DATA_FAMILY.operation)].map(o => o[1]))) {
            add(m[1], `/api/data${asWritten(m[2])}/${operation}`);
        }
    }
    // The generator is the data API. If it ever stops matching, this check goes
    // back to being blind to the surface it was blind to before, silently.
    if (!dataTails) {
        findings.push({
            kind: "gone",
            message:
                `${DATA_FAMILY.file} registered no \`\${basePath}\` routes — the data API is ` +
                "no longer being read, so nothing is checking it."
        });
    }

    for (const { file, from, routes: listed } of LISTED_ROUTES) {
        if (!sources.get(file)?.includes(from)) {
            findings.push({
                kind: "gone",
                message: `LISTED_ROUTES reads ${listed.join(", ")} from \`${from}\`, which ${file} no longer says — point it at the code that registers them now, or delete the entry if they were removed on purpose.`
            });
            continue;
        }
        for (const spec of listed) add(...spec.split(" "));
    }

    // Last, so an alias is every route its canonical path has.
    for (const source of sources.values()) {
        for (const [, alias, canonical] of source.matchAll(DEPRECATED_ALIAS)) {
            const from = `/api${canonical}`;
            for (const spec of routeSpecs.filter(spec => spec.path === from || spec.path.startsWith(`${from}/`))) {
                const at = `/api${alias}${spec.path.slice(from.length)}`;
                routes.add(at);
                routeSpecs.push({ method: spec.method, path: at, aliasOf: spec.path });
            }
        }
    }

    if (routes.size === 0) {
        throw new Error("Extracted no routes at all — the guard is checking nothing.");
    }

    return { routes, routeSpecs, findings, modules: receivers.size };
}

export function checkEndpointIndex(root = DEFAULT_ROOT) {
    const { routes, routeSpecs, findings, modules } = collectRoutes(root);

    // ── every one of them is in the table, under its own method ───────────
    //
    // Keyed `METHOD path`, and read from the table's rows. This used to collect
    // every backticked path anywhere on the page and compare paths only, so a
    // route was "in the index" as soon as another method on the same path was:
    // `DELETE /api/admin/dev/emails` and `OPTIONS /api/storage/tus` were
    // undocumented with the gate green. The routes in LISTED_ROUTES — which the
    // scan cannot see, and which are listed precisely because they are real —
    // were never checked for completeness at all, and `GET /api/auth/config`
    // was in no table.
    //
    // A deprecated alias needs no row of its own: the page names the three
    // surfaces that have one, in prose, once.
    const page = readFileSync(path.join(root, PAGE), "utf8");
    const documentedRows = new Set();
    for (const line of page.split("\n")) {
        for (const { method, path: documented } of endpointsOf(line)) documentedRows.add(`${method} ${documented}`);
    }

    const specs = new Map();
    for (const spec of routeSpecs) if (!spec.aliasOf) specs.set(`${spec.method} ${spec.path}`, spec);
    for (const [key, spec] of [...specs].sort(([a], [b]) => a.localeCompare(b))) {
        // An `all(…)` route answers every method; one row for its path is enough.
        const documented = spec.method === "ALL"
            ? [...documentedRows].some(row => row.slice(row.indexOf(" ") + 1) === spec.path.replace(/\/\*$/, ""))
            : documentedRows.has(key);
        if (UNDOCUMENTED.has(key)) {
            if (documented) findings.push({ kind: "documented", message: `${key} is in the index — delete it from UNDOCUMENTED.` });
            continue;
        }
        if (documented) continue;
        findings.push({ kind: "missing", message: `${key} is mounted and not in the index` });
    }

    for (const key of UNDOCUMENTED.keys()) {
        if (!specs.has(key)) findings.push({ kind: "gone", message: `UNDOCUMENTED names ${key}, which is not mounted — delete it.` });
    }

    // ── and every documented endpoint row resolves to a mounted route ─────
    //
    // The other direction, and the one that was missing: `backend/storage.md`
    // told readers to `GET /api/storage/files/:path` for three releases. The
    // route is `/api/storage/file/*` — singular — so every reader who followed
    // the table got a `404 text/plain` from a server that was working fine, in
    // six languages. Nothing compared the table to the router.
    let endpointRows = 0;
    const endpointFiles = [...new Set(ENDPOINT_DOC_GLOBS.flatMap(g => globSync(g, { cwd: root })))].sort();
    for (const file of endpointFiles) {
        const lines = readFileSync(path.join(root, file), "utf8").split("\n");
        for (let i = 0; i < lines.length; i++) {
            for (const { method, path: documentedPath, written } of endpointsOf(lines[i])) {
                endpointRows += 1;
                if (DATA_DRIVEN_PREFIXES.some(p => documentedPath === p || documentedPath.startsWith(`${p}/`))) continue;
                const samePath = routeSpecs.filter(spec => pathResolves(documentedPath, spec.path));
                if (samePath.some(spec => methodMatches(method, spec.method))) continue;
                findings.push({
                    kind: "route",
                    message:
                        `${file}:${i + 1} documents \`${method} ${written}\`, which the server does not mount. ` +
                        (samePath.length
                            ? `That path answers ${[...new Set(samePath.map(s => s.method))].sort().join(", ")}.`
                            : "No mounted route has that path — a reader following this row gets a 404.")
                });
            }
        }
    }
    if (endpointRows === 0) {
        throw new Error("Found no documented endpoint rows at all — the guard is checking nothing.");
    }

    // ── every declared query parameter is one the parser reserves ─────────
    const parser = readFileSync(path.join(root, QUERY_PARSER), "utf8");
    const reservedLine = parser.match(/const RESERVED_QUERY_KEYS: ReadonlySet<string> = new Set\(\[([^\]]*)\]/);
    if (!reservedLine) {
        throw new Error(`Could not read RESERVED_QUERY_KEYS out of ${QUERY_PARSER} — the guard is checking nothing.`);
    }
    const reserved = new Set([...reservedLine[1].matchAll(/"([^"]+)"/g)].map(m => m[1]));
    if (reserved.size === 0) {
        throw new Error(`RESERVED_QUERY_KEYS parsed empty in ${QUERY_PARSER} — the guard is checking nothing.`);
    }

    let paramRows = 0;
    const paramFiles = [...new Set(PARAM_DOC_GLOBS.flatMap(g => globSync(g, { cwd: root })))].sort();
    for (const file of paramFiles) {
        if (/CHANGELOG\.md$/.test(file)) continue;
        const lines = readFileSync(path.join(root, file), "utf8").split("\n");
        for (let i = 0; i < lines.length; i++) {
            const row = lines[i].match(PARAM_ROW);
            if (!row) continue;
            const name = row[1];
            if (!lines[i].includes(`?${name}=`)) continue;
            paramRows += 1;
            if (reserved.has(name)) continue;
            findings.push({
                kind: "param",
                message:
                    `${file}:${i + 1} declares a query parameter \`${name}\`, which ` +
                    `RESERVED_QUERY_KEYS does not contain. The parser reads an unreserved key as a ` +
                    `filter on the column of that name, so \`?${name}=\` returns 200 and matches ` +
                    "nothing. Reserved: " + [...reserved].join(", ") + "."
            });
        }
    }

    return { findings, routes: routes.size, modules, paramRows, reserved: reserved.size, endpointRows, undocumented: UNDOCUMENTED.size };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    let result;
    try {
        result = checkEndpointIndex();
    } catch (error) {
        console.error(`${RED}✗ ${error.message}${NC}`);
        process.exit(2);
    }
    if (!result.findings.length) {
        console.log(
            `${GREEN}\u2713 All ${result.routes} mounted route(s) are in the endpoint index but the ${result.undocumented} UNDOCUMENTED lists, all ` +
            `${result.endpointRows} documented endpoint row(s) resolve to one of them, and all ` +
            `${result.paramRows} declared query parameter(s) are among the ${result.reserved} the parser reserves.${NC}`
        );
        process.exit(0);
    }
    console.error(`${RED}✗ ${result.findings.length} finding(s):${NC}`);
    for (const f of result.findings) console.error(`  ${RED}${f.kind}${NC} ${DIM}${f.message}${NC}`);
    process.exit(1);
}
