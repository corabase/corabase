/**
 * What the review queue does, whichever door a caller came through: the
 * function's routes (`./function.ts`) and the MCP tools (`./mcp.ts`) both
 * resolve a {@link ReviewCaller} and call this.
 *
 * Two rules hold it together. A proposal is held to what a REST write by the
 * proposer would be, and an approval runs as the reviewer: their driver, so
 * their row-level security, the table's hooks and their column rules. And a
 * reviewer is shown no more of a change than a read of the row would show
 * them, because the store sits on the owner connection, where no policy does
 * that for us.
 *
 * @module
 */

import {
    isTenantClaimSource,
    scopeGrants,
    type BatchWriteOperation,
    type DataDriver,
    type TableDescriptor
} from "@corabase/types";
import { checkTableOperation, maskedColumns, maskValue, resolveTenantWrite, restrictedKeys, tenantOf } from "@corabase/common";
import { ApiError } from "@corabase/server/functions";
// The API boundary's write rules, the ones REST, the socket and MCP apply to a
// body before it reaches the driver. `batchWrite` applies none of them.
import {
    assertFieldOpsValid,
    assertNoFieldOpsOnCreate,
    assertRelationWriteScopes,
    assertWriteRequestValid,
    resolveBatchRefs
} from "@corabase/server";
import { isReviewer, mayPropose, scopeForOperation, STAGE_SCOPE } from "../config/access";
import { findReviewConfigProblems } from "../config/validate";
import {
    STAGED_CHANGE_OPERATIONS,
    STAGED_CHANGE_STATUSES,
    type ReviewConfig,
    type StagedChange,
    type StagedChangeActorType,
    type StagedChangeConflict,
    type StagedChangeListResponse,
    type StagedChangeOperation,
    type StagedTableReview
} from "../config/types";
import type { StagedChangeStore, StoredChange } from "./store";

/** The `data:write` scope a relation check says is missing, or `undefined` for any other error. */
function scopeLacked(error: unknown): string | undefined {
    if (!(error instanceof ApiError) || error.code !== "SCOPE_MISSING") return undefined;
    const details: unknown = error.details;
    if (typeof details !== "object" || details === null || !("requiredScope" in details)) return undefined;
    return typeof details.requiredScope === "string" && details.requiredScope.startsWith("data:write") ? details.requiredScope : undefined;
}

/** The longest `reason` or `note` kept. */
const MAX_TEXT_LENGTH = 2000;
/** How many changes a listing reads at a time while it judges which the caller may see. */
const SCAN_PAGE = 200;
/** How many it looks through before it says the answer is truncated. */
const SCAN_LIMIT = 1000;
/** Memberships read to find a proposer's tenants, as the Postgres driver caps its own lookup. */
const MEMBERSHIP_CAP = 100;

/** How many changes one proposer may have waiting, unless the configuration says. */
const MAX_PENDING = 200;

type Row = Record<string, unknown>;

/**
 * Reads rows by id, with the relations named in `include`: a caller's driver,
 * or the server's own reader.
 *
 * @group Review
 */
export interface RowReader {
    one(slug: string, id: string, include: string[]): Promise<Row | null | undefined>;
    /** The rows whose single-column key `primaryKey` is one of `ids`, in any order. */
    many(slug: string, primaryKey: string, ids: string[], include: string[]): Promise<Row[]>;
}

/** Who is calling, resolved by the door they came through. @group Review */
export interface ReviewCaller {
    uid: string;
    roles: string[];
    /** What the credential holds; undefined when no auth middleware narrowed it. */
    scopes: readonly string[] | undefined;
    /** The custom claims on the caller's token: where a `tenant: { from: { claim } }` table reads theirs. */
    claims: Row;
    /** How a proposal of theirs is recorded. */
    actor: { type: StagedChangeActorType; id: string; label: string };
    /** Every id a proposal of theirs could be recorded under. */
    ids: readonly string[];
    /** They call with a key or as an assistant, not as a signed-in person. */
    automated: boolean;
    /** The driver scoped to them. */
    driver: DataDriver;
    /** Every table the backend serves; undefined when it cannot say. */
    tables: readonly TableDescriptor[] | undefined;
    /** `false` when the backend serving them changes nothing in its database's schema. */
    provision?: boolean;
}

/** What a door hands over for a proposal, before anything is checked. @group Review */
export interface ProposeInput {
    collection: unknown;
    operation: unknown;
    recordId?: unknown;
    data?: unknown;
    reason?: unknown;
}

/** What a listing is narrowed to. @group Review */
export interface ListInput {
    collection?: string;
    status?: string;
    limit: number;
    offset: number;
}

/** @group Review */
export interface ReviewService {
    propose(caller: ReviewCaller, input: ProposeInput): Promise<StagedChange>;
    list(caller: ReviewCaller, input: ListInput): Promise<StagedChangeListResponse>;
    count(caller: ReviewCaller, input: Pick<ListInput, "collection" | "status">): Promise<number>;
    decide(caller: ReviewCaller, ids: readonly string[], action: "approve" | "reject", note: unknown): Promise<StagedChange[]>;
}

/** The staged-table reviews of a configuration, by slug. */
function stagedReviews(config: ReviewConfig): Map<string, StagedTableReview> {
    const reviews = new Map<string, StagedTableReview>();
    for (const [slug, review] of Object.entries(config.collections)) {
        if (review.mode === "staged-table") reviews.set(slug, review);
    }
    return reviews;
}

/** A value as it reads after a trip through JSON, which is how a snapshot is stored. */
function plain(value: unknown): unknown {
    if (value === undefined) return null;
    const text = JSON.stringify(value, (_key, item: unknown) => typeof item === "bigint" ? item.toString() : item);
    return text === undefined ? null : JSON.parse(text);
}

/** {@link plain}, for a row. */
function plainRow(row: Row): Row {
    return Object.fromEntries(Object.entries(row).filter(([, value]) => value !== undefined).map(([key, value]) => [key, plain(value)]));
}

/**
 * A value written so that equal content is equal text: a `Date` as its ISO
 * string, object keys in any order. A stored snapshot and a fresh read compare
 * by it.
 */
function canonical(value: unknown): string {
    const render = (item: unknown): string => {
        if (item === null || typeof item !== "object") return JSON.stringify(item);
        if (Array.isArray(item)) return `[${item.map(render).join(",")}]`;
        return `{${Object.entries(item)
            .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
            .map(([key, entry]) => `${JSON.stringify(key)}:${render(entry)}`)
            .join(",")}}`;
    };
    return render(plain(value));
}

/** A trimmed, capped string, or null. */
function optionalText(value: unknown): string | null {
    return typeof value === "string" && value.trim() !== "" ? value.trim().slice(0, MAX_TEXT_LENGTH) : null;
}

/** An id, bare or as the `{ id }` a relation arrives in. */
function idOf(value: unknown): unknown {
    return typeof value === "object" && value !== null && "id" in value ? value.id : value;
}

const isBlank = (value: unknown): boolean => value === undefined || value === null || value === "";

/** `items`, `size` at a time. */
function chunks<T>(items: readonly T[], size: number): T[][] {
    const out: T[][] = [];
    for (let index = 0; index < items.length; index += size) out.push(items.slice(index, index + size));
    return out;
}

/** Whether a proposed value holds a batch reference (`{ "$ref": "order.id" }`) anywhere. */
function holdsBatchRef(value: unknown): boolean {
    try {
        resolveBatchRefs(value, new Map());
        return false;
    } catch {
        return true;
    }
}

/**
 * The review queue's rules over one store. `server` reads rows as the server
 * itself: what a change's row is compared by, so that the comparison does not
 * depend on who is looking.
 *
 * @group Review
 */
export function createReviewService(config: ReviewConfig, store: StagedChangeStore, server: RowReader): ReviewService {
    const reviews = stagedReviews(config);
    let configChecked = false;

    /** A narrowed credential's grant, or the whole data plane when nothing narrowed the caller. */
    const grants = (caller: ReviewCaller, scope: string, slug: string): boolean =>
        caller.scopes === undefined || scopeGrants(caller.scopes, scope, slug);

    /** Any table this backend serves, by slug or SQL name: what a relation in a write names. */
    const related = (caller: ReviewCaller) => (name: string): TableDescriptor | undefined =>
        caller.tables?.find(table => table.slug === name) ?? caller.tables?.find(table => table.table === name);

    /**
     * The table a staged change writes. Without its descriptor no write rule
     * can be checked, so the change is refused rather than applied unchecked.
     * The auth table is refused too: its rows are users, and a staged change
     * would write one as a plain row, past the password hashing and the
     * last-admin guard.
     */
    const servedTable = (caller: ReviewCaller, slug: string): TableDescriptor => {
        const table = caller.tables?.find(candidate => candidate.slug === slug);
        if (!table) {
            throw new ApiError(500, "REVIEW_TABLE_UNKNOWN",
                `This backend describes no table "${slug}", so a change to it cannot be checked against the table's write rules.`);
        }
        if (table.auth !== undefined) {
            throw new ApiError(403, "AUTH_TABLE_NOT_REVIEWABLE",
                `"${slug}" is the auth table. Its rows are users, written through the auth adapter's rules, so its changes cannot be staged.`);
        }
        return table;
    };

    /** The configuration checked once against the backend's tables, and the store made ready. */
    const prepare = async (caller: ReviewCaller): Promise<void> => {
        if (!configChecked && caller.tables) {
            const problems = findReviewConfigProblems(config, caller.tables);
            if (problems.length > 0) {
                throw new ApiError(500, "REVIEW_CONFIG_INVALID",
                    "The review plugin's configuration does not match this backend's tables: " +
                    problems.map(problem => `${problem.path}: ${problem.message}`).join("; "),
                    { problems });
            }
            configChecked = true;
        }
        await store.ensureTable({ create: caller.provision !== false });
    };

    /** The staged-table review of a slug, or a 404 naming the ones there are. */
    const reviewOf = (slug: unknown): { slug: string; review: StagedTableReview } => {
        const review = typeof slug === "string" ? reviews.get(slug) : undefined;
        if (typeof slug !== "string" || !review) {
            throw new ApiError(404, "NOT_REVIEWED",
                `"${String(slug)}" has no staged-table review. Reviewed tables: ${[...reviews.keys()].join(", ") || "none"}.`);
        }
        return { slug, review };
    };

    /**
     * Hold proposed values to the write rules REST holds a body to, judged
     * with the caller's roles: unknown, private, read-only and generated
     * columns, per-column `access.write`, values against their column's rules,
     * and field operations (refused on an insert, type-checked on an update).
     * Run as the proposer when a change is proposed and as the reviewer when
     * it is applied.
     */
    const assertWritable = (caller: ReviewCaller, table: TableDescriptor, operation: StagedChangeOperation, values: Row | null) => {
        if (operation === "delete") return;
        const data = values ?? {};
        const options = { viewer: { roles: caller.roles }, relatedTables: related(caller) };
        if (operation === "insert") {
            assertWriteRequestValid(data, table, { ...options, status: "new" });
            assertNoFieldOpsOnCreate(data, "A proposed insert", table);
        } else {
            assertWriteRequestValid(data, table, options);
            assertFieldOpsValid(data, table);
        }
    };

    /**
     * The scopes proposing takes: `data:stage` on the table, or the scope the
     * write itself would need. A relation key that writes another table's rows
     * (`tags: [1]`) needs the same on that table, as it does on REST.
     */
    const assertMayStage = (caller: ReviewCaller, table: TableDescriptor, operation: StagedChangeOperation, data: Row | null) => {
        if (!grants(caller, STAGE_SCOPE, table.slug) && !grants(caller, scopeForOperation(operation), table.slug)) {
            const wanted = `${STAGE_SCOPE}:${table.slug}`;
            throw new ApiError(403, "SCOPE_MISSING", `Proposing a change to "${table.slug}" needs "${wanted}", which this credential does not hold.`,
                { requiredScope: wanted });
        }
        if (!data || caller.scopes === undefined) return;
        // Whoever may stage a table's changes may stage them through a
        // relation, so `data:stage` counts as the write it stands in for.
        const asWrites = caller.scopes.flatMap(scope =>
            scope === STAGE_SCOPE || scope.startsWith(`${STAGE_SCOPE}:`) ? [scope, `data:write${scope.slice(STAGE_SCOPE.length)}`] : [scope]);
        try {
            assertRelationWriteScopes(asWrites, data, table, related(caller));
        } catch (error) {
            const lacked = scopeLacked(error);
            if (!lacked) throw error;
            const wanted = `${STAGE_SCOPE}${lacked.slice("data:write".length)}`;
            throw new ApiError(403, "SCOPE_MISSING", `Proposing this change to "${table.slug}" needs "${wanted}", which this credential does not hold.`,
                { requiredScope: wanted });
        }
    };

    /**
     * The id an insert is stored and shown under, which is the id it is
     * written with: `recordId` is put among the values, and a key the values
     * name is taken as the `recordId`. One that names two rows is refused,
     * since a reviewer would be shown one and approve the other.
     */
    const settleInsertId = (table: TableDescriptor, recordId: string, values: Row): string => {
        if (table.primaryKey.length !== 1) {
            if (recordId) {
                throw new ApiError(400, "INVALID_STAGED_CHANGE",
                    `The key of "${table.slug}" is several columns. Name them in \`data\`, without a \`recordId\`.`);
            }
            return "";
        }
        const [pk] = table.primaryKey;
        const named = isBlank(values[pk]) ? "" : String(values[pk]);
        if (recordId && named && recordId !== named) {
            throw new ApiError(400, "RECORD_ID_MISMATCH", `This insert names two rows: \`recordId\` is "${recordId}" and "${pk}" is "${named}".`);
        }
        if (recordId && !named) {
            const kind = table.columns.find(column => column.key === pk)?.type.kind;
            const numeric = kind !== undefined && ["smallint", "integer", "smallserial", "serial"].includes(kind);
            values[pk] = numeric && /^-?\d+$/.test(recordId) ? Number(recordId) : recordId;
        }
        return named || recordId;
    };

    // ── Tenancy ─────────────────────────────────────────────────────────

    /** The rows of the membership table that say which tenants the caller is in. */
    const memberships = async (caller: ReviewCaller, table: TableDescriptor, tenantId?: unknown): Promise<unknown[]> => {
        const tenant = tenantOf(table);
        if (!tenant || isTenantClaimSource(tenant.from)) return [];
        const { table: slug, userField, tenantField } = tenant.from.membership;
        // A membership may name its tenant by a belongsTo; a row carries that
        // as its foreign key, under the key of that column.
        const link = related(caller)(slug)?.relations.find(relation => relation.name === tenantField);
        const tenantKey = link?.kind === "belongsTo" ? link.localField : tenantField;
        const rows = await caller.driver.fetchCollection({
            path: slug,
            filter: {
                [userField]: ["==", caller.uid],
                ...(tenantId !== undefined ? { [tenantKey]: ["==", tenantId] } : {})
            },
            limit: tenantId !== undefined ? 1 : MEMBERSHIP_CAP + 1
        });
        return [...new Set(rows.map(row => idOf(row[tenantKey])).filter(value => !isBlank(value)))];
    };

    const bypassesTenancy = (caller: ReviewCaller, table: TableDescriptor): boolean => {
        const tenant = tenantOf(table);
        return !tenant || caller.roles.some(role => tenant.bypassRoles.includes(role));
    };

    /**
     * The values of a proposal with its tenant settled as the proposer's own
     * write would settle it.
     *
     * It cannot wait for the approval: the driver stamps an insert with the
     * tenant of whoever writes it, which there is the reviewer, and a reviewer
     * who sees every tenant is held to none.
     */
    const settleTenant = async (
        caller: ReviewCaller,
        table: TableDescriptor,
        operation: StagedChangeOperation,
        data: Row,
        before: Row | null
    ): Promise<Row> => {
        const tenant = tenantOf(table);
        if (!tenant || operation === "delete") return data;
        // The tenant column under its relation's name is the same column.
        const link = table.relations.find(relation => relation.kind === "belongsTo" && relation.localField === tenant.field);
        const values = { ...data };
        if (link && link.name in values && link.name !== tenant.field) {
            if (tenant.field in values && String(idOf(values[tenant.field])) !== String(idOf(values[link.name]))) {
                throw new ApiError(400, "TENANT_MISMATCH", `"${link.name}" and "${tenant.field}" are the same column, and this change gives them different values.`);
            }
            values[tenant.field] = idOf(values[link.name]);
            delete values[link.name];
        }
        if (operation === "update" && !(tenant.field in values)) return values;
        // Whether a named tenant is the row's own is something about the row,
        // so a credential that may not read it is answered the same for each.
        if (operation === "update" && !grants(caller, "data:read", table.slug)) {
            const message = `"${tenant.field}" is the tenant of the row, and this credential may not read "${table.slug}". Leave it out.`;
            throw new ApiError(400, "TENANT_IMMUTABLE", message, { violations: [{ field: tenant.field, code: "TENANT_IMMUTABLE", message }] });
        }

        const bypass = bypassesTenancy(caller, table);
        let callerTenants: unknown[] = [];
        if (!bypass) {
            if (isTenantClaimSource(tenant.from)) {
                const claim = caller.claims[tenant.from.claim];
                callerTenants = isBlank(claim) ? [] : [claim];
            } else {
                const named = idOf(values[tenant.field]);
                callerTenants = await memberships(caller, table, isBlank(named) ? undefined : named);
            }
        }
        const decision = resolveTenantWrite({
            tenant,
            values,
            status: operation === "insert" ? "new" : "existing",
            callerTenants,
            bypass,
            ...(before ? { previousValues: before } : {}),
            slug: table.slug
        });
        if (decision.refusal) {
            const { code, field, message } = decision.refusal;
            throw new ApiError(400, code, message, { violations: [{ field, code, message }] });
        }
        // A caller who works across tenants has none of their own to stamp.
        if (isBlank(decision.values[tenant.field])) {
            throw new ApiError(400, "TENANT_REQUIRED", `Rows of "${table.slug}" belong to a tenant. Name it in "${tenant.field}".`,
                { violations: [{ field: tenant.field, code: "TENANT_REQUIRED", message: "Name the tenant the row belongs to." }] });
        }
        return decision.values;
    };

    /**
     * An insert's values without the tenant {@link settleTenant} stamped,
     * where nobody writes that column themselves (`.readOnly()`): what the
     * write rules judged when it was proposed. A tenant a caller can write is
     * left in and judged like any other value.
     */
    const asSubmitted = (caller: ReviewCaller, table: TableDescriptor, change: StagedChange): Row | null => {
        const tenant = tenantOf(table);
        if (!tenant || change.operation !== "insert" || !change.proposed_data) return change.proposed_data;
        if (!restrictedKeys(table, { roles: caller.roles }, "write").refused.has(tenant.field)) return change.proposed_data;
        return Object.fromEntries(Object.entries(change.proposed_data).filter(([key]) => key !== tenant.field));
    };

    // ── What a caller may see of a change ───────────────────────────────

    /**
     * The relations a change sets by name. A row does not carry them, so a
     * read of the row asks for them.
     */
    const relationsSet = (table: TableDescriptor, change: Pick<StagedChange, "proposed_data">) =>
        table.relations.filter(relation => change.proposed_data !== null && relation.name in change.proposed_data);

    /** The relations of {@link relationsSet} whose links are rows elsewhere. A `belongsTo` is a column of this one. */
    const linksSet = (table: TableDescriptor, change: Pick<StagedChange, "proposed_data">): string[] =>
        relationsSet(table, change).filter(relation => relation.kind !== "belongsTo").map(relation => relation.name).sort();

    /**
     * A row as a snapshot holds it: JSON values, and each relation the change
     * sets under its name as the ids it links, the shape a proposal sets it in.
     * A row read for the caller leaves out links into a table their credential
     * may not read, as an `include` of them is refused.
     */
    const snapshotOf = (caller: ReviewCaller, table: TableDescriptor, change: Pick<StagedChange, "proposed_data">, row: Row, readBy: "caller" | "server"): Row => {
        const out = plainRow(row);
        for (const relation of relationsSet(table, change)) {
            if (relation.kind === "belongsTo") {
                if (relation.localField in out) out[relation.name] = out[relation.localField];
                continue;
            }
            if (readBy === "caller" && !grants(caller, "data:read", relation.target)) delete out[relation.name];
            const linked = out[relation.name];
            if (linked === undefined) continue;
            const primaryKey = related(caller)(relation.target)?.primaryKey ?? [];
            const key = (item: unknown): unknown => typeof item !== "object" || item === null || primaryKey.length !== 1
                ? idOf(item)
                : Reflect.get(item, primaryKey[0]);
            out[relation.name] = Array.isArray(linked)
                ? linked.map(key).sort((a, b) => String(a).localeCompare(String(b), "en", { numeric: true }))
                : key(linked);
        }
        return out;
    };

    /** The rows changes address, read once per request through one reader. */
    interface ChangeRows {
        /** The row an update or delete addresses; null when the reader does not find it. */
        of(change: StagedChange): Promise<Row | null>;
        /** Read the rows of these changes together. */
        load(changes: readonly StagedChange[]): Promise<void>;
    }

    const rowsThrough = (caller: ReviewCaller, reader: RowReader, readBy: "caller" | "server"): ChangeRows => {
        const rows = new Map<string, Promise<Row | null>>();
        const groupOf = (change: StagedChange, table: TableDescriptor) => `${table.slug}\n${linksSet(table, change).join(",")}`;
        return {
            async of(change) {
                if (change.target_record_id === null) return null;
                const table = servedTable(caller, change.collection_slug);
                const key = `${groupOf(change, table)}\n${change.target_record_id}`;
                const read = rows.get(key) ??
                    reader.one(table.slug, change.target_record_id, linksSet(table, change)).then(row => row ?? null);
                rows.set(key, read);
                const row = await read;
                return row ? snapshotOf(caller, table, change, row, readBy) : null;
            },
            async load(changes) {
                const wanted = new Map<string, { table: TableDescriptor; include: string[]; ids: Set<string> }>();
                for (const change of changes) {
                    if (change.operation === "insert" || change.target_record_id === null) continue;
                    const table = servedTable(caller, change.collection_slug);
                    const group = groupOf(change, table);
                    if (rows.has(`${group}\n${change.target_record_id}`)) continue;
                    const entry = wanted.get(group) ?? { table, include: linksSet(table, change), ids: new Set<string>() };
                    entry.ids.add(change.target_record_id);
                    wanted.set(group, entry);
                }
                for (const [group, { table, include, ids }] of wanted) {
                    // A composite key is addressed whole, one row at a time.
                    if (table.primaryKey.length !== 1) continue;
                    const [pk] = table.primaryKey;
                    for (const page of chunks([...ids], SCAN_PAGE)) {
                        // One id its column cannot hold fails the whole list;
                        // each is then read alone.
                        const found = await reader.many(table.slug, pk, page, include).catch(() => undefined);
                        if (!found) continue;
                        const byId = new Map(found.map(row => [String(row[pk]), row]));
                        for (const id of page) rows.set(`${group}\n${id}`, Promise.resolve(byId.get(id) ?? null));
                    }
                }
            }
        };
    };

    /** What the caller's own driver reads: their row-level security, their hooks, their masks. */
    const readerOf = ({ driver }: ReviewCaller): RowReader => ({
        one: (path, id, include) => driver.fetchOne({ path, id, ...(include.length > 0 ? { include } : {}) }),
        many: (path, primaryKey, ids, include) => driver.fetchCollection({
            path,
            filter: { [primaryKey]: ["in", ids] },
            limit: ids.length,
            ...(include.length > 0 ? { include } : {})
        })
    });

    /** One request's reads, shared by its changes. */
    interface Lookup {
        /** The rows as the caller reads them. */
        seen: ChangeRows;
        /** The rows as the server reads them, whoever calls. */
        served: ChangeRows;
        /** Whether the caller reaches the tenant an insert would write into. */
        inTenant(table: TableDescriptor, tenantId: unknown): Promise<boolean>;
    }

    const lookupFor = (caller: ReviewCaller): Lookup => {
        const tenants = new Map<string, Promise<boolean>>();
        return {
            seen: rowsThrough(caller, readerOf(caller), "caller"),
            served: rowsThrough(caller, server, "server"),
            inTenant(table, tenantId) {
                const key = `${table.slug}\n${String(tenantId)}`;
                const known = tenants.get(key);
                if (known) return known;
                const tenant = tenantOf(table);
                const answer = !tenant || bypassesTenancy(caller, table)
                    ? Promise.resolve(true)
                    : isBlank(tenantId)
                        ? Promise.resolve(false)
                        : isTenantClaimSource(tenant.from)
                            ? Promise.resolve(String(caller.claims[tenant.from.claim] ?? "") === String(tenantId))
                            : memberships(caller, table, tenantId).then(found => found.some(id => String(id) === String(tenantId)));
                tenants.set(key, answer);
                return answer;
            }
        };
    };

    const isOwn = (caller: ReviewCaller, change: StagedChange): boolean =>
        change.actor_id !== null && caller.ids.includes(change.actor_id);

    /** Whether the caller sees every row of the table whatever its policies: the `admin` role, past tenancy. */
    const seesEveryRow = (caller: ReviewCaller, table: TableDescriptor): boolean =>
        caller.roles.includes("admin") && bypassesTenancy(caller, table);

    /**
     * Whether the caller's row-level security would show them the row an
     * insert proposes. There is no row to ask the database about, so the
     * table's rules are judged on the proposed values, and what cannot be
     * judged here counts as no: raw SQL, a lookup in another table, a column
     * the proposal leaves to its default, policies kept outside Corabase.
     */
    const wouldRead = (caller: ReviewCaller, table: TableDescriptor, values: Row): boolean => {
        if (table.rls.posture === "unmanaged") return true;
        if (table.rls.posture === "external") return false;
        const row: Row = { ...values };
        for (const relation of table.relations) {
            if (relation.kind === "belongsTo" && relation.name in values && !(relation.localField in values)) {
                row[relation.localField] = idOf(values[relation.name]);
            }
        }
        // A rule may name a column by its key or its SQL name.
        for (const column of table.columns) if (column.key in row) row[column.column] = row[column.key];
        return checkTableOperation(table, { uid: caller.uid, roles: caller.roles }, "select", { row, onUnknown: "deny" });
    };

    /**
     * Whether a reviewer may be shown a change: whether they could read the
     * row it is about. A row that is gone, or hidden from them, are the same
     * answer to their driver, so such a change is left to an administrator
     * rather than shown to someone it may have been hidden from.
     */
    const maySee = async (caller: ReviewCaller, change: StagedChange, lookup: Lookup): Promise<boolean> => {
        if (isOwn(caller, change) || change.reviewed_by === caller.uid) return true;
        const table = servedTable(caller, change.collection_slug);
        if (seesEveryRow(caller, table)) return true;
        if (change.operation !== "insert") return await lookup.seen.of(change) !== null;
        const tenant = tenantOf(table);
        if (tenant && !await lookup.inTenant(table, idOf(change.proposed_data?.[tenant.field]))) return false;
        return wouldRead(caller, table, change.proposed_data ?? {});
    };

    /**
     * A row as a read hands it to this caller: the columns they may not read
     * left out, the masked ones masked. For values that came from the store.
     */
    const asRead = (caller: ReviewCaller, table: TableDescriptor, row: Row): Row => {
        const viewer = { roles: caller.roles };
        const masks = new Map(maskedColumns(table, viewer).map(column => [column.key, column.access?.mask]));
        const { refused } = restrictedKeys(table, viewer, "read", related(caller));
        return Object.fromEntries(Object.entries(row).flatMap(([key, value]) => {
            const mask = masks.get(key);
            if (mask) return [[key, maskValue(mask, value)]];
            return refused.has(key) ? [] : [[key, value]];
        }));
    };

    const sameAt = (key: string, a: Row, b: Row): boolean => canonical(a[key]) === canonical(b[key]);

    /** The columns, and the links a change sets, whose value differs between two reads, among those both hold. */
    const movedFields = (table: TableDescriptor, change: StagedChange, before: Row, now: Row): string[] =>
        [...table.columns.map(column => column.key), ...linksSet(table, change)]
            .filter(key => key in before && key in now && !sameAt(key, before, now));

    /**
     * Why this change cannot be applied to the row as it is, or undefined when
     * it can. `seen` is the row as the caller reads it, `served` as the server
     * does: the one the snapshot is compared with, where there are both.
     */
    const conflictOf = (caller: ReviewCaller, table: TableDescriptor, change: StoredChange, seen: Row | null, served: Row | null): StagedChangeConflict | undefined => {
        if (change.operation === "insert") return undefined;
        if (!seen) return { reason: "missing", fields: [], current: null };
        if (!change.before_data) return { reason: "unseen", fields: [], current: seen };
        if (change.baseline_data && served) {
            const moved = movedFields(table, change, change.baseline_data, served);
            if (moved.length === 0) return undefined;
            // A column they may not read at all still moved; it goes unnamed.
            const visible = asRead(caller, table, served);
            return { reason: "changed", fields: moved.filter(key => key in visible), current: seen };
        }
        // A table the server's own identity does not read: what the proposer
        // saw is all there is, and a field they did not see has no answer.
        const before = asRead(caller, table, change.before_data);
        const blind = Object.keys(change.proposed_data ?? {}).some(key => !(key in (change.before_data ?? {})));
        if (blind) return { reason: "unseen", fields: [], current: seen };
        const fields = movedFields(table, change, before, seen);
        return fields.length > 0 ? { reason: "changed", fields, current: seen } : undefined;
    };

    /**
     * The row a change was proposed against, as this caller may see it.
     *
     * The server's snapshot holds more than a read shows them. Their column
     * rules are applied to it, and for what an `afterRead` hook does, their own
     * read of the row now is the measure: a field it shows as the server's read
     * does is one no hook alters for them. One it shows otherwise is shown as
     * they read it while it has not moved, and left out once it has.
     */
    const beforeAs = (caller: ReviewCaller, table: TableDescriptor, change: StoredChange, seen: Row | null, served: Row | null): Row | null => {
        const { before_data: before, baseline_data: baseline } = change;
        if (!before) return null;
        if (!baseline || !seen || !served) return asRead(caller, table, before);
        const then = asRead(caller, table, baseline);
        const now = asRead(caller, table, served);
        return Object.fromEntries(Object.entries(then).flatMap(([key, value]) => {
            if (!(key in seen)) return [];
            if (sameAt(key, seen, now)) return [[key, value]];
            return sameAt(key, baseline, served) ? [[key, seen[key]]] : [];
        }));
    };

    /** A change as this caller may see it. */
    const present = async (caller: ReviewCaller, change: StoredChange, lookup: Lookup): Promise<StagedChange> => {
        const table = servedTable(caller, change.collection_slug);
        const reads = grants(caller, "data:read", change.collection_slug);
        const { baseline_data: _server, ...sent } = change;
        const addressed = reads && change.operation !== "insert";
        const seen = addressed ? await lookup.seen.of(change) : null;
        const served = addressed ? await lookup.served.of(change) : null;
        const shown: StagedChange = { ...sent, before_data: reads ? beforeAs(caller, table, change, seen, served) : null };

        const own = isOwn(caller, change);
        const hidden = new Set<string>();
        // What they proposed themselves is theirs to read back.
        if (change.proposed_data && !own) {
            const { refused } = restrictedKeys(table, { roles: caller.roles }, "read", related(caller));
            for (const key of Object.keys(change.proposed_data)) if (refused.has(key)) hidden.add(key);
        }
        // Setting a relation replaces every link it has. Links to rows they
        // cannot read are links they would remove unseen.
        for (const key of seen && served ? linksSet(table, change) : []) {
            const links = served?.[key];
            const known = new Set((Array.isArray(seen?.[key]) ? seen[key] : [seen?.[key]]).map(String));
            if ((Array.isArray(links) ? links : isBlank(links) ? [] : [links]).some(link => !known.has(String(link)))) hidden.add(key);
        }
        if (hidden.size > 0) {
            shown.hidden_fields = [...hidden];
            if (!own) shown.proposed_data = Object.fromEntries(Object.entries(change.proposed_data ?? {}).filter(([key]) => !hidden.has(key)));
        }
        if (change.status === "pending" && addressed) {
            const conflict = conflictOf(caller, table, change, seen, served);
            if (conflict) shown.conflict = conflict;
        }
        return shown;
    };

    const presentAll = async (caller: ReviewCaller, changes: readonly StoredChange[], lookup: Lookup): Promise<StagedChange[]> => {
        const readable = changes.filter(change => grants(caller, "data:read", change.collection_slug));
        await lookup.seen.load(readable);
        await lookup.served.load(readable);
        const out: StagedChange[] = [];
        for (const change of changes) out.push(await present(caller, change, lookup));
        return out;
    };

    // ── Listing ─────────────────────────────────────────────────────────

    const filterFor = (caller: ReviewCaller, input: Pick<ListInput, "collection" | "status">) => {
        if (input.collection !== undefined) reviewOf(input.collection);
        const status = STAGED_CHANGE_STATUSES.find(known => known === input.status);
        if (input.status !== undefined && !status) {
            throw new ApiError(400, "BAD_REQUEST", "`status` is \"pending\", \"approved\" or \"rejected\".");
        }
        const reviewable = [...reviews.entries()]
            .filter(([slug, review]) => isReviewer(caller.roles, review) && grants(caller, "data:read", slug))
            .map(([slug]) => slug);
        return {
            reviewable,
            actorIds: caller.ids,
            ...(input.collection !== undefined ? { collection: input.collection } : {}),
            ...(status ? { status } : {})
        };
    };

    /** The changes a caller may see, newest first: a page of them, and how many there are. */
    const visibleChanges = async (caller: ReviewCaller, input: ListInput, lookup: Lookup) => {
        const filter = filterFor(caller, input);
        const slugs = filter.collection !== undefined ? filter.reviewable.filter(slug => slug === filter.collection) : filter.reviewable;
        if (slugs.every(slug => seesEveryRow(caller, servedTable(caller, slug)))) {
            const { changes, total } = await store.list({ ...filter, limit: input.limit, offset: input.offset });
            return { changes, total, truncated: false };
        }
        const seen: StoredChange[] = [];
        let offset = 0;
        let total = Infinity;
        while (offset < total && offset < SCAN_LIMIT) {
            const page = await store.list({ ...filter, limit: SCAN_PAGE, offset });
            total = page.total;
            if (page.changes.length === 0) break;
            await lookup.seen.load(page.changes);
            for (const change of page.changes) if (await maySee(caller, change, lookup)) seen.push(change);
            offset += page.changes.length;
        }
        return {
            changes: seen.slice(input.offset, input.offset + input.limit),
            total: seen.length,
            truncated: offset < total
        };
    };

    // ── Deciding ────────────────────────────────────────────────────────

    /**
     * Check that the caller may decide every change, and that each is still
     * pending, before anything is written.
     *
     * Deciding needs the data scope applying the change needs, whichever way
     * it is decided. Approving a change the caller proposed is refused unless
     * `allowSelfApproval` is set, and so is approving values they cannot see.
     */
    const assertDecidable = async (caller: ReviewCaller, changes: readonly StoredChange[], action: "approve" | "reject", lookup: Lookup) => {
        for (const change of changes) {
            const review = reviews.get(change.collection_slug);
            if (!review || !isReviewer(caller.roles, review)) {
                throw new ApiError(403, "NOT_A_REVIEWER", `You do not review "${change.collection_slug}".`);
            }
            // Asked for by id, a change the queue does not list is not there.
            if (!await maySee(caller, change, lookup)) throw new ApiError(404, "NOT_FOUND", `No staged change ${change.id}.`);
            if (!grants(caller, scopeForOperation(change.operation), change.collection_slug)) {
                const wanted = `${scopeForOperation(change.operation)}:${change.collection_slug}`;
                const verb = action === "approve" ? "Approving" : "Rejecting";
                throw new ApiError(403, "SCOPE_MISSING", `${verb} decides a write to "${change.collection_slug}", and this credential does not hold "${wanted}".`,
                    { requiredScope: wanted });
            }
            if (action === "approve" && config.allowSelfApproval !== true && isOwn(caller, change)) {
                throw new ApiError(403, "SELF_APPROVAL", `You proposed change ${change.id}; another reviewer approves it.`);
            }
            if (change.status !== "pending") {
                throw new ApiError(409, "ALREADY_DECIDED", `Change ${change.id} was already ${change.status}.`);
            }
            if (action === "approve") {
                const { hidden_fields: hidden } = await present(caller, change, lookup);
                if (hidden) {
                    throw new ApiError(403, "CHANGE_NOT_FULLY_VISIBLE",
                        `Change ${change.id} sets ${hidden.map(field => `"${field}"`).join(", ")}, which you may not read in full. Someone who can read it approves it.`,
                        { changeId: change.id, fields: hidden });
                }
            }
        }
    };

    /** Answer the conflict that keeps a change from being applied, if there is one. */
    const refuseConflict = (change: StagedChange, conflict: StagedChangeConflict | undefined) => {
        if (!conflict) return;
        const row = `Row "${change.target_record_id}" in "${change.collection_slug}"`;
        const named = conflict.fields.length > 0 ? ` (${conflict.fields.map(key => `'${key}'`).join(", ")})` : "";
        const what = conflict.reason === "missing"
            ? `${row}, which change ${change.id} addresses, is no longer there.`
            : conflict.reason === "unseen"
                ? `${row} could not be read in full by whoever proposed change ${change.id}, so there is nothing to compare it with.`
                : `${row} has changed since change ${change.id} was proposed${named}.`;
        throw new ApiError(409, "STALE_CHANGE", `${what} Reject it, or ask for a new proposal.`,
            { changeId: change.id, reason: conflict.reason, fields: conflict.fields });
    };

    /** Refuse a change whose locked row is not the one that was just compared with its snapshot. */
    const assertUnmoved = (table: TableDescriptor, change: StagedChange, compared: Row | undefined, stored: Row | null | undefined) => {
        if (!stored || !compared) return refuseConflict(change, { reason: "missing", fields: [], current: null });
        const current = plainRow(stored);
        const fields = movedFields(table, change, compared, current);
        refuseConflict(change, fields.length > 0 ? { reason: "changed", fields, current } : undefined);
    };

    /**
     * Apply approved changes in one transaction, under the reviewer's own
     * driver: each held to the write rules with the reviewer's roles, and to
     * its row being as it was proposed.
     */
    const apply = async (caller: ReviewCaller, changes: readonly StoredChange[]) => {
        const { driver } = caller;
        if (!driver.batchWrite) {
            throw new ApiError(501, "BATCH_UNSUPPORTED", "This backend's data driver cannot apply changes as one transaction.");
        }
        // Read again rather than from the request's lookup, which may be older
        // than the claim.
        const fresh = lookupFor(caller);
        const compared = new Map<string, Row>();
        for (const change of changes) {
            const table = servedTable(caller, change.collection_slug);
            assertWritable(caller, table, change.operation, asSubmitted(caller, table, change));
            if (change.proposed_data) assertRelationWriteScopes(caller.scopes, change.proposed_data, table, related(caller));
            if (change.operation === "insert") continue;
            // The caller's own read comes first: whatever moves after it is
            // caught by the comparison below or by the one on the locked row.
            const seen = await fresh.seen.of(change);
            refuseConflict(change, conflictOf(caller, table, change, seen, await fresh.served.of(change)));
            if (seen) compared.set(change.id, seen);
        }
        // The check above reads before the batch opens; a driver that honours
        // row preconditions holds the locked row, inside the batch, to that
        // read, so no write to the row can land between the check and the
        // approved write. It is the caller's read, as the locked row is.
        const atomic = driver.checksRowPreconditions === true;
        const operations = changes.map((change): BatchWriteOperation => {
            const table = servedTable(caller, change.collection_slug);
            const values = change.proposed_data ?? undefined;
            // A table's data path is its slug; the driver resolves the table from it.
            if (change.operation === "insert") {
                // Its id, when it asked for one, is among its values.
                return { path: change.collection_slug, op: "create", values };
            }
            const base = {
                path: change.collection_slug,
                id: change.target_record_id,
                ...(atomic ? { precondition: { lock: true, check: (stored: Row | undefined) => assertUnmoved(table, change, compared.get(change.id), stored) } } : {})
            };
            return change.operation === "delete" ? { ...base, op: "delete" } : { ...base, op: "update", values };
        });
        try {
            await driver.batchWrite({ operations });
        } catch (error) {
            // The batch names the failing operation in a wrapper; a stale row
            // is answered as the 409 the check threw, not as a batch failure.
            if (error instanceof Error && error.cause instanceof ApiError && error.cause.code === "STALE_CHANGE") throw error.cause;
            throw error;
        }
    };

    return {
        async propose(caller, input) {
            await prepare(caller);
            const { slug, review } = reviewOf(input.collection);
            const op = STAGED_CHANGE_OPERATIONS.find(known => known === input.operation);
            if (!op) throw new ApiError(400, "INVALID_STAGED_CHANGE", "`operation` is \"insert\", \"update\" or \"delete\".");
            const table = servedTable(caller, slug);
            if (!mayPropose(caller.roles, review, op)) {
                throw new ApiError(403, "MAY_NOT_PROPOSE", `You may not propose a ${op} on "${slug}".`);
            }
            const recordId = typeof input.recordId === "string" || typeof input.recordId === "number" ? String(input.recordId) : "";
            if (op !== "insert" && !recordId) {
                throw new ApiError(400, "INVALID_STAGED_CHANGE", `A proposed ${op} names the row it changes: \`recordId\`.`);
            }
            let data: Row | null = null;
            if (op !== "delete") {
                if (typeof input.data !== "object" || input.data === null || Array.isArray(input.data)) {
                    throw new ApiError(400, "INVALID_STAGED_CHANGE", `A proposed ${op} carries the values it writes: \`data\`, an object.`);
                }
                data = Object.fromEntries(Object.entries(input.data));
            }
            // Before anything is said of the table's columns.
            assertMayStage(caller, table, op, data);
            if (data) {
                // A write names a column by its key, or a relation by its name (a
                // belongsTo takes the target's id), as REST takes it.
                const known = new Set([...table.columns.map(column => column.key), ...table.relations.map(relation => relation.name)]);
                const unknown = Object.keys(data).filter(key => !known.has(key));
                if (unknown.length > 0) {
                    throw new ApiError(400, "UNKNOWN_FIELD", `"${slug}" has no column ${unknown.map(key => `"${key}"`).join(", ")}.`, { fields: unknown });
                }
                if (holdsBatchRef(data)) {
                    throw new ApiError(400, "INVALID_STAGED_CHANGE",
                        "A proposed change may not hold a `$ref`: it is approved on its own, so there is no earlier operation for one to name.");
                }
            }
            const target = op === "insert" ? settleInsertId(table, recordId, data ?? {}) : recordId;
            // What the proposer may write, by the rules REST would hold them to:
            // a proposal is not a way to set a column their own write could not.
            assertWritable(caller, table, op, data);

            // The row as the proposer reads it, through their own row-level
            // security: the snapshot an approval compares the row with. A
            // column served to them masked is left out, since the mask is not
            // what the row holds.
            //
            // A credential without `data:read` on the table is answered the
            // same whether the row exists or not, so proposing is no way to
            // probe for rows. A change whose row it could not read stays
            // without a snapshot, and its approval answers `STALE_CHANGE`.
            //
            // Beside it goes the row as the server reads it, which is what a
            // later read is compared with.
            const readable = grants(caller, "data:read", slug);
            let before: Row | null = null;
            let baseline: Row | null = null;
            if (op !== "insert") {
                const setting = { proposed_data: data };
                const row = await caller.driver.fetchOne({ path: slug, id: recordId, include: linksSet(table, setting) });
                if (row) {
                    const masked = new Set(maskedColumns(table, { roles: caller.roles }).map(column => column.key));
                    before = Object.fromEntries(Object.entries(snapshotOf(caller, table, setting, row, "caller")).filter(([key]) => !masked.has(key)));
                    const served = await server.one(slug, recordId, linksSet(table, setting));
                    baseline = served ? snapshotOf(caller, table, setting, served, "server") : null;
                } else if (readable) {
                    throw new ApiError(404, "NOT_FOUND", `No row "${recordId}" in "${slug}".`);
                }
            }
            if (data) data = await settleTenant(caller, table, op, data, before);

            const limit = config.maxPendingPerProposer ?? MAX_PENDING;
            if (await store.countPending(caller.actor.id) >= limit) {
                throw new ApiError(429, "TOO_MANY_PENDING", `You have ${limit} changes waiting for review, the most one proposer may have. Propose more once some are decided.`);
            }

            const change = await store.insert({
                collection_slug: slug,
                operation: op,
                target_record_id: target || null,
                before_data: before,
                baseline_data: baseline,
                proposed_data: data,
                actor_type: caller.actor.type,
                actor_id: caller.actor.id,
                actor_label: caller.actor.label,
                reason: optionalText(input.reason)
            });
            // The proposer just read the row: no conflict to look for.
            const { baseline_data: _server, ...sent } = change;
            return { ...sent, before_data: readable ? change.before_data : null };
        },

        async list(caller, input) {
            await prepare(caller);
            const lookup = lookupFor(caller);
            const { changes, total, truncated } = await visibleChanges(caller, input, lookup);
            return {
                data: await presentAll(caller, changes, lookup),
                meta: {
                    total,
                    limit: input.limit,
                    offset: input.offset,
                    hasMore: input.offset + changes.length < total,
                    ...(truncated ? { truncated: true } : {})
                }
            };
        },

        async count(caller, input) {
            await prepare(caller);
            const { total } = await visibleChanges(caller, { ...input, limit: 0, offset: 0 }, lookupFor(caller));
            return total;
        },

        /**
         * Claim the changes (so two reviewers cannot both apply one), then for
         * an approval apply them; an approval whose write fails is put back to
         * pending and the failure answered.
         */
        async decide(caller, ids, action, note) {
            await prepare(caller);
            // A key is how an agent calls; the queue exists so a person decides.
            if (caller.automated && config.allowApiKeyDecisions !== true) {
                throw new ApiError(403, "HUMAN_REVIEW_REQUIRED",
                    "Staged changes are approved and rejected by a signed-in person, not with an API key. " +
                    "Set `allowApiKeyDecisions` in the review configuration to let keys decide.");
            }
            const changes = await store.getMany(ids);
            if (changes.length !== ids.length) {
                const found = new Set(changes.map(change => change.id));
                throw new ApiError(404, "NOT_FOUND", `No staged change ${ids.find(id => !found.has(id.toLowerCase()))}.`);
            }
            const lookup = lookupFor(caller);
            await lookup.seen.load(changes);
            await assertDecidable(caller, changes, action, lookup);
            const claimed = await store.decide(ids, {
                status: action === "approve" ? "approved" : "rejected",
                reviewedBy: caller.uid,
                note: optionalText(note)
            });
            if (claimed.length !== changes.length) {
                await store.reopen(claimed.map(change => change.id));
                throw new ApiError(409, "ALREADY_DECIDED", "Another reviewer decided one of these changes first. Reload the queue.");
            }
            if (action === "approve") {
                try {
                    await apply(caller, changes);
                } catch (error) {
                    await store.reopen(claimed.map(change => change.id));
                    throw error;
                }
            }
            const order = new Map(ids.map((id, index) => [id.toLowerCase(), index]));
            return presentAll(caller, claimed.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0)), lookup);
        }
    };
}
