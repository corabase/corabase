/**
 * The scanned HTTP routes against the ones a booted server registers.
 *
 * `contracts/surfaces/http.txt` is rendered from a source scan
 * (`collectRoutes`, docs-verify/check-endpoint-index.mjs), which needs no
 * database and sees a route whatever option it is behind. A scan is also blind
 * to a registration it does not understand, and has said so of nothing: for
 * that, `packages/server-postgres/test/surface-routes.test.ts` boots the server
 * with every surface on and hands `app.routes` to this script on stdin.
 *
 * Both directions count. A live route the scan misses is one whose removal no
 * gate would notice. A scanned route that is not live is a line that would
 * outlive the route, or a surface the test forgot to switch on.
 *
 *     node tooling/scripts/live-routes.mjs < routes.json
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { collectRoutes } from "./docs-verify/check-endpoint-index.mjs";

/**
 * @typedef {{ method: string, path: string, handler?: boolean }} Route
 * `handler` is false for middleware, which Hono lists as an `ALL` route too.
 */

/** A path with its parameter names dropped: what a router matches on. @param {string} route */
const shape = route => route.replace(/:\w+\{\.[*+]\}$/, "*").replace(/:\w+(?:\{[^}]*\})?/g, ":");

/** `all("/*")`: the answer of a surface that is off, or of a name nobody declared. @param {Route} route */
const isFallback = route => route.method === "ALL" && /(?:\/\*|\{\.[*+]\})$/.test(route.path);

/**
 * @param {Route[]} scanned
 * @param {Route[]} live
 * @returns {{ unscanned: string[], unserved: string[] }}
 */
export function compareRoutes(scanned, live) {
    const key = /** @param {Route} route */ route => `${route.method} ${shape(route.path)}`;
    const known = new Set(scanned.map(key));
    const served = new Set(live.map(key));
    const unscanned = live.filter(route => !known.has(key(route))
        && (route.method !== "ALL" || (route.handler !== false && !isFallback(route))));
    const unserved = scanned.filter(route => {
        if (served.has(key(route))) return false;
        // An operation named in the last segment of a nested path is matched by
        // the handler of the wildcard route, not by the router.
        const family = /^(.*\/\*)\/\w+$/.exec(route.path);
        return !family || !served.has(key({ method: route.method, path: family[1] }));
    });
    const list = /** @param {Route[]} routes */ routes => [...new Set(routes.map(route => `${route.method} ${route.path}`))].sort();
    return { unscanned: list(unscanned), unserved: list(unserved) };
}

/** @param {{ unscanned: string[], unserved: string[] }} difference @returns {string} empty when there is none */
export function describeDifference({ unscanned, unserved }) {
    const parts = [];
    if (unscanned.length) {
        parts.push(
            `✗ The server registers ${unscanned.length} route(s) the source scan does not see, so contracts/surfaces/http.txt does not hold them:\n` +
            unscanned.map(route => `    + ${route}`).join("\n") +
            "\n    Teach the scan where they are registered (MOUNTS or LISTED_ROUTES in tooling/scripts/docs-verify/check-endpoint-index.mjs), then run `pnpm write:surfaces`."
        );
    }
    if (unserved.length) {
        parts.push(
            `✗ The source scan lists ${unserved.length} route(s) the booted server does not register:\n` +
            unserved.map(route => `    - ${route}`).join("\n") +
            "\n    If a route was removed, clients that call it break: put it back. If it is behind an option, switch the option on in packages/server-postgres/test/surface-routes.test.ts."
        );
    }
    return parts.join("\n");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const { routeSpecs, findings } = collectRoutes();
    const live = JSON.parse(fs.readFileSync(0, "utf8"));
    if (!Array.isArray(live) || live.length === 0) {
        console.log("✗ The test handed over no routes, so it is checking nothing.");
        process.exit(1);
    }
    const problems = [...findings.map(finding => `✗ ${finding.message}`), describeDifference(compareRoutes(routeSpecs, live))].filter(Boolean);
    console.log(problems.length ? problems.join("\n") : `✓ ${routeSpecs.length} scanned routes are the ones the server registers`);
    process.exit(problems.length ? 1 : 0);
}
