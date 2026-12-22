/**
 * @jest-environment node
 *
 * The review function's own rules, against an in-memory store and a fake
 * driver: what a proposal may write, who may decide it, and when an approval
 * may still land. The e2e suite runs the same routes over a real backend.
 */
import { beforeEach, describe, expect, it } from "@jest/globals";
import { Hono } from "hono";
import { col, defineAuthTable, defineTable, type BatchWriteProps, type DataDriver, type TableDescriptor } from "@corabase/types";
import { compileTables } from "@corabase/common";
import { reviewFunction, type ReviewConfig, type SqlExecutor, type StagedChange } from "../src/server";
import { readStagedChange } from "../src/hooks/useReviewApi";

const [orders, invoices, projects, sites, members, users] = compileTables([
    defineTable("orders", {
        columns: {
            id: col.uuid().primaryKey().defaultRandom(),
            total: col.integer().validate({ min: 0 }),
            secret: col.text().private(),
            locked: col.text().readOnly(),
            discount: col.integer().access({ write: ["ops"] }),
            updated_at: col.timestamp({ withTimezone: true })
        },
        rls: "admin-only"
    }),
    defineTable("invoices", {
        columns: {
            id: col.uuid().primaryKey().defaultRandom(),
            total: col.integer(),
            iban: col.text().access({ read: ["finance"], mask: { kind: "last", keep: 4 } }),
            margin: col.integer().access({ read: ["finance"], write: ["agent", "ops", "finance"] })
        },
        rls: "admin-only"
    }),
    defineTable("projects", {
        columns: {
            id: col.uuid().primaryKey().defaultRandom(),
            org: col.text().readOnly(),
            name: col.text()
        },
        tenant: { field: "org", from: { membership: { table: "members", userField: "user", tenantField: "org" } } },
        rls: [{ name: "projects_staff",
operations: ["select", "insert", "update", "delete"],
roles: ["agent", "ops"] }]
    }),
    defineTable("sites", {
        columns: {
            id: col.uuid().primaryKey().defaultRandom(),
            org: col.text(),
            name: col.text()
        },
        tenant: { field: "org", from: { membership: { table: "members", userField: "user", tenantField: "org" } } },
        rls: "admin-only"
    }),
    defineTable("members", {
        columns: {
            id: col.uuid().primaryKey().defaultRandom(),
            user: col.text(),
            org: col.text()
        },
        rls: "admin-only"
    }),
    defineAuthTable("users", {
        columns: {
            id: col.uuid().primaryKey().defaultRandom(),
            email: col.text()
        },
        rls: "admin-only"
    })
]);

const ROW = "11111111-1111-4111-8111-111111111111";
const MISSING = "99999999-9999-4999-8999-999999999999";

/** `cora.staged_changes`, as the store's statements use it, in memory. */
function memoryStore(): { sql: SqlExecutor; rows: Map<string, Record<string, unknown>> } {
    const rows = new Map<string, Record<string, unknown>>();
    let next = 0;
    const sql: SqlExecutor = async (query, params = []) => {
        const text = query.replace(/\s+/g, " ").trim();
        if (text.startsWith("INSERT INTO cora.staged_changes")) {
            next += 1;
            const id = `00000000-0000-4000-8000-${String(next).padStart(12, "0")}`;
            const row: Record<string, unknown> = {
                id,
                collection_slug: params[0],
                operation: params[1],
                target_record_id: params[2],
                before_data: params[3],
                baseline_data: params[4],
                proposed_data: params[5],
                status: "pending",
                actor_type: params[6],
                actor_id: params[7],
                actor_label: params[8],
                reason: params[9],
                reviewed_by: null,
                reviewed_at: null,
                review_note: null,
                created_at: new Date().toISOString()
            };
            rows.set(id, row);
            return [{ ...row }];
        }
        if (text.includes("WHERE actor_id = $1 AND status = 'pending'")) {
            return [{ total: [...rows.values()].filter(row => row.actor_id === params[0] && row.status === "pending").length }];
        }
        if (text.startsWith("SELECT") && text.includes("WHERE id = ANY")) {
            const ids = params[0];
            return Array.isArray(ids) ? ids.flatMap(id => rows.has(String(id)) ? [{ ...rows.get(String(id)) }] : []) : [];
        }
        if (text.startsWith("SELECT")) {
            const [reviewable, actors] = params;
            const found = [...rows.values()].reverse().filter(row =>
                (Array.isArray(reviewable) && reviewable.includes(row.collection_slug)) ||
                (Array.isArray(actors) && actors.includes(row.actor_id)));
            const narrowed = found.filter(row =>
                (!text.includes("AND collection_slug =") || params.includes(row.collection_slug)) &&
                (!text.includes("AND status =") || params.includes(row.status)));
            if (text.includes("count(*)")) return [{ total: narrowed.length }];
            const [limit, offset] = params.slice(-2).map(Number);
            return narrowed.slice(offset, offset + limit).map(row => ({ ...row }));
        }
        if (text.startsWith("UPDATE") && text.includes("AND status = 'pending'")) {
            const ids = Array.isArray(params[0]) ? params[0].map(String) : [];
            return ids.flatMap(id => {
                const row = rows.get(id);
                if (!row || row.status !== "pending") return [];
                Object.assign(row, { status: params[1],
reviewed_by: params[2],
reviewed_at: new Date().toISOString(),
review_note: params[3] });
                return [{ ...row }];
            });
        }
        if (text.startsWith("UPDATE") && text.includes("SET status = 'pending'")) {
            const ids = Array.isArray(params[0]) ? params[0].map(String) : [];
            for (const id of ids) {
                const row = rows.get(id);
                if (row) Object.assign(row, { status: "pending",
reviewed_by: null,
reviewed_at: null,
review_note: null });
            }
            return [];
        }
        return [];
    };
    return { sql,
rows };
}

/**
 * A driver over one table's rows, recording what `batchWrite` was handed. It
 * honours row preconditions as the Postgres driver does: each operation's
 * check sees the row as it is inside the batch, and a refusal comes out
 * wrapped, naming the operation, with the cause, status and code kept.
 * `duringBatch` is a write that lands after the pre-check and before the batch.
 */
function fakeDriver(
    table: { get(id: string): Record<string, unknown> | undefined; values(): Iterable<Record<string, unknown>> },
    writes: BatchWriteProps[],
    duringBatch?: () => void,
    memberships: Record<string, unknown>[] = [],
    afterBatch?: () => void
): DataDriver {
    const driver: DataDriver = {
        key: "fake",
        checksRowPreconditions: true,
        fetchCollection: async ({ path, filter, limit }) => {
            const source = path === "members" ? memberships : [...table.values()];
            return source.filter(row => Object.entries(filter ?? {}).every(([key, condition]) => {
                const [operator, wanted] = Array.isArray(condition) ? condition : [];
                return operator === "in" && Array.isArray(wanted) ? wanted.includes(row[key]) : row[key] === wanted;
            })).slice(0, limit).map(row => ({ ...row }));
        },
        fetchOne: async ({ id }) => {
            const row = table.get(String(id));
            return row ? { ...row } : undefined;
        },
        save: async ({ values }) => ({ ...values }),
        delete: async () => undefined,
        checkUniqueField: async () => true,
        batchWrite: async (props) => {
            duringBatch?.();
            for (const [index, operation] of props.operations.entries()) {
                if (!operation.precondition) continue;
                const stored = table.get(String(operation.id));
                try {
                    await operation.precondition.check(stored ? { ...stored } : undefined);
                } catch (error) {
                    const failure = error instanceof Error ? error : new Error(String(error));
                    throw Object.assign(new Error(`Operation ${index} failed: ${failure.message}`, { cause: failure }), {
                        statusCode: "statusCode" in failure ? failure.statusCode : undefined,
                        code: "code" in failure ? failure.code : undefined
                    });
                }
            }
            writes.push({ operations: props.operations });
            afterBatch?.();
            return props.operations.map(() => null);
        }
    };
    return driver;
}

/** An invoice as the Postgres driver hands it to these roles. */
function readInvoice(row: Record<string, unknown>, roles: string[]): Record<string, unknown> {
    if (roles.includes("finance") || roles.includes("admin")) return row;
    const { margin: _hidden, ...rest } = row;
    return "iban" in rest ? { ...rest,
iban: `****${String(rest.iban).slice(-4)}` } : rest;
}

/** What the functions router puts on a request, as much of it as the review function reads. */
interface TestEnv {
    Variables: {
        user: { uid: string; roles: string[] };
        scopes: string[];
        apiKey: { id: string; name: string; key_prefix: string };
        services: { tables: () => readonly TableDescriptor[] };
        driver: DataDriver;
    };
}

interface Caller {
    uid: string;
    roles: string[];
    scopes?: string[];
    apiKey?: { id: string; name: string; key_prefix: string };
}

describe("reviewFunction", () => {
    let store: ReturnType<typeof memoryStore>;
    let table: Map<string, Record<string, unknown>>;
    let writes: BatchWriteProps[];
    /** A write that lands between the approval's pre-check and its batch, when a test sets one. */
    let duringBatch: (() => void) | undefined;
    /** What happens once the batch is committed, before its answer arrives. */
    let afterBatch: (() => void) | undefined;
    /** The callers whose row-level security hides every row. */
    let hiddenFrom: Set<string>;
    let memberships: Record<string, unknown>[];

    const config: ReviewConfig = {
        collections: {
            orders: { mode: "staged-table",
agentRoles: ["agent"],
reviewerRoles: ["ops"] }
        }
    };

    const agent: Caller = { uid: "agent-user",
roles: ["agent"] };
    const agentKey: Caller = {
        uid: "api-key:key-1",
        roles: ["agent"],
        scopes: ["data:stage:orders", "data:read:orders"],
        apiKey: { id: "key-1",
name: "outreach",
key_prefix: "rk_live_abc" }
    };
    const blindKey: Caller = { ...agentKey,
scopes: ["data:stage:orders"] };
    const ops: Caller = { uid: "ops-user",
roles: ["ops"] };
    const admin: Caller = { uid: "admin-user",
roles: ["admin"] };

    function appFor(review: ReviewConfig = config, tables: TableDescriptor[] = [orders, invoices, projects, sites, members, users]) {
        const app = new Hono<TestEnv>();
        let caller: Caller = agent;
        const invoiceReads = "invoices" in review.collections;
        app.onError((error) => {
            const status = "statusCode" in error && typeof error.statusCode === "number" ? error.statusCode : 500;
            const code = "code" in error && typeof error.code === "string" ? error.code : "INTERNAL";
            return new Response(JSON.stringify({ error: { code,
message: error.message } }), {
                status,
                headers: { "Content-Type": "application/json" }
            });
        });
        app.use("*", async (c, next) => {
            c.set("user", { uid: caller.uid,
roles: caller.roles });
            if (caller.scopes) c.set("scopes", caller.scopes);
            if (caller.apiKey) c.set("apiKey", caller.apiKey);
            c.set("services", { tables: () => tables });
            // What the caller's own row-level security hands them, when a test narrows it.
            // Column rules apply to it, as the Postgres driver applies them.
            const { uid, roles } = caller;
            const reads = {
                get: (id: string) => {
                    const row = hiddenFrom.has(uid) ? undefined : table.get(id);
                    return row && (invoiceReads ? readInvoice(row, roles) : row);
                },
                values: () => hiddenFrom.has(uid) ? [] : [...table.values()].map(row => invoiceReads ? readInvoice(row, roles) : row)
            };
            c.set("driver", fakeDriver(reads, writes, duringBatch, memberships, () => afterBatch?.()));
            await next();
        });
        app.route("/", reviewFunction(review, { sql: store.sql,
rows: {
            one: async (_slug, id) => table.get(id),
            many: async (_slug, _key, ids) => ids.map(id => table.get(id)).filter(row => row !== undefined)
        } }));
        return {
            as(next: Caller) {
                caller = next;
                return this;
            },
            async list(query = ""): Promise<{ data: StagedChange[]; total: number }> {
                const response = await app.request(`/changes${query}`);
                const json: { data: Record<string, unknown>[]; meta: { total: number } } = await response.json();
                return { data: json.data.map(readStagedChange),
total: json.meta.total };
            },
            async call(path: string, body?: unknown): Promise<{ status: number; code?: string; data?: StagedChange }> {
                const response = await app.request(path, {
                    method: body === undefined ? "GET" : "POST",
                    headers: { "Content-Type": "application/json" },
                    ...(body !== undefined ? { body: JSON.stringify(body) } : {})
                });
                const json: unknown = await response.json();
                const record = typeof json === "object" && json !== null ? Object.fromEntries(Object.entries(json)) : {};
                const error = typeof record.error === "object" && record.error !== null ? Object.fromEntries(Object.entries(record.error)) : {};
                return {
                    status: response.status,
                    code: typeof error.code === "string" ? error.code : undefined,
                    data: typeof record.data === "object" && record.data !== null && !Array.isArray(record.data) ? readStagedChange(record.data) : undefined
                };
            }
        };
    }

    beforeEach(() => {
        store = memoryStore();
        writes = [];
        duringBatch = undefined;
        afterBatch = undefined;
        hiddenFrom = new Set();
        memberships = [];
        table = new Map([[ROW, { id: ROW,
total: 10,
secret: "s",
locked: "l",
discount: 0,
updated_at: new Date("2026-11-01T10:00:00.000Z") }]]);
    });

    async function propose(app: ReturnType<typeof appFor>, who: Caller, body: Record<string, unknown>) {
        return app.as(who).call("/changes", { collection: "orders",
...body });
    }

    describe("F-02: a proposal is held to the API boundary's write rules", () => {
        it.each([
            ["a private column", { secret: "x" }, "VALIDATION_EXCLUDED_FIELDS"],
            ["a read-only column", { locked: "x" }, "VALIDATION_EXCLUDED_FIELDS"],
            ["an invalid field operation", { total: { $inc: "lots" } }, "INVALID_FIELD_OPERATION"],
            ["a value its column refuses", { total: -5 }, "VALIDATION_CONSTRAINT"]
        ])("refuses %s", async (_what, data, code) => {
            const app = appFor();
            const answer = await propose(app, agent, { operation: "update",
recordId: ROW,
data });
            expect(answer).toMatchObject({ status: 400,
code });
            expect(store.rows.size).toBe(0);
        });

        it("refuses a field operation on an insert", async () => {
            const answer = await propose(appFor(), agent, { operation: "insert",
data: { total: { $inc: 1 } } });
            expect(answer).toMatchObject({ status: 400,
code: "INVALID_FIELD_OPERATION" });
        });

        it("checks a stored proposal again when it is applied", async () => {
            const app = appFor();
            const staged = await propose(app, agent, { operation: "update",
recordId: ROW,
data: { total: 12 } });
            expect(staged.status).toBe(201);
            // A proposal stored before the rules held, or edited in the table.
            const row = store.rows.get(staged.data!.id)!;
            row.proposed_data = JSON.stringify({ total: 12,
locked: "forced" });
            const approved = await app.as(ops).call(`/changes/${staged.data!.id}/approve`, {});
            expect(approved).toMatchObject({ status: 400,
code: "VALIDATION_EXCLUDED_FIELDS" });
            expect(writes).toHaveLength(0);
            expect(store.rows.get(staged.data!.id)!.status).toBe("pending");
        });

        it("refuses staging the auth table, in the configuration and at runtime", async () => {
            const review: ReviewConfig = { collections: { users: { mode: "staged-table" } } };
            const app = appFor(review);
            const answer = await app.as({ uid: "a",
roles: ["admin"] }).call("/changes", { collection: "users",
operation: "insert",
data: { email: "x@y.z" } });
            expect(answer).toMatchObject({ status: 500,
code: "REVIEW_CONFIG_INVALID" });
        });

        it("refuses a table the backend does not describe rather than apply it unchecked", async () => {
            const app = appFor(config, []);
            // The configuration check needs the table; without services it is
            // skipped, and the runtime check still refuses.
            const answer = await propose(app, agent, { operation: "insert",
data: { total: 1 } });
            expect(answer.status).toBe(500);
            expect(writes).toHaveLength(0);
        });
    });

    describe("F-09: who proposes, and the row an approval lands on", () => {
        it("refuses a column the proposer's roles may not write, and takes it from a role that may", async () => {
            const app = appFor();
            expect(await propose(app, agent, { operation: "update",
recordId: ROW,
data: { discount: 50 } }))
                .toMatchObject({ status: 400,
code: "FIELD_NOT_WRITABLE" });
            expect((await propose(app, ops, { operation: "update",
recordId: ROW,
data: { discount: 50 } })).status).toBe(201);
        });

        it("answers 409 and leaves the change pending when the row moved on", async () => {
            const app = appFor();
            const staged = await propose(app, agent, { operation: "update",
recordId: ROW,
data: { total: 12 } });
            table.set(ROW, { ...table.get(ROW)!,
total: 99,
updated_at: new Date("2026-11-02T10:00:00.000Z") });
            const approved = await app.as(ops).call(`/changes/${staged.data!.id}/approve`, {});
            expect(approved).toMatchObject({ status: 409,
code: "STALE_CHANGE" });
            expect(writes).toHaveLength(0);
            expect(store.rows.get(staged.data!.id)!.status).toBe("pending");
        });

        it("answers 409 when the row moves between the check and the write, and writes nothing", async () => {
            const app = appFor();
            const staged = await propose(app, agent, { operation: "update",
recordId: ROW,
data: { total: 12 } });
            duringBatch = () => table.set(ROW, { ...table.get(ROW)!,
total: 99 });
            const approved = await app.as(ops).call(`/changes/${staged.data!.id}/approve`, {});
            duringBatch = undefined;
            expect(approved).toMatchObject({ status: 409,
code: "STALE_CHANGE" });
            expect(writes).toHaveLength(0);
            expect(store.rows.get(staged.data!.id)!.status).toBe("pending");
        });

        it("hands the batch a locking precondition for an update", async () => {
            const app = appFor();
            const update = await propose(app, agent, { operation: "update",
recordId: ROW,
data: { total: 12 } });
            expect((await app.as(ops).call(`/changes/${update.data!.id}/approve`, {})).status).toBe(200);
            expect(writes[0].operations[0].precondition?.lock).toBe(true);
        });

        it("answers 409 for a delete whose row is gone", async () => {
            const app = appFor();
            const staged = await propose(app, agent, { operation: "delete",
recordId: ROW });
            table.delete(ROW);
            expect(await app.as(admin).call(`/changes/${staged.data!.id}/approve`, {})).toMatchObject({ status: 409,
code: "STALE_CHANGE" });
            expect(writes).toHaveLength(0);
        });

        it("applies a change whose row is as it was proposed (dates compared by content)", async () => {
            const app = appFor();
            const staged = await propose(app, agent, { operation: "update",
recordId: ROW,
data: { total: 12 } });
            const approved = await app.as(ops).call(`/changes/${staged.data!.id}/approve`, {});
            expect(approved).toMatchObject({ status: 200,
data: { status: "approved" } });
            expect(writes).toEqual([{ operations: [expect.objectContaining({ path: "orders",
op: "update",
id: ROW,
values: { total: 12 } })] }]);
        });
    });

    describe("F-05: a person decides, and not their own proposal", () => {
        it("refuses an API key's approval and rejection unless the configuration allows it", async () => {
            const app = appFor();
            const staged = await propose(app, agent, { operation: "update",
recordId: ROW,
data: { total: 12 } });
            const opsKey: Caller = { uid: "api-key:key-2",
roles: ["ops"],
scopes: ["functions:invoke:review", "data:write:orders"],
apiKey: { id: "key-2",
name: "ops-bot",
key_prefix: "rk_live_ops" } };
            expect(await app.as(opsKey).call(`/changes/${staged.data!.id}/approve`, {})).toMatchObject({ status: 403,
code: "HUMAN_REVIEW_REQUIRED" });
            expect(await app.as(opsKey).call(`/changes/${staged.data!.id}/reject`, {})).toMatchObject({ status: 403,
code: "HUMAN_REVIEW_REQUIRED" });
            expect(await app.as(opsKey).call("/changes/batch", { action: "approve",
ids: [staged.data!.id] })).toMatchObject({ status: 403,
code: "HUMAN_REVIEW_REQUIRED" });

            const allowing = appFor({ ...config,
allowApiKeyDecisions: true });
            const again = await propose(allowing, agent, { operation: "update",
recordId: ROW,
data: { total: 12 } });
            expect((await allowing.as(opsKey).call(`/changes/${again.data!.id}/approve`, {})).status).toBe(200);
        });

        it("refuses approving your own proposal, by user id or by key, unless allowSelfApproval", async () => {
            const app = appFor();
            const own = await propose(app, ops, { operation: "update",
recordId: ROW,
data: { total: 12 } });
            expect(await app.as(ops).call(`/changes/${own.data!.id}/approve`, {})).toMatchObject({ status: 403,
code: "SELF_APPROVAL" });
            // Withdrawing your own proposal is fine.
            expect((await app.as(ops).call(`/changes/${own.data!.id}/reject`, {})).status).toBe(200);

            const keyed = appFor({ ...config,
allowApiKeyDecisions: true });
            const reviewerKey: Caller = { uid: "api-key:key-3",
roles: ["ops"],
scopes: ["functions:invoke:review", "data:read:orders", "data:write:orders"],
apiKey: { id: "key-3",
name: "ops-bot",
key_prefix: "rk_live_ops" } };
            const byKey = await propose(keyed, reviewerKey, { operation: "update",
recordId: ROW,
data: { total: 13 } });
            expect(await keyed.as(reviewerKey).call(`/changes/${byKey.data!.id}/approve`, {})).toMatchObject({ status: 403,
code: "SELF_APPROVAL" });

            const allowing = appFor({ ...config,
allowSelfApproval: true });
            const mine = await propose(allowing, ops, { operation: "update",
recordId: ROW,
data: { total: 12 } });
            expect((await allowing.as(ops).call(`/changes/${mine.data!.id}/approve`, {})).status).toBe(200);
        });

        it("requires the data scope for a rejection as for an approval", async () => {
            const app = appFor({ ...config,
allowApiKeyDecisions: true });
            const staged = await propose(app, agent, { operation: "delete",
recordId: ROW });
            const narrowKey: Caller = { uid: "api-key:key-4",
roles: ["ops"],
scopes: ["functions:invoke:review", "data:read:orders"],
apiKey: { id: "key-4",
name: "ops-bot",
key_prefix: "rk_live_ops" } };
            expect(await app.as(narrowKey).call(`/changes/${staged.data!.id}/reject`, {})).toMatchObject({ status: 403,
code: "SCOPE_MISSING" });
        });
    });

    describe("F-12: proposing is no existence oracle", () => {
        it("answers a key without data:read the same for a missing row as for an existing one", async () => {
            const app = appFor();
            const existing = await propose(app, blindKey, { operation: "update",
recordId: ROW,
data: { total: 12 } });
            const missing = await propose(app, blindKey, { operation: "update",
recordId: MISSING,
data: { total: 12 } });
            expect(existing.status).toBe(201);
            expect(missing.status).toBe(201);
            expect(existing.data!.before_data).toBeNull();
            expect(missing.data!.before_data).toBeNull();
            // The approval of the change to a row nobody could read is stale.
            expect(await app.as(admin).call(`/changes/${missing.data!.id}/approve`, {})).toMatchObject({ status: 409,
code: "STALE_CHANGE" });
            // The one whose row exists kept its snapshot, and applies.
            expect((await app.as(ops).call(`/changes/${existing.data!.id}/approve`, {})).status).toBe(200);
        });

        it("still answers 404 to a caller that may read the table", async () => {
            expect(await propose(appFor(), agentKey, { operation: "update",
recordId: MISSING,
data: { total: 12 } }))
                .toMatchObject({ status: 404,
code: "NOT_FOUND" });
        });
    });

    /** A reviewed table by its slug, reviewed by `ops`. */
    const reviewing = (slug: string, more: Partial<ReviewConfig> = {}): ReviewConfig => ({
        collections: { [slug]: { mode: "staged-table",
reviewerRoles: ["ops", "finance"] } },
        ...more
    });

    describe("the scope that proposes", () => {
        const change = { operation: "update",
recordId: ROW,
data: { total: 12 } };

        it("takes data:stage on the table, or the scope the write itself needs", async () => {
            for (const scope of ["data:stage", "data:stage:orders", "data:write:orders"]) {
                expect((await propose(appFor(), { ...agentKey,
scopes: [scope] }, change)).status).toBe(201);
            }
        });

        it.each([
            ["another table's", ["data:stage:invoices"]],
            ["reading alone", ["data:read:orders"]],
            ["calling the function alone", ["functions:invoke:review"]]
        ])("refuses %s", async (_what, scopes) => {
            expect(await propose(appFor(), { ...agentKey,
scopes }, change)).toMatchObject({ status: 403,
code: "SCOPE_MISSING" });
            expect(store.rows.size).toBe(0);
        });

        it("decides nothing, even where keys may decide", async () => {
            const app = appFor({ ...config,
allowApiKeyDecisions: true });
            const staged = await propose(app, agent, change);
            const stager: Caller = { ...agentKey,
roles: ["ops"] };
            for (const action of ["approve", "reject"]) {
                expect(await app.as(stager).call(`/changes/${staged.data!.id}/${action}`, {})).toMatchObject({ status: 403,
code: "SCOPE_MISSING" });
            }
            expect(writes).toHaveLength(0);
        });
    });

    describe("a reviewer sees what they could read", () => {
        it("leaves out a change to a row the reviewer's policies hide, and will not let them decide it", async () => {
            const app = appFor();
            const staged = await propose(app, agent, { operation: "update",
recordId: ROW,
data: { total: 12 } });
            expect((await app.as(ops).list()).total).toBe(1);
            hiddenFrom.add(ops.uid);
            expect(await app.as(ops).list()).toEqual({ data: [],
total: 0 });
            for (const action of ["approve", "reject"]) {
                expect(await app.as(ops).call(`/changes/${staged.data!.id}/${action}`, {})).toMatchObject({ status: 404,
code: "NOT_FOUND" });
            }
            // Its proposer still finds it, and an administrator can clear it.
            hiddenFrom.add(admin.uid);
            expect((await app.as(agent).list()).total).toBe(1);
            expect((await app.as(admin).list()).data[0].conflict).toEqual({ reason: "missing",
fields: [],
current: null });
            expect((await app.as(admin).call(`/changes/${staged.data!.id}/reject`, {})).status).toBe(200);
        });

        it("masks the snapshot, and withholds a proposed value the reviewer may not read", async () => {
            table = new Map([[ROW, { id: ROW,
total: 1,
iban: "DE001234",
margin: 7 }]]);
            const app = appFor(reviewing("invoices"));
            const finance: Caller = { uid: "finance-user",
roles: ["finance"] };
            const staged = await app.as(finance).call("/changes", { collection: "invoices",
operation: "update",
recordId: ROW,
data: { total: 2,
margin: 9 } });
            expect(staged.status).toBe(201);

            const [seen] = (await app.as(ops).list()).data;
            expect(seen.before_data).toEqual({ id: ROW,
total: 1,
iban: "****1234" });
            expect(seen.proposed_data).toEqual({ total: 2 });
            expect(seen.hidden_fields).toEqual(["margin"]);
            expect(await app.as(ops).call(`/changes/${staged.data!.id}/approve`, {})).toMatchObject({ status: 403,
code: "CHANGE_NOT_FULLY_VISIBLE" });
            expect(writes).toHaveLength(0);
            expect((await app.as({ uid: "other",
roles: ["finance"] }).call(`/changes/${staged.data!.id}/approve`, {})).status).toBe(200);
        });

        it("keeps a masked column out of the snapshot, so a reviewer who reads it can still approve", async () => {
            table = new Map([[ROW, { id: ROW,
total: 1,
iban: "DE001234",
margin: 7 }]]);
            const app = appFor(reviewing("invoices"));
            const staged = await app.as(agent).call("/changes", { collection: "invoices",
operation: "update",
recordId: ROW,
data: { total: 2 } });
            expect(staged.data!.before_data).toEqual({ id: ROW,
total: 1 });
            expect((await app.as({ uid: "finance-user",
roles: ["finance"] }).call(`/changes/${staged.data!.id}/approve`, {})).status).toBe(200);
        });
    });

    describe("a change whose row moved on says so in the queue", () => {
        it("names the columns and carries the row as it is now", async () => {
            const app = appFor();
            await propose(app, agent, { operation: "update",
recordId: ROW,
data: { total: 12 } });
            expect((await app.as(ops).list()).data[0].conflict).toBeUndefined();
            table.set(ROW, { ...table.get(ROW)!,
total: 99 });
            const [change] = (await app.as(ops).list()).data;
            expect(change.conflict).toMatchObject({ reason: "changed",
fields: ["total"],
current: { total: 99 } });
        });

        it("marks a change its proposer could not read", async () => {
            hiddenFrom.add(blindKey.uid);
            const app = appFor();
            await propose(app, blindKey, { operation: "delete",
recordId: ROW });
            expect((await app.as(ops).list()).data[0].conflict?.reason).toBe("unseen");
        });
    });

    describe("a table with a tenant", () => {
        const app = () => appFor(reviewing("projects"));
        const insert = (data: Record<string, unknown>) => ({ collection: "projects",
operation: "insert",
data });

        const sites = () => appFor(reviewing("sites"));
        const insertSite = (data: Record<string, unknown>) => ({ ...insert(data),
collection: "sites" });

        beforeEach(() => {
            memberships = [
                { user: agent.uid,
org: "acme" },
                { user: ops.uid,
org: "acme" },
                { user: "rival",
org: "rival" },
                { user: "both",
org: "acme" },
                { user: "both",
org: "rival" }
            ];
        });

        it("stamps an insert with the proposer's tenant, not the reviewer's", async () => {
            const api = app();
            const staged = await api.as(agent).call("/changes", insert({ name: "Launch" }));
            expect(staged.data!.proposed_data).toEqual({ name: "Launch",
org: "acme" });
            expect((await api.as(admin).call(`/changes/${staged.data!.id}/approve`, {})).status).toBe(200);
            expect(writes[0].operations[0].values).toEqual({ name: "Launch",
org: "acme" });
        });

        it("refuses another tenant, a tenant it cannot infer, and moving a row to another", async () => {
            expect(await sites().as(agent).call("/changes", insertSite({ org: "rival" }))).toMatchObject({ status: 400,
code: "TENANT_MISMATCH" });
            expect(await app().as({ uid: "both",
roles: [] }).call("/changes", insert({ name: "x" }))).toMatchObject({ status: 400,
code: "TENANT_REQUIRED" });
            expect(await app().as(admin).call("/changes", insert({ name: "x" }))).toMatchObject({ status: 400,
code: "TENANT_REQUIRED" });
            table = new Map([[ROW, { id: ROW,
org: "acme" }]]);
            expect(await sites().as({ uid: "both",
roles: [] }).call("/changes", { collection: "sites",
operation: "update",
recordId: ROW,
data: { org: "rival" } })).toMatchObject({ status: 400,
code: "TENANT_IMMUTABLE" });
            expect(store.rows.size).toBe(0);
        });

        it("shows an insert to the reviewers of its tenant alone", async () => {
            const api = app();
            const staged = await api.as(agent).call("/changes", insert({ name: "Launch" }));
            expect((await api.as(ops).list()).total).toBe(1);
            const rival: Caller = { uid: "rival",
roles: ["ops"] };
            expect((await api.as(rival).list()).total).toBe(0);
            expect(await api.as(rival).call(`/changes/${staged.data!.id}/approve`, {})).toMatchObject({ status: 404 });
        });
    });

    // Not fixed: docs/plans/REVIEW-APPROVAL-CRASH-WINDOW.md says what it takes.
    it.failing("applies an insert once when the answer to its commit is lost", async () => {
        const app = appFor();
        const staged = await propose(app, agent, { operation: "insert",
data: { total: 12 } });
        afterBatch = () => {
            afterBatch = undefined;
            throw new Error("Connection terminated unexpectedly");
        };
        expect((await app.as(ops).call(`/changes/${staged.data!.id}/approve`, {})).status).toBe(500);
        await app.as(ops).call(`/changes/${staged.data!.id}/approve`, {});
        expect(writes).toHaveLength(1);
    });

    it("applies a change approved twice at once a single time", async () => {
        const app = appFor();
        const staged = await propose(app, agent, { operation: "update",
recordId: ROW,
data: { total: 12 } });
        app.as(ops);
        const answers = await Promise.all([1, 2, 3].map(() => app.call(`/changes/${staged.data!.id}/approve`, {})));
        expect(answers.map(answer => answer.status).sort()).toEqual([200, 409, 409]);
        expect(writes).toHaveLength(1);
        expect(store.rows.get(staged.data!.id)!.status).toBe("approved");
    });
});
