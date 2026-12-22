/**
 * The review function: propose, list, approve and reject staged changes.
 *
 * Registered as a custom function, so it sits behind the functions router's
 * own authentication: every request arrives with its caller resolved and a
 * driver scoped to that caller. A key reaches it with `data:stage` on some
 * table, or with `functions:invoke` (or `functions:invoke:<name>`), and
 * proposes only with `data:stage` or the write scope on the table it names.
 *
 * @module
 */

import type { Context, Hono } from "hono";
import {
    ApiError,
    corabase,
    defineFunction,
    getApiKey,
    getScopes,
    getUser,
    requireDriver,
    type HonoEnv
} from "@corabase/server/functions";
import { STAGE_SCOPE } from "../config/access";
import type { ReviewConfig } from "../config/types";
import { createReviewService, type ReviewCaller, type RowReader } from "./service";
import { createStagedChangeStore, isStagedChangeId, type SqlExecutor } from "./store";

const DEFAULT_PAGE = 50;
/** The most changes one page of the queue holds. */
export const MAX_PAGE = 100;
const MAX_BATCH = 100;

/** Options for {@link reviewFunction}. @group Review */
export interface ReviewFunctionOptions {
    /**
     * How statements reach the owner connection. Defaults to `corabase.sql` of
     * the backend serving the request; pass one to run the store elsewhere,
     * or in a test.
     */
    sql?: SqlExecutor;
    /**
     * How the server reads the rows changes are compared with. Defaults to
     * `corabase.dataAsAdmin` of the backend serving the request.
     */
    rows?: RowReader;
}

/** Options for `reviewTools()`. @group Review */
export interface ReviewToolsOptions extends ReviewFunctionOptions {
    /**
     * Where the admin panel is, as an absolute URL with its path
     * (`https://example.com/admin`): the queue an assistant's app shows is
     * read-only, and links there to decide. Defaults to `FRONTEND_URL`, the
     * base of the links this backend emails. With neither, no link is shown.
     */
    panelUrl?: string;
}

type ReviewContext = Context<HonoEnv>;

/** The owner connection of the backend serving the request. */
export const backendSql: SqlExecutor = (query, params) => corabase.sql(query, params ? { params } : undefined);

/** The rows of the backend serving the request, read as its service identity. */
export const backendRows: RowReader = {
    one: (slug, id, include) => corabase.dataAsAdmin.table(slug).findById(id, { include }),
    many: async (slug, primaryKey, ids, include) =>
        (await corabase.dataAsAdmin.table(slug).find({ where: { [primaryKey]: ["in", ids] }, limit: ids.length, include })).data
};

/** A body as an object, or a 400. */
async function jsonBody(c: ReviewContext): Promise<Record<string, unknown>> {
    const raw = await c.req.text();
    if (!raw.trim()) return {};
    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch {
        throw new ApiError(400, "BAD_REQUEST", "Invalid JSON body");
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        throw new ApiError(400, "BAD_REQUEST", "The request body must be a JSON object.");
    }
    return Object.fromEntries(Object.entries(parsed));
}

/** A bounded non-negative integer from a query parameter. */
function pageNumber(value: string | undefined, fallback: number, max: number): number {
    const parsed = value === undefined ? NaN : Number.parseInt(value, 10);
    if (!Number.isFinite(parsed) || parsed < 0) return fallback;
    return Math.min(parsed, max);
}

/** The caller the functions router resolved, or a 401. */
function callerOf(c: ReviewContext): ReviewCaller {
    const user = getUser(c);
    if (!user) throw new ApiError(401, "UNAUTHORIZED", "Authentication required");
    const apiKey = getApiKey(c);
    const claims = user.claims;
    return {
        uid: user.uid,
        roles: user.roles,
        scopes: getScopes(c),
        claims: typeof claims === "object" && claims !== null ? Object.fromEntries(Object.entries(claims)) : {},
        actor: apiKey
            ? { type: "api_key", id: apiKey.id, label: `${apiKey.key_prefix}… · ${apiKey.name}` }
            : { type: "user", id: user.uid, label: user.email || user.uid },
        ids: apiKey ? [user.uid, apiKey.id] : [user.uid],
        automated: apiKey !== undefined,
        driver: requireDriver(c),
        tables: c.get("services")?.tables(),
        provision: c.get("services")?.provision
    };
}

/**
 * The review function, ready to register.
 *
 * @example
 * ```ts
 * // functions/review.ts
 * import { reviewFunction } from "@corabase/plugin-review/server";
 * import { review } from "../review";
 *
 * export default reviewFunction(review);
 * ```
 *
 * Routes, under `/api/functions/review`:
 *
 * - `POST /changes` — propose a change (`StageChangeRequest`). Nothing in the
 *   table moves.
 * - `GET /changes?collection=&status=&limit=&offset=` — the changes the caller
 *   reviews, and the caller's own proposals.
 * - `GET /changes/count?collection=&status=` — how many of those there are.
 * - `POST /changes/:id/approve`, `POST /changes/:id/reject` — decide one,
 *   with an optional `{ note }`.
 * - `POST /changes/batch` — decide several (`StagedChangeBatchRequest`); an
 *   approval applies every change in one transaction or none of them.
 *
 * @group Review
 */
export function reviewFunction(config: ReviewConfig, options: ReviewFunctionOptions = {}): Hono<HonoEnv> {
    const service = createReviewService(config, createStagedChangeStore(options.sql ?? backendSql), options.rows ?? backendRows);

    return defineFunction((app) => {
        app.post("/changes", async (c) => {
            const caller = callerOf(c);
            const { collection, operation, recordId, data, reason } = await jsonBody(c);
            return c.json({ data: await service.propose(caller, { collection, operation, recordId, data, reason }) }, 201);
        });

        app.get("/changes/count", async (c) => c.json({
            count: await service.count(callerOf(c), { collection: c.req.query("collection"), status: c.req.query("status") })
        }));

        app.get("/changes", async (c) => c.json(await service.list(callerOf(c), {
            collection: c.req.query("collection"),
            status: c.req.query("status"),
            limit: pageNumber(c.req.query("limit"), DEFAULT_PAGE, MAX_PAGE),
            offset: pageNumber(c.req.query("offset"), 0, Number.MAX_SAFE_INTEGER)
        })));

        app.post("/changes/batch", async (c) => {
            const caller = callerOf(c);
            const { action, ids, note } = await jsonBody(c);
            if (action !== "approve" && action !== "reject") {
                throw new ApiError(400, "BAD_REQUEST", "`action` is \"approve\" or \"reject\".");
            }
            if (!Array.isArray(ids) || ids.length === 0 || !ids.every(isStagedChangeId)) {
                throw new ApiError(400, "BAD_REQUEST", "`ids` is a non-empty array of staged change ids.");
            }
            if (ids.length > MAX_BATCH) {
                throw new ApiError(400, "BATCH_TOO_LARGE", `At most ${MAX_BATCH} changes in one batch; this one has ${ids.length}.`);
            }
            const unique = [...new Set(ids.map(id => id.toLowerCase()))];
            return c.json({ data: await service.decide(caller, unique, action, note) });
        });

        for (const action of ["approve", "reject"] as const) {
            app.post(`/changes/:id/${action}`, async (c) => {
                const caller = callerOf(c);
                const id = c.req.param("id");
                if (!isStagedChangeId(id)) throw new ApiError(404, "NOT_FOUND", `No staged change ${id}.`);
                const { note } = await jsonBody(c);
                const [change] = await service.decide(caller, [id.toLowerCase()], action, note);
                return c.json({ data: change });
            });
        }
        // A key that may only propose reaches this function and no other one.
        // Which table it may propose to is the service's to check.
    }, { admitScopes: [STAGE_SCOPE] });
}
