/**
 * Tests for `docs-verify/check-endpoint-index.mjs`.
 *
 * Its completeness rule compared paths only, and never looked at the routes it
 * lists by hand because the scan cannot see them. Both passed vacuously, so each
 * test feeds the gate a fixture tree with a real gap in exactly that shape.
 *
 * Run: node --test tooling/scripts/test/
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { checkEndpointIndex, collectRoutes } from "../docs-verify/check-endpoint-index.mjs";
import { compareRoutes, describeDifference } from "../live-routes.mjs";

/** Write `files` (relative path → contents) under a fresh temporary root. */
function fixtureRoot(files) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "docs-gates-"));
    for (const [file, contents] of Object.entries(files)) {
        fs.mkdirSync(path.join(root, path.dirname(file)), { recursive: true });
        fs.writeFileSync(path.join(root, file), contents);
    }
    return root;
}

const ENDPOINT_PAGE = "website/src/content/docs/docs/backend/endpoints.md";

function endpointFixture(rows) {
    return fixtureRoot({
        "packages/server/src/auth/routes.ts":
            "const router = new Hono();\n" +
            "router.get(\"/session\", handler);\n" +
            "router.delete(\"/session\", handler);\n",
        "packages/server/src/api/rest/api-generator.ts":
            "this.router = new Hono();\n" +
            "this.router.get(`${basePath}/count`, handler);\n" +
            "this.router.get(basePath, handler);\n",
        "packages/server/src/mcp/mcp-routes.ts":
            "const router = new Hono();\n" +
            "router.post(\"/\", handler);\n",
        "packages/server/src/init/docs.ts":
            "app.get(`${basePath}/docs`, handler);\n" +
            "app.get(`${basePath}/swagger`, handler);\n",
        "packages/server/src/backend/create-backend.ts":
            "authGroup.get(\"/config\", handler);\n" +
            "authGroup.route(\"/keys\", personalKeyRouter);\n",
        "packages/common/src/data/filter-dialect.ts":
            "export const RESERVED_QUERY_KEYS: ReadonlySet<string> = new Set([\"limit\"]);\n",
        [ENDPOINT_PAGE]:
            "| Method | Path | Gate |\n|---|---|---|\n" +
            rows.map(([method, route]) => `| \`${method}\` | \`${route}\` | none |`).join("\n") + "\n"
    });
}

const missingIn = (root) =>
    checkEndpointIndex(root).findings.filter(f => f.kind === "missing").map(f => f.message);

const EVERY_ROW = [
    ["GET", "/api/auth/session"],
    ["DELETE", "/api/auth/session"],
    ["GET", "/api/data/:slug/count"],
    ["GET", "/api/data/:slug"],
    ["GET", "/api/docs"],
    ["GET", "/api/swagger"],
    ["GET", "/api/auth/config"],
    // The personal-key routes, which the auth group mounts by hand, are
    // required the same way (`LISTED_ROUTES`).
    ["GET", "/api/auth/keys"],
    ["POST", "/api/auth/keys"],
    ["DELETE", "/api/auth/keys/:id"],
    // One router mounted at several paths is an endpoint at each of them. The
    // platform's own, `/api/admin/mcp`, is a known gap (`UNDOCUMENTED`).
    ["POST", "/mcp"],
    ["POST", "/api/admin/apps/mcp"]
];

test("endpoint index: a fully documented surface has nothing missing", () => {
    assert.deepEqual(missingIn(endpointFixture(EVERY_ROW)), []);
});

test("endpoint index: a second method on a documented path is still an endpoint of its own", () => {
    // The path is in the table, under GET. The DELETE on it is not — and the
    // completeness rule compared paths only, so it passed.
    const rows = EVERY_ROW.filter(([method, route]) => !(method === "DELETE" && route === "/api/auth/session"));
    assert.deepEqual(missingIn(endpointFixture(rows)), ["DELETE /api/auth/session is mounted and not in the index"]);
});

test("endpoint index: a route the scan cannot see is still required in the table", () => {
    // The hand-listed routes were only used to resolve documented rows, never checked for
    // completeness, so `GET /api/auth/config` was undocumented with the gate green.
    const rows = EVERY_ROW.filter(([, route]) => route !== "/api/docs");
    assert.deepEqual(missingIn(endpointFixture(rows)), ["GET /api/docs is mounted and not in the index"]);
});

/** The scan over a server of these files, with what it reads under `packages/server/src`. */
function scan(files) {
    const { routeSpecs, findings } = collectRoutes(fixtureRoot(Object.fromEntries(
        Object.entries(files).map(([file, source]) => [`packages/server/src/${file}`, source])
    )));
    return {
        routes: routeSpecs.map(spec => `${spec.method} ${spec.path}`).sort(),
        unread: findings.filter(f => f.kind === "unmapped" || f.kind === "unreadable").map(f => f.message)
    };
}

test("route scan: a table's own paths, nested ones and the operations they end in", () => {
    const { routes, unread } = scan({
        "api/rest/api-generator.ts": `
            this.router = new Hono();
            this.router.post("/_batch", handler);
            this.router.get(basePath, handler);
            this.router.post(\`\${basePath}/bulk\`, handler);
            this.router.post("/:parent/:parentId/:rest{.+}", async (c, next) => {
                if (parsed.id === "query") return this.listRows(c);
            });
            this.router.delete("/:parent/:parentId/:rest{.+}", handler);
            this.router.all("/:slug{.*}", notFound);
        `
    });
    assert.deepEqual(routes, [
        "DELETE /api/data/:parent/:parentId/*",
        "GET /api/data/:slug",
        "POST /api/data/:parent/:parentId/*",
        "POST /api/data/:parent/:parentId/*/query",
        "POST /api/data/:slug/bulk",
        "POST /api/data/_batch"
    ]);
    assert.deepEqual(unread, []);
});

test("route scan: a path kept in a constant is read where it is used, whatever its last part matches", () => {
    const generator = extra => ({
        "api/rest/api-generator.ts": `
            this.router = new Hono();
            this.router.get(basePath, handler);
            const NESTED = "/:parent/:parentId/:rest{(?:.|\\\\n|\\\\r)+}";
            this.router.post(NESTED, async (c, next) => {
                if (parsed.id === "query") return this.listRows(c);
            });
            this.router.patch(NESTED, handler);
            this.router.get("/_two/:id{[0-9]+}", handler);
            ${extra}
        `
    });
    const { routes, unread } = scan(generator(""));
    assert.deepEqual(routes, [
        "GET /api/data/:slug",
        "GET /api/data/_two/:id{[0-9]+}",
        "PATCH /api/data/:parent/:parentId/*",
        "POST /api/data/:parent/:parentId/*",
        "POST /api/data/:parent/:parentId/*/query"
    ]);
    assert.deepEqual(unread, []);

    // A new one is seen as a new one.
    assert.ok(scan(generator("this.router.put(NESTED, handler);")).routes.includes("PUT /api/data/:parent/:parentId/*"));
    // One name with two values is no path the scan can know.
    const twice = scan(generator("{ const NESTED = \"/elsewhere\"; this.router.put(NESTED, handler); }"));
    assert.equal(twice.unread.length, 3);
    assert.match(twice.unread[2], /registers `this\.router\.put\(NESTED, …\)`/);
});

test("route scan: a surface served again at its old path is listed there too", () => {
    const { routes } = scan({
        "cron/cron-routes.ts": "const router = new Hono();\nrouter.get(\"/\", handler);\nrouter.post(\"/:id/trigger\", handler);\n",
        "backend/create-backend.ts": "app.route(`${basePath}/cron`, deprecatedAlias(cronSurface, `${basePath}/admin/cron`));\n"
    });
    assert.deepEqual(routes, ["GET /api/admin/cron", "GET /api/cron", "POST /api/admin/cron/:id/trigger", "POST /api/cron/:id/trigger"]);
});

test("route scan: a hand-listed route goes when the code that registers it goes", () => {
    const boot = loop => ({ "boot/boot.ts": `const app = new Hono();\napp.get("/livez", handler);\n${loop}` });
    assert.deepEqual(scan(boot("for (const healthPath of paths) app.get(healthPath, handler);\n")).routes, ["GET /api/health", "GET /health", "GET /livez"]);
    assert.deepEqual(scan(boot("")).routes, ["GET /livez"]);
});

test("route scan: a route on a router handed in, or at a path in a variable, is a finding", () => {
    const { unread } = scan({
        "auth/new-routes.ts":
            "export function mountNewRoutes({ router }) {\n" +
            "    // router.get(\"/an-example\", handler);\n" +
            "    router.post(\"/new\", handler);\n" +
            "}\n",
        "boot/boot.ts": "const app = new Hono();\napp.get(\"/livez\", handler);\napp.get(somewhere, handler);\nconst kept = cache.get(key, fallback);\n"
    });
    assert.equal(unread.length, 2);
    assert.match(unread[0], /new-routes\.ts registers routes on `router`/);
    assert.match(unread[1], /boot\.ts registers `app\.get\(somewhere, …\)`/);
});

test("live routes: parameter names do not matter, a missing route does, either way", () => {
    const scanned = [
        { method: "GET", path: "/api/data/:slug/:id" },
        { method: "POST", path: "/api/data/:parent/:parentId/*" },
        { method: "POST", path: "/api/data/:parent/:parentId/*/query" },
        { method: "GET", path: "/api/gone" }
    ];
    const live = [
        { method: "ALL", path: "/api/*", handler: false },
        { method: "ALL", path: "/api/data/:slug{.*}", handler: true },
        { method: "GET", path: "/api/data/:table/:key", handler: true },
        { method: "POST", path: "/api/data/:parent/:parentId/:rest{(?:.|\\n|\\r)+}", handler: true },
        { method: "ALL", path: "/api/rpc/:name{(?:.|\\n)*}", handler: true },
        { method: "POST", path: "/api/new", handler: true },
        { method: "ALL", path: "/api/any", handler: true }
    ];
    const difference = compareRoutes(scanned, live);
    assert.deepEqual(difference, { unscanned: ["ALL /api/any", "POST /api/new"], unserved: ["GET /api/gone"] });
    assert.match(describeDifference(difference), /does not see[\s\S]*\+ POST \/api\/new[\s\S]*does not register:\n {4}- GET \/api\/gone/);
    assert.equal(describeDifference(compareRoutes(scanned.slice(0, 3), live.slice(0, 5))), "");
});
