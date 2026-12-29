import { randomUUID } from "node:crypto";
import { Hono, type Context } from "hono";
import {
    ADMIN_ROLE,
    ADMIN_SCOPES,
    isAdminScope,
    isDataPlaneScope,
    parseScope,
    scopesBeyond,
    summarizeRoles,
    validateScopes,
    type AccessModel,
    type SQLAdmin
} from "@corabase/types";
import { ApiError, errorHandler } from "../api/errors";
import type { HonoEnv } from "../api/types";
import { getScopes, hasScope } from "../functions/context";
import { scopeMissing } from "../functions/guards";
import { WITHHELD, withheldHeaders, withheldUrl } from "./withheld";
import type { CronScheduler } from "../cron/cron-scheduler";
import { validateCronExpression } from "../cron/cron-scheduler";
import { createOutboundPost, type OutboundResponse } from "../services/outbound-post";
import { isMissingTable, notifySchemaChanged } from "./catalog-ddl";

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);

// ─── Zero-code Roles (`cora.roles`) ───────────────────────────────────────

export interface StoredRole {
    name: string;
    description: string | null;
    scopes: string[];
    isDefault: boolean;
    assignable: boolean;
    createdAt: string;
    updatedAt: string;
}

export interface RoleInput {
    name: string;
    description?: string | null;
    scopes?: string[];
    isDefault?: boolean;
    assignable?: boolean;
}

const ROLE_NAME_RE = /^[a-zA-Z_][a-zA-Z0-9_-]{0,62}$/;

function rowToRole(row: Record<string, unknown>): StoredRole | null {
    if (typeof row.name !== "string") return null;
    return {
        name: row.name,
        description: typeof row.description === "string" ? row.description : null,
        scopes: Array.isArray(row.scopes) ? row.scopes.filter((s): s is string => typeof s === "string") : [],
        isDefault: row.is_default === true,
        assignable: row.assignable !== false,
        createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at ?? ""),
        updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : String(row.updated_at ?? "")
    };
}

export interface RolesStore {
    list(): Promise<StoredRole[]>;
    upsert(input: RoleInput): Promise<StoredRole>;
    remove(name: string): Promise<boolean>;
}

export function createRolesStore(admin: SQLAdmin): RolesStore {
    const list = async (): Promise<StoredRole[]> => {
        try {
            const rows = await admin.executeSql(
                `SELECT name, description, scopes, is_default, assignable, created_at, updated_at
                   FROM "cora"."roles"
                  ORDER BY name ASC`
            );
            const roles: StoredRole[] = [];
            for (const row of rows) {
                const parsed = rowToRole(row);
                if (parsed) roles.push(parsed);
            }
            return roles;
        } catch (err) {
            if (isMissingTable(err)) return [];
            throw err;
        }
    };

    const upsert = async (input: RoleInput): Promise<StoredRole> => {
        const name = typeof input.name === "string" ? input.name.trim() : "";
        if (!ROLE_NAME_RE.test(name)) {
            throw ApiError.badRequest(`Role name "${name}" must match ${ROLE_NAME_RE.source}.`, "INVALID_INPUT");
        }
        const scopes = Array.isArray(input.scopes)
            ? [...new Set(input.scopes.filter((s): s is string => typeof s === "string" && s.trim() !== "").map(s => s.trim()))]
            : [];
        const description = typeof input.description === "string" ? input.description : null;
        const isDefault = input.isDefault === true;
        const assignable = input.assignable !== false;

        if (isDefault) {
            const adminScopes = name === ADMIN_ROLE
                ? ["every scope"]
                : scopes.filter(scope => isAdminScope(parseScope(scope)?.scope ?? ""));
            if (adminScopes.length > 0) {
                throw ApiError.badRequest(
                    `Role "${name}" cannot be the default signup role because it grants admin-plane scopes (${adminScopes.join(", ")}).`,
                    "INVALID_INPUT"
                );
            }
            await admin.executeSql(`UPDATE "cora"."roles" SET is_default = false WHERE is_default = true AND name <> $1`, { params: [name] });
        }

        const rows = await admin.executeSql(
            `INSERT INTO "cora"."roles" (name, description, scopes, is_default, assignable)
             VALUES ($1, $2, $3::text[], $4, $5)
             ON CONFLICT (name) DO UPDATE SET
                 description = EXCLUDED.description,
                 scopes = EXCLUDED.scopes,
                 is_default = EXCLUDED.is_default,
                 assignable = EXCLUDED.assignable,
                 updated_at = NOW()
             RETURNING name, description, scopes, is_default, assignable, created_at, updated_at`,
            { params: [name, description, scopes, isDefault, assignable] }
        );
        const role = rows[0] ? rowToRole(rows[0]) : null;
        if (!role) throw new ApiError(500, "INTERNAL_ERROR", "Failed to save role.");
        await notifySchemaChanged(admin, "role_updated");
        return role;
    };

    const remove = async (name: string): Promise<boolean> => {
        if (name === "admin") {
            throw ApiError.badRequest("The built-in \"admin\" role cannot be deleted.", "INVALID_INPUT");
        }
        const rows = await admin.executeSql(`DELETE FROM "cora"."roles" WHERE name = $1 RETURNING name`, { params: [name] });
        const deleted = rows.length > 0;
        if (deleted) await notifySchemaChanged(admin, "role_deleted");
        return deleted;
    };

    return { list, upsert, remove };
}

export function createRolesAdminRoutes(
    store: RolesStore,
    options?: {
        onChanged?: () => Promise<void> | void;
        getAccessModel?: () => AccessModel;
        /**
         * The roles and scopes declared in code (`auth.roles`, `auth.scopes`):
         * a declared role is read-only here, and a role made here may list
         * only scopes that exist.
         */
        getCodeModel?: () => AccessModel;
        codeDefaultRole?: string;
    }
): Hono<HonoEnv> {
    const rolesRouter = new Hono<HonoEnv>();
    rolesRouter.onError(errorHandler);

    /**
     * Who may define a role, and what a role may hold. A role's scopes are
     * what everyone who holds it gets, so defining one is granting them:
     *
     * - a role declared in code is read-only — it changes in backend/schema;
     * - every scope exists (an admin-plane scope, or an app scope the code
     *   declares), and none is a data-plane scope, which every signed-in
     *   person holds already — the rules a declared role is held to;
     * - the caller holds every scope the role grants, before and after the
     *   change: `users:write` lets a support role manage accounts, not mint
     *   itself `database:write` by editing a role it holds.
     */
    const assertMayDefineRole = (
        c: Context<HonoEnv>,
        name: string,
        scopes: readonly string[],
        current?: StoredRole,
        deleting = false
    ): void => {
        const code = options?.getCodeModel?.();
        if (name === ADMIN_ROLE && !deleting) {
            throw ApiError.badRequest("The \"admin\" role is built in: it holds every scope, and cannot be defined here.", "INVALID_INPUT");
        }
        // Deleting a row a declaration shadows only clears it away.
        if (!deleting && code && Object.prototype.hasOwnProperty.call(code.roles, name)) {
            throw ApiError.badRequest(
                `Role "${name}" is declared in code (auth.roles on the users table), so it is read-only here. ` +
                    "Change it in backend/schema.",
                "INVALID_INPUT"
            );
        }
        const dataPlane = scopes.filter(scope => isDataPlaneScope(parseScope(scope)?.scope ?? ""));
        if (dataPlane.length > 0) {
            throw ApiError.badRequest(
                `Role "${name}" lists ${dataPlane.join(", ")}. Every signed-in person already holds the data plane; ` +
                    "what they may do with rows is each table's `rls`. List admin-plane and app scopes only.",
                "INVALID_INPUT"
            );
        }
        const problems = validateScopes(scopes, code);
        if (problems.length > 0) {
            const appScopes = Object.keys(code?.scopes ?? {});
            throw ApiError.badRequest(
                `Role "${name}" lists ${problems.map(p => `"${p.scope}" (${p.reason})`).join(", ")}. ` +
                    `A role's scopes are ${[...ADMIN_SCOPES, ...appScopes].join(", ")}; an app scope is declared in auth.scopes on the users table.`,
                "INVALID_INPUT",
                { problems }
            );
        }
        const beyond = scopesBeyond([...new Set([...scopes, ...(current?.scopes ?? [])])], getScopes(c) ?? []);
        if (beyond.length > 0) {
            throw new ApiError(403, "ROLE_EXCEEDS_CALLER",
                `Role "${name}" ${current ? "holds or would hold" : "would hold"} ${beyond.join(", ")}, which you do not, so you cannot define it.`,
                { beyond });
        }
    };
    const storedRole = async (name: string): Promise<StoredRole | undefined> =>
        (await store.list()).find(role => role.name === name);
    const bodyScopes = (body: Record<string, unknown>): string[] =>
        Array.isArray(body.scopes) ? body.scopes.filter((s): s is string => typeof s === "string") : [];

    rolesRouter.get("/", async (c) => {
        const stored = await store.list();
        const storedByName = new Map(stored.map(r => [r.name, r]));
        const model = options?.getAccessModel?.();
        if (!model) {
            return c.json({
                roles: stored.map(r => ({
                    id: r.name,
                    ...r,
                    source: "database" as const
                }))
            });
        }
        const summaries = summarizeRoles(model);
        const code = options?.getCodeModel?.();
        const roles = summaries.map(summary => {
            const declared = summary.id !== ADMIN_ROLE && code !== undefined && Object.prototype.hasOwnProperty.call(code.roles, summary.id);
            // A declared role is the declaration's, whatever row shares its name.
            const dbRole = declared ? undefined : storedByName.get(summary.id);
            const source = summary.id === ADMIN_ROLE
                ? ("built-in" as const)
                : dbRole
                    ? ("database" as const)
                    : ("code" as const);
            return {
                ...summary,
                name: summary.id,
                label: summary.name,
                description: dbRole?.description ?? summary.description ?? null,
                scopes: dbRole ? dbRole.scopes : summary.scopes,
                isDefault: dbRole ? dbRole.isDefault : (options?.codeDefaultRole === summary.id),
                assignable: dbRole ? dbRole.assignable : true,
                source,
                ...(dbRole ? { createdAt: dbRole.createdAt, updatedAt: dbRole.updatedAt } : {})
            };
        });
        return c.json({ roles });
    });

    rolesRouter.post("/", async (c) => {
        const body: unknown = await c.req.json().catch(() => undefined);
        if (!isRecord(body)) throw ApiError.badRequest("Expected a JSON role object.", "INVALID_INPUT");
        const name = typeof body.name === "string" ? body.name.trim() : "";
        assertMayDefineRole(c, name, bodyScopes(body), await storedRole(name));
        const role = await store.upsert({
            name,
            description: typeof body.description === "string" ? body.description : null,
            scopes: bodyScopes(body),
            isDefault: body.isDefault === true,
            assignable: body.assignable !== false
        });
        await options?.onChanged?.();
        return c.json({ role }, 201);
    });

    rolesRouter.put("/:name", async (c) => {
        const name = c.req.param("name");
        const body: unknown = await c.req.json().catch(() => undefined);
        if (!isRecord(body)) throw ApiError.badRequest("Expected a JSON role object.", "INVALID_INPUT");
        assertMayDefineRole(c, name, bodyScopes(body), await storedRole(name));
        const role = await store.upsert({
            name,
            description: typeof body.description === "string" ? body.description : null,
            scopes: bodyScopes(body),
            isDefault: body.isDefault === true,
            assignable: body.assignable !== false
        });
        await options?.onChanged?.();
        return c.json({ role });
    });

    rolesRouter.delete("/:name", async (c) => {
        const name = c.req.param("name");
        const current = await storedRole(name);
        if (current) assertMayDefineRole(c, name, [], current, true);
        const deleted = await store.remove(name);
        if (!deleted) throw ApiError.notFound(`Role "${name}" not found.`);
        await options?.onChanged?.();
        return c.json({ deleted: true, name });
    });

    return rolesRouter;
}

// ─── Zero-code Scheduled Cron Jobs (`cora.cron_jobs`) ─────────────────────

export type CronJobConfig =
    | { kind: "http"; url: string; headers?: Record<string, string>; body?: string; timeoutMs?: number }
    | { kind: "sql"; sql: string };

export interface StoredCronJob {
    id: string;
    name: string;
    schedule: string;
    timezone: string;
    kind: "http" | "sql";
    config: CronJobConfig;
    enabled: boolean;
    createdAt: string;
    updatedAt: string;
}

export interface StoredCronJobInput {
    name: string;
    schedule: string;
    timezone?: string;
    kind: "http" | "sql";
    config: Record<string, unknown>;
    enabled?: boolean;
}

const CRON_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const DB_CRON_ID_PREFIX = "db:";

function parseCronConfig(kind: "http" | "sql", raw: unknown): CronJobConfig {
    if (!isRecord(raw)) {
        throw ApiError.badRequest("`config` must be a JSON object.", "INVALID_INPUT");
    }
    if (kind === "sql") {
        const query = typeof raw.sql === "string" ? raw.sql.trim() : "";
        if (!query) throw ApiError.badRequest("SQL cron job requires a non-empty `config.sql`.", "INVALID_INPUT");
        return { kind: "sql", sql: query };
    }
    const url = typeof raw.url === "string" ? raw.url.trim() : "";
    let parsed: URL;
    try {
        parsed = new URL(url);
    } catch {
        throw ApiError.badRequest("HTTP cron job requires a valid http:// or https:// `config.url`.", "INVALID_INPUT");
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        throw ApiError.badRequest("HTTP cron job `config.url` must use http:// or https://.", "INVALID_INPUT");
    }
    const headers: Record<string, string> = {};
    if (isRecord(raw.headers)) {
        for (const [k, v] of Object.entries(raw.headers)) {
            if (typeof v === "string") headers[k] = v;
        }
    }
    const timeoutMs = typeof raw.timeoutMs === "number" && Number.isFinite(raw.timeoutMs) && raw.timeoutMs > 0
        ? Math.min(Math.trunc(raw.timeoutMs), 60_000)
        : undefined;
    return {
        kind: "http",
        url,
        ...(Object.keys(headers).length > 0 ? { headers } : {}),
        ...(typeof raw.body === "string" ? { body: raw.body } : {}),
        ...(timeoutMs !== undefined ? { timeoutMs } : {})
    };
}

function rowToCronJob(row: Record<string, unknown>): StoredCronJob | null {
    if (
        typeof row.id !== "string" ||
        typeof row.name !== "string" ||
        typeof row.schedule !== "string" ||
        (row.kind !== "http" && row.kind !== "sql")
    ) {
        return null;
    }
    let config: CronJobConfig;
    try {
        config = parseCronConfig(row.kind, row.config);
    } catch {
        return null;
    }
    return {
        id: row.id,
        name: row.name,
        schedule: row.schedule,
        timezone: typeof row.timezone === "string" && row.timezone.trim() !== "" ? row.timezone.trim() : "UTC",
        kind: row.kind,
        config,
        enabled: row.enabled !== false,
        createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at ?? ""),
        updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : String(row.updated_at ?? "")
    };
}

export interface CronJobsStore {
    list(): Promise<StoredCronJob[]>;
    create(input: StoredCronJobInput): Promise<StoredCronJob>;
    update(id: string, patch: Partial<StoredCronJobInput>): Promise<StoredCronJob>;
    remove(id: string): Promise<boolean>;
    syncToScheduler(scheduler: CronScheduler): Promise<void>;
}

const JOB_COLUMNS = "id, name, schedule, timezone, kind, config, enabled, created_at, updated_at";

/** The longest an HTTP job may go on answering after its status is in. */
const MAX_ANSWER_MS = 60 * 60_000;

/**
 * Read an answer nobody wants to its end, without holding the run: its status
 * was the outcome. Unread, it kept its connection open for good; cancelled, it
 * cut off a job that sends its headers first and works while it streams. One
 * that never ends is let go after {@link MAX_ANSWER_MS}.
 */
function discardBody(response: OutboundResponse): void {
    response.body?.pipeTo(new WritableStream(), { signal: AbortSignal.timeout(MAX_ANSWER_MS) }).catch(() => undefined);
}

/** The id the scheduler, and the job's shared state, know a database job by. */
const schedulerIdOf = (name: string): string => `${DB_CRON_ID_PREFIX}${name}`;

/** A job's row, and the pause or resume the job list left over it, if any. */
interface CronJobRow {
    job: StoredCronJob;
    override: boolean | null;
}

/**
 * A job has one enabled state and two doors to it: its row here, and the
 * override in `cora.cron_job_state` that the scheduler's own routes write to
 * pause or resume any job. The override is what the scheduler obeys, so a write
 * here that decides `enabled` clears it in the same statement — otherwise the
 * switch in Database jobs did nothing — and a listing shows the state the job
 * is really in.
 *
 * `sharedState: false` is a backend with `cronPersistence` off, whose scheduler
 * keeps the override in its own memory and never reads the table.
 */
export function createCronJobsStore(admin: SQLAdmin, options: { sharedState?: boolean } = {}): CronJobsStore {
    const outboundPost = createOutboundPost();
    const sharedState = options.sharedState !== false;
    /** What the scheduler holds: each job's id, and the definition it was registered from. */
    const synced = new Map<string, string>();
    let boundScheduler: CronScheduler | undefined;

    const listRows = async (): Promise<CronJobRow[]> => {
        const read = (withState: boolean) => admin.executeSql(withState
            ? `SELECT ${JOB_COLUMNS.split(", ").map(column => `j.${column}`).join(", ")}, s.enabled AS override
                   FROM "cora"."cron_jobs" AS j
                   LEFT JOIN "cora"."cron_job_state" AS s ON s.job_id = '${DB_CRON_ID_PREFIX}' || j.name
                  ORDER BY j.name ASC`
            : `SELECT ${JOB_COLUMNS}
                   FROM "cora"."cron_jobs"
                  ORDER BY name ASC`);
        try {
            const rows = await read(sharedState).catch((err: unknown) => {
                if (sharedState && isMissingTable(err)) return read(false);
                throw err;
            });
            const jobs: CronJobRow[] = [];
            for (const row of rows) {
                const job = rowToCronJob(row);
                if (job) jobs.push({ job, override: typeof row.override === "boolean" ? row.override : null });
            }
            return jobs;
        } catch (err) {
            if (isMissingTable(err)) return [];
            throw err;
        }
    };

    const list = async (): Promise<StoredCronJob[]> =>
        (await listRows()).map(({ job, override }) => ({ ...job, enabled: override ?? job.enabled }));

    /**
     * Run a write on `cora.cron_jobs`, clearing the overrides of `jobNames`
     * with it: one statement, so no process ever reads one without the other,
     * and a refused write clears nothing.
     */
    const write = async (sql: string, params: unknown[], jobNames: readonly string[]): Promise<Record<string, unknown>[]> => {
        if (!sharedState || jobNames.length === 0) return admin.executeSql(sql, { params });
        try {
            return await admin.executeSql(
                `WITH job AS (${sql}),
                      cleared AS (
                          UPDATE "cora"."cron_job_state"
                             SET enabled = NULL, updated_at = now(), updated_by = NULL
                           WHERE job_id = ANY($${params.length + 1}::text[]) AND enabled IS NOT NULL
                      )
                 SELECT * FROM job`,
                { params: [...params, jobNames.map(schedulerIdOf)] }
            );
        } catch (err) {
            // No state table, so no override either. A missing `cron_jobs`
            // fails again here, with its own error.
            if (isMissingTable(err)) return admin.executeSql(sql, { params });
            throw err;
        }
    };

    /** Bring this process's scheduler in step with a write that decided `jobNames`' enabled state. */
    const applyWrite = async (jobNames: readonly string[]): Promise<void> => {
        if (!boundScheduler) return;
        await syncToScheduler(boundScheduler);
        // The copy of the override in the scheduler's memory: the only one
        // there is without shared state.
        for (const name of jobNames) boundScheduler.setJobEnabled(schedulerIdOf(name), null);
    };

    const syncToScheduler = async (scheduler: CronScheduler): Promise<void> => {
        if (boundScheduler !== scheduler) synced.clear();
        boundScheduler = scheduler;
        // The row's own `enabled`, never the override: the scheduler reads that
        // itself, each time a slot comes due.
        const rows = await listRows();
        const nextIds = new Set<string>();
        // Only what changed. This runs on every change to the catalog — a
        // webhook, a role — and registering a job again re-arms its timer,
        // drops its recent runs and warns about a duplicate id.
        const changed = rows.filter(({ job }) => {
            const schedulerId = schedulerIdOf(job.name);
            nextIds.add(schedulerId);
            const definition = JSON.stringify([job.schedule, job.timezone, job.enabled, job.config]);
            if (synced.get(schedulerId) === definition) return false;
            synced.set(schedulerId, definition);
            return true;
        });
        const loaded = changed.map(({ job }) => {
            const schedulerId = schedulerIdOf(job.name);
            return {
                id: schedulerId,
                definition: {
                    name: job.name,
                    schedule: job.schedule,
                    timezone: job.timezone,
                    enabled: job.enabled,
                    description: job.kind === "sql" ? "Scheduled SQL job" : `Scheduled HTTP POST → ${job.config.kind === "http" ? job.config.url : ""}`,
                    handler: async () => {
                        if (job.config.kind === "sql") {
                            await admin.executeSql(job.config.sql);
                            return;
                        }
                        const controller = new AbortController();
                        const timeout = setTimeout(() => controller.abort(), job.config.timeoutMs ?? 15_000);
                        try {
                            const response = await outboundPost(job.config.url, {
                                headers: {
                                    "Content-Type": "application/json",
                                    ...(job.config.headers ?? {})
                                },
                                body: job.config.body ?? JSON.stringify({ job: job.name, timestamp: new Date().toISOString() }),
                                signal: controller.signal
                            });
                            // Only a 2xx is a success. A redirect is not
                            // followed — its target was never judged by the
                            // destination guard — so the job did not happen.
                            if (response.status < 200 || response.status >= 300) {
                                await response.body?.cancel().catch(() => undefined);
                                const location = response.status >= 300 && response.status < 400 ? response.header("location") : null;
                                throw new Error(
                                    `HTTP cron "${job.name}" failed with status ${response.status}` +
                                    (location ? ` (a redirect to ${location}, which is not followed)` : "")
                                );
                            }
                            discardBody(response);
                        } finally {
                            clearTimeout(timeout);
                        }
                    }
                }
            };
        });

        for (const oldId of [...synced.keys()]) {
            if (!nextIds.has(oldId)) {
                scheduler.unregisterJob(oldId);
                synced.delete(oldId);
            }
        }

        if (loaded.length > 0) {
            for (const { id } of loaded) scheduler.unregisterJob(id);
            scheduler.registerJobs(loaded);
        }
    };

    const validateInput = (input: StoredCronJobInput) => {
        const name = typeof input.name === "string" ? input.name.trim() : "";
        if (!CRON_NAME_RE.test(name)) {
            throw ApiError.badRequest(`Cron job name "${name}" must match ${CRON_NAME_RE.source}.`, "INVALID_INPUT");
        }
        const schedule = typeof input.schedule === "string" ? input.schedule.trim() : "";
        const scheduleCheck = validateCronExpression(schedule);
        if (!scheduleCheck.valid) {
            throw ApiError.badRequest(`Invalid cron schedule "${schedule}": ${scheduleCheck.reason}`, "INVALID_INPUT");
        }
        if (input.kind !== "http" && input.kind !== "sql") {
            throw ApiError.badRequest("`kind` must be \"http\" or \"sql\".", "INVALID_INPUT");
        }
        const config = parseCronConfig(input.kind, input.config);
        const timezone = typeof input.timezone === "string" && input.timezone.trim() !== "" ? input.timezone.trim() : "UTC";
        const enabled = input.enabled !== false;
        return { name, schedule, timezone, kind: input.kind, config, enabled };
    };

    const create = async (input: StoredCronJobInput): Promise<StoredCronJob> => {
        const valid = validateInput(input);
        const id = randomUUID();
        // An earlier job of this name may have left its pause behind.
        const rows = await write(
            `INSERT INTO "cora"."cron_jobs" (id, name, schedule, timezone, kind, config, enabled)
             VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)
             RETURNING ${JOB_COLUMNS}`,
            [id, valid.name, valid.schedule, valid.timezone, valid.kind, JSON.stringify(valid.config), valid.enabled],
            [valid.name]
        );
        const created = rows[0] ? rowToCronJob(rows[0]) : null;
        if (!created) throw new ApiError(500, "INTERNAL_ERROR", "Failed to create cron job.");
        await applyWrite([created.name]);
        await notifySchemaChanged(admin, "cron_job_created");
        return created;
    };

    const update = async (id: string, patch: Partial<StoredCronJobInput>): Promise<StoredCronJob> => {
        const current = (await listRows()).find(({ job }) => job.id === id);
        if (!current) throw ApiError.notFound(`Cron job "${id}" not found.`);
        const { job: existing, override } = current;
        // The override goes by the job's name, so a rename carries the state it
        // gave the job over to the row.
        const renamed = patch.name !== undefined && patch.name.trim() !== existing.name;
        const decidesEnabled = patch.enabled !== undefined || renamed;
        const valid = validateInput({
            name: patch.name ?? existing.name,
            schedule: patch.schedule ?? existing.schedule,
            timezone: patch.timezone ?? existing.timezone,
            kind: patch.kind ?? existing.kind,
            config: patch.config ?? existing.config,
            enabled: patch.enabled ?? (renamed ? override : null) ?? existing.enabled
        });
        const decided = decidesEnabled ? [existing.name, valid.name] : [];
        const rows = await write(
            `UPDATE "cora"."cron_jobs"
                SET name = $2,
                    schedule = $3,
                    timezone = $4,
                    kind = $5,
                    config = $6::jsonb,
                    enabled = $7,
                    updated_at = NOW()
              WHERE id = $1
             RETURNING ${JOB_COLUMNS}`,
            [id, valid.name, valid.schedule, valid.timezone, valid.kind, JSON.stringify(valid.config), valid.enabled],
            decided
        );
        const updated = rows[0] ? rowToCronJob(rows[0]) : null;
        if (!updated) throw ApiError.notFound(`Cron job "${id}" not found.`);
        await applyWrite(decided);
        await notifySchemaChanged(admin, "cron_job_updated");
        return decidesEnabled ? updated : { ...updated, enabled: override ?? updated.enabled };
    };

    const remove = async (id: string): Promise<boolean> => {
        const name = (await listRows()).find(({ job }) => job.id === id)?.job.name;
        const rows = await write(
            "DELETE FROM \"cora\".\"cron_jobs\" WHERE id = $1 RETURNING id",
            [id],
            name === undefined ? [] : [name]
        );
        const deleted = rows.length > 0;
        if (deleted) {
            await applyWrite([]);
            await notifySchemaChanged(admin, "cron_job_deleted");
        }
        return deleted;
    };

    return { list, create, update, remove, syncToScheduler };
}

/**
 * A SQL job runs its statement as the server's own database connection, past
 * every policy — the SQL console's power, on a schedule. So writing one takes
 * the SQL console's scope, `database:write`, not just `cron:write`: a key
 * minted to pause and trigger jobs must not be able to schedule a `DROP`.
 */
const SQL_JOB_SCOPE = "database:write";

function requireSqlJobScope(c: Context<HonoEnv>): void {
    if (!hasScope(c, SQL_JOB_SCOPE)) throw scopeMissing(c, SQL_JOB_SCOPE);
}

/**
 * A job as this caller may see it: what it runs is for whoever may change it.
 * A statement can hold a customer's address or a key, and a request its
 * `Authorization` header.
 */
function jobFor(c: Context<HonoEnv>, job: StoredCronJob): StoredCronJob {
    const { config } = job;
    if (hasScope(c, config.kind === "sql" ? SQL_JOB_SCOPE : "cron:write")) return job;
    if (config.kind === "sql") return { ...job, config: { kind: "sql", sql: WITHHELD } };
    return {
        ...job,
        config: {
            ...config,
            url: withheldUrl(config.url),
            ...(config.headers ? { headers: withheldHeaders(config.headers) } : {}),
            ...(config.body === undefined ? {} : { body: WITHHELD })
        }
    };
}

export function createCronJobsAdminRoutes(store: CronJobsStore): Hono<HonoEnv> {
    const cronJobsRouter = new Hono<HonoEnv>();
    cronJobsRouter.onError(errorHandler);

    cronJobsRouter.get("/", async (c) => {
        const jobs = await store.list();
        return c.json({ jobs: jobs.map(job => jobFor(c, job)) });
    });

    cronJobsRouter.post("/", async (c) => {
        const body: unknown = await c.req.json().catch(() => undefined);
        if (!isRecord(body)) throw ApiError.badRequest("Expected a JSON cron job definition.", "INVALID_INPUT");
        if (body.kind !== "sql" && body.kind !== "http") {
            throw ApiError.badRequest(`Cron job kind must be "http" or "sql".`, "INVALID_INPUT");
        }
        if (body.kind === "sql") requireSqlJobScope(c);
        const job = await store.create({
            name: typeof body.name === "string" ? body.name : "",
            schedule: typeof body.schedule === "string" ? body.schedule : "",
            timezone: typeof body.timezone === "string" ? body.timezone : undefined,
            kind: body.kind,
            config: isRecord(body.config) ? body.config : {},
            enabled: typeof body.enabled === "boolean" ? body.enabled : undefined
        });
        return c.json({ job }, 201);
    });

    cronJobsRouter.patch("/:id", async (c) => {
        const id = c.req.param("id");
        const body: unknown = await c.req.json().catch(() => undefined);
        if (!isRecord(body)) throw ApiError.badRequest("Expected a JSON patch object.", "INVALID_INPUT");
        // Any change to a SQL job — or turning a job into one — is a change to
        // what SQL runs, and when.
        const existing = (await store.list()).find(job => job.id === id);
        if (body.kind === "sql" || existing?.kind === "sql") requireSqlJobScope(c);
        const job = await store.update(id, {
            ...(typeof body.name === "string" ? { name: body.name } : {}),
            ...(typeof body.schedule === "string" ? { schedule: body.schedule } : {}),
            ...(typeof body.timezone === "string" ? { timezone: body.timezone } : {}),
            ...(body.kind === "sql" || body.kind === "http" ? { kind: body.kind } : {}),
            ...(isRecord(body.config) ? { config: body.config } : {}),
            ...(typeof body.enabled === "boolean" ? { enabled: body.enabled } : {})
        });
        return c.json({ job });
    });

    cronJobsRouter.delete("/:id", async (c) => {
        const id = c.req.param("id");
        // As on PATCH: a SQL job is changed, and so ended, by who may run SQL.
        if ((await store.list()).find(job => job.id === id)?.kind === "sql") requireSqlJobScope(c);
        const deleted = await store.remove(id);
        if (!deleted) throw ApiError.notFound(`Cron job "${id}" not found.`);
        return c.json({ deleted: true, id });
    });

    return cronJobsRouter;
}
