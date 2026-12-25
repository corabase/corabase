/**
 * The surface stand with every option on that adds a route, for the tests that
 * ask something of *each* route the server mounts
 * (`surface-routes.test.ts`, `surface-access.test.ts`).
 */
import { generateKeyPairSync } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { col, defineView } from "@corabase/types";
import type { Hono } from "hono";
import { inspectRoutes } from "hono/dev";
import type { HonoEnv } from "../../../server/src/api/types";
import { surfaceStand, TABLES, type SurfaceStand } from "./surface-stand";

export interface LiveRoute {
    method: string;
    /** As the project spells it: `/api/data/books/:id`. */
    path: string;
    /** As every project's server does: `/api/data/:slug/:id`. */
    declared: { method: string; path: string };
    handler: boolean;
}

/** Materialized, for the one route only such a view has. */
const shelf = defineView("shelf", {
    query: "select id, title from books",
    columns: { id: col.integer().primaryKey(), title: col.text().notNull() },
    materialized: true
});

/** Every table a stand serves; `users` is the one a backend with no schema gets. */
const SLUGS = [...TABLES, shelf].map(table => table.name).concat("users").join("|");

/** The names this project chose, as the parameters they are to every project. */
function asDeclared(method: string, route: string): LiveRoute["declared"] {
    if (/^\/api\/functions\/greet(\/|$)/.test(route)) return { method: "ALL", path: "/api/functions/:name/*" };
    return { method, path: route.replace(new RegExp(`^(/api/data)/(?:${SLUGS})(?=/|$)`), "$1/:slug").replace(/^(\/api\/auth(?:\/link)?)\/google(?=\/|$)/, "$1/:provider") };
}

export const routesOf = (app: Hono<HonoEnv>): LiveRoute[] => inspectRoutes(app).map(({ method, path: at, isMiddleware }) =>
    ({ method, path: at, declared: asDeclared(method, at), handler: !isMiddleware }));

/** @param directory An empty directory to keep the project's schema files in. */
export function everySurface(directory: string): Promise<SurfaceStand> {
    const schemaDir = path.join(directory, "backend", "schema");
    fs.mkdirSync(schemaDir, { recursive: true });
    const platformKey = generateKeyPairSync("ec", { namedCurve: "P-256" }).publicKey.export({ type: "spki", format: "pem" }).toString();
    return surfaceStand({
        // The hosting platform's sign-in door and MCP endpoint.
        env: { CORABASE_PLATFORM_TOKEN_KEY: platformKey, CORABASE_PLATFORM_TOKEN_AUDIENCE: "surface" },
        auth: { google: { clientId: "surface" } },
        // The schema editor and live schema editing.
        config: { schemaDir, tables: [...TABLES, shelf] }
    });
}
