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
import { maskedColumns, maskValue, resolveTenantWrite, restrictedKeys, tenantOf } from "@corabase/common";
import { ApiError } from "@corabase/server/functions";
// The API boundary's write rules, the ones REST, the socket and MCP apply to a
// body before it reaches the driver. `batchWrite` applies none of them.
import {
    assertFieldOpsValid,
    assertNoFieldOpsOnCreate,
    assertRelationWriteScopes,
    assertWriteRequestValid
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
import type { StagedChangeStore } from "./store";

/** The longest `reason` or `note` kept. */
const MAX_TEXT_LENGTH = 2000;
/** How many changes a listing reads at a time while it judges which the caller may see. */
const SCAN_PAGE = 200;
/** How many it looks through before it says the answer is truncated. */
const SCAN_LIMIT = 1000;
/** Memberships read to find a proposer's tenants, as the Postgres driver caps its own lookup. */
const MEMBERSHIP_CAP = 100;

type Row = Record<string, unknown>;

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

/**
 * The review queue's rules over one store.
 *
 * @group Review
 */
export function createReviewService(config: ReviewConfig, store: StagedChangeStore): ReviewService {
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
        await store.ensureTable();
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
        const held = caller.scopes.flatMap(scope =>
            scope === STAGE_SCOPE || scope.startsWith(`${STAGE_SCOPE}:`) ? [scope, scope.replace(STAGE_SCOPE, "data:write")] : [scope]);
        assertRelationWriteScopes(held, data, table, related(caller));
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

    /** A caller's reads, shared by the changes of one request. */
    interface Lookup {
        /** The row an update or delete addresses, as the caller reads it; null when they cannot. */
        row(change: StagedChange): Promise<Row | null>;
        /** Read the rows of these changes together. */
        load(changes: readonly StagedChange[]): Promise<void>;
        /** Whether the caller reaches the tenant an insert would write into. */
        inTenant(table: TableDescriptor, tenantId: unknown): Promise<boolean>;
    }

    const lookupFor = (caller: ReviewCaller): Lookup => {
        const rows = new Map<string, Promise<Row | null>>();
        const tenants = new Map<string, Promise<boolean>>();
        const keyOf = (change: StagedChange) => `${change.collection_slug}\n${change.target_record_id}`;
        const one = (slug: string, id: string): Promise<Row | null> =>
            caller.driver.fetchOne({ path: slug, id }).then(row => row ? plainRow(row) : null);
        const lookup: Lookup = {
            row(change) {
                if (change.target_record_id === null) return Promise.resolve(null);
                const key = keyOf(change);
                const known = rows.get(key);
                if (known) return known;
                const read = one(change.collection_slug, change.target_record_id);
                rows.set(key, read);
                return read;
            },
            async load(changes) {
                const wanted = new Map<string, Set<string>>();
                for (const change of changes) {
                    if (change.operation === "insert" || change.target_record_id === null || rows.has(keyOf(change))) continue;
                    const ids = wanted.get(change.collection_slug) ?? new Set<string>();
                    wanted.set(change.collection_slug, ids.add(change.target_record_id));
                }
                for (const [slug, ids] of wanted) {
                    const primaryKey = caller.tables?.find(table => table.slug === slug)?.primaryKey ?? [];
                    // A composite key is addressed whole, one row at a time.
                    if (primaryKey.length !== 1) continue;
                    const [pk] = primaryKey;
                    for (const page of chunks([...ids], SCAN_PAGE)) {
                        const found = await caller.driver
                            .fetchCollection({ path: slug, filter: { [pk]: ["in", page] }, limit: page.length })
                            // One id its column cannot hold fails the whole
                            // list; each is then read alone.
                            .catch(() => undefined);
                        if (!found) continue;
                        const byId = new Map(found.map(row => [String(row[pk]), plainRow(row)]));
                        for (const id of page) rows.set(`${slug}\n${id}`, Promise.resolve(byId.get(id) ?? null));
                    }
                }
            },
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
        return lookup;
    };

    const isOwn = (caller: ReviewCaller, change: StagedChange): boolean =>
        change.actor_id !== null && caller.ids.includes(change.actor_id);

    /** Whether the caller sees every row of the table whatever its policies: the `admin` role, past tenancy. */
    const seesEveryRow = (caller: ReviewCaller, table: TableDescriptor): boolean =>
        caller.roles.includes("admin") && bypassesTenancy(caller, table);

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
        if (change.operation !== "insert") return await lookup.row(change) !== null;
        const tenant = tenantOf(table);
        return !tenant || lookup.inTenant(table, idOf(change.proposed_data?.[tenant.field]));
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

    /** The columns whose value now differs from the snapshot, among those both hold. */
    const movedFields = (table: TableDescriptor, before: Row, stored: Row): string[] => table.columns
        .map(column => column.key)
        .filter(key => key in before && key in stored && canonical(before[key]) !== canonical(stored[key]));

    /** Why this change cannot be applied to the row as it is, or undefined when it can. */
    const conflictOf = (caller: ReviewCaller, table: TableDescriptor, change: StagedChange, stored: Row | null): StagedChangeConflict | undefined => {
        if (change.operation === "insert") return undefined;
        if (!stored) return { reason: "missing", fields: [], current: null };
        const current = plainRow(stored);
        if (!change.before_data) return { reason: "unseen", fields: [], current };
        const fields = movedFields(table, asRead(caller, table, change.before_data), stored);
        return fields.length > 0 ? { reason: "changed", fields, current } : undefined;
    };

    /** A change as this caller may see it. */
    const present = async (caller: ReviewCaller, change: StagedChange, lookup: Lookup): Promise<StagedChange> => {
        const table = servedTable(caller, change.collection_slug);
        const reads = grants(caller, "data:read", change.collection_slug);
        const shown: StagedChange = {
            ...change,
            before_data: reads && change.before_data ? asRead(caller, table, change.before_data) : null
        };
        // What they proposed themselves is theirs to read back.
        if (change.proposed_data && !isOwn(caller, change)) {
            const { refused } = restrictedKeys(table, { roles: caller.roles }, "read", related(caller));
            const hidden = Object.keys(change.proposed_data).filter(key => refused.has(key));
            if (hidden.length > 0) {
                shown.proposed_data = Object.fromEntries(Object.entries(change.proposed_data).filter(([key]) => !refused.has(key)));
                shown.hidden_fields = hidden;
            }
        }
        if (change.status === "pending" && change.operation !== "insert" && reads) {
            const conflict = conflictOf(caller, table, change, await lookup.row(change));
            if (conflict) shown.conflict = conflict;
        }
        return shown;
    };

    const presentAll = async (caller: ReviewCaller, changes: readonly StagedChange[], lookup: Lookup): Promise<StagedChange[]> => {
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
        const seen: StagedChange[] = [];
        let offset = 0;
        let total = Infinity;
        while (offset < total && offset < SCAN_LIMIT) {
            const page = await store.list({ ...filter, limit: SCAN_PAGE, offset });
            total = page.total;
            if (page.changes.length === 0) break;
            await lookup.load(page.changes);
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
    const assertDecidable = async (caller: ReviewCaller, changes: readonly StagedChange[], action: "approve" | "reject", lookup: Lookup) => {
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
                        `Change ${change.id} sets ${hidden.map(field => `"${field}"`).join(", ")}, which you may not read. Someone who can read it approves it.`,
                        { changeId: change.id, fields: hidden });
                }
            }
        }
    };

    /** Refuse a change whose row is not, column for column, the row its proposer saw. */
    const assertRowCurrent = (caller: ReviewCaller, table: TableDescriptor, change: StagedChange, stored: Row | null | undefined) => {
        const conflict = conflictOf(caller, table, change, stored ?? null);
        if (!conflict) return;
        const row = `Row "${change.target_record_id}" in "${change.collection_slug}"`;
        const what = conflict.reason === "missing"
            ? `${row}, which change ${change.id} addresses, is no longer there.`
            : conflict.reason === "unseen"
                ? `${row} could not be read by whoever proposed change ${change.id}, so there is nothing to compare it with.`
                : `${row} has changed since change ${change.id} was proposed (${conflict.fields.map(key => `'${key}'`).join(", ")}).`;
        throw new ApiError(409, "STALE_CHANGE", `${what} Reject it, or ask for a new proposal.`,
            { changeId: change.id, reason: conflict.reason, fields: conflict.fields });
    };

    /**
     * Apply approved changes in one transaction, under the reviewer's own
     * driver: each held to the write rules with the reviewer's roles, and to
     * its row being as it was proposed.
     */
    const apply = async (caller: ReviewCaller, changes: readonly StagedChange[]) => {
        const { driver } = caller;
        if (!driver.batchWrite) {
            throw new ApiError(501, "BATCH_UNSUPPORTED", "This backend's data driver cannot apply changes as one transaction.");
        }
        for (const change of changes) {
            const table = servedTable(caller, change.collection_slug);
            assertWritable(caller, table, change.operation, asSubmitted(caller, table, change));
            if (change.proposed_data) assertRelationWriteScopes(caller.scopes, change.proposed_data, table, related(caller));
            if (change.operation === "insert") continue;
            // Read again rather than from the request's lookup, which may be
            // older than the claim. A stale batch fails before any write.
            const id = change.target_record_id;
            assertRowCurrent(caller, table, change, id === null ? null : await driver.fetchOne({ path: change.collection_slug, id }));
        }
        // The check above reads before the batch opens; a driver that honours
        // row preconditions runs it again on the locked row inside the batch,
        // so no write can land between the check and the approved write.
        const atomic = driver.checksRowPreconditions === true;
        const operations = changes.map((change): BatchWriteOperation => {
            const table = servedTable(caller, change.collection_slug);
            const values = change.proposed_data ?? undefined;
            // A table's data path is its slug; the driver resolves the table from it.
            if (change.operation === "insert") {
                return {
                    path: change.collection_slug,
                    op: "create",
                    values,
                    ...(change.target_record_id !== null ? { id: change.target_record_id } : {})
                };
            }
            const base = {
                path: change.collection_slug,
                id: change.target_record_id,
                ...(atomic ? { precondition: { lock: true, check: (stored: Row | undefined) => assertRowCurrent(caller, table, change, stored) } } : {})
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
                // A write names a column by its key, or a relation by its name (a
                // belongsTo takes the target's id), as REST takes it.
                const known = new Set([...table.columns.map(column => column.key), ...table.relations.map(relation => relation.name)]);
                const unknown = Object.keys(data).filter(key => !known.has(key));
                if (unknown.length > 0) {
                    throw new ApiError(400, "UNKNOWN_FIELD", `"${slug}" has no column ${unknown.map(key => `"${key}"`).join(", ")}.`, { fields: unknown });
                }
            }
            assertMayStage(caller, table, op, data);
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
            let before: Row | null = null;
            if (op !== "insert") {
                const row = await caller.driver.fetchOne({ path: slug, id: recordId });
                if (row) {
                    const masked = new Set(maskedColumns(table, { roles: caller.roles }).map(column => column.key));
                    before = Object.fromEntries(Object.entries(plainRow(row)).filter(([key]) => !masked.has(key)));
                } else if (grants(caller, "data:read", slug)) {
                    throw new ApiError(404, "NOT_FOUND", `No row "${recordId}" in "${slug}".`);
                }
            }
            if (data) data = await settleTenant(caller, table, op, data, before);

            const change = await store.insert({
                collection_slug: slug,
                operation: op,
                target_record_id: recordId || null,
                before_data: before,
                proposed_data: data,
                actor_type: caller.actor.type,
                actor_id: caller.actor.id,
                actor_label: caller.actor.label,
                reason: optionalText(input.reason)
            });
            // The proposer just read the row: no conflict to look for.
            return { ...change, before_data: grants(caller, "data:read", slug) ? change.before_data : null };
        },

        async list(caller, input) {
            await prepare(caller);
            const lookup = lookupFor(caller);
            const { changes, total, truncated } = await visibleChanges(caller, input, lookup);
            await lookup.load(changes.filter(change => change.status === "pending"));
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
            await lookup.load(changes);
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
