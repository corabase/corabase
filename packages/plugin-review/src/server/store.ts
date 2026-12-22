/**
 * Where proposed changes wait: `cora.staged_changes`.
 *
 * Every statement runs on the owner connection (`corabase.sql`), because the
 * table is not a collection: it has no RLS, the end-user role holds nothing on
 * it, and who may see or decide which change is the routes' business
 * (`./service.ts`). The table is created on first use, so installing the plugin
 * needs no migration — unless the backend provisions nothing: it then uses the
 * table it finds, and creates none.
 *
 * @module
 */

import { revokeInternalTableSql } from "@corabase/common";
import { ApiError } from "@corabase/server/functions";
import type { StagedChange, StagedChangeActorType, StagedChangeOperation, StagedChangeStatus } from "../config/types";

/** Runs one parameterised statement on the owner connection and returns its rows. @group Review */
export type SqlExecutor = (query: string, params?: unknown[]) => Promise<Record<string, unknown>[]>;

const TABLE = "cora.staged_changes";

/**
 * One statement, so it lands whole or not at all: the table is never there
 * without its revoke. The lock makes servers that meet the missing table
 * together take turns, where `IF NOT EXISTS` alone has the losers fail on a
 * catalogue index.
 *
 * Proposals and their snapshots are the server's alone: the end-user role must
 * not read another caller's proposal, nor approve its own by updating the
 * status. Every provisioning boot grants that role the tables of `cora` except
 * the ones it withholds, and this is one of those
 * (`CORA_SCHEMA_WITHHELD_TABLES`). The revoke here covers the time until the
 * next boot.
 */
const CREATE_TABLE = `
    DO $review_store$
    BEGIN
        PERFORM pg_advisory_xact_lock(hashtext('${TABLE}'));
        IF to_regnamespace('cora') IS NULL THEN
            CREATE SCHEMA cora;
        END IF;
        CREATE TABLE IF NOT EXISTS ${TABLE} (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
            collection_slug TEXT NOT NULL,
            operation TEXT NOT NULL CHECK (operation IN ('insert', 'update', 'delete')),
            target_record_id TEXT,
            before_data JSONB,
            baseline_data JSONB,
            proposed_data JSONB,
            status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
            actor_type TEXT NOT NULL DEFAULT 'api_key',
            actor_id TEXT,
            actor_label TEXT,
            reason TEXT,
            reviewed_by TEXT,
            reviewed_at TIMESTAMPTZ,
            review_note TEXT,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
        -- The queue's one question: this collection's changes in this state, newest first.
        CREATE INDEX IF NOT EXISTS idx_staged_changes_lookup
            ON ${TABLE} (collection_slug, status, created_at DESC);
        EXECUTE $review_revoke$${revokeInternalTableSql("cora", "staged_changes")}$review_revoke$;
    END
    $review_store$`;

/** The columns a staged change is returned with, in `StoredChange` order. */
const COLUMNS = [
    "id", "collection_slug", "operation", "target_record_id", "before_data", "baseline_data", "proposed_data", "status",
    "actor_type", "actor_id", "actor_label", "reason", "reviewed_by", "reviewed_at", "review_note", "created_at"
].join(", ");

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Whether `value` is shaped like a staged change's id, checked before it meets a `uuid` cast. @group Review */
export function isStagedChangeId(value: unknown): value is string {
    return typeof value === "string" && UUID.test(value);
}

/** A staged change as it is stored: with what the server compares its row by, which no caller is sent. @group Review */
export interface StoredChange extends StagedChange {
    /**
     * The row as the server itself read it when the change was proposed, with
     * the links of the relations the change sets. A later read by the same
     * reader is compared with it, so what a mask or an `afterRead` hook shows
     * one viewer is never taken for a change of the row. Null when the
     * proposer could not read the row, or the server could not.
     */
    baseline_data: Record<string, unknown> | null;
}

/** What a new staged change is made of, already validated by the route that took it. @group Review */
export interface NewStagedChange {
    collection_slug: string;
    operation: StagedChangeOperation;
    target_record_id: string | null;
    before_data: Record<string, unknown> | null;
    baseline_data: Record<string, unknown> | null;
    proposed_data: Record<string, unknown> | null;
    actor_type: StagedChangeActorType;
    actor_id: string | null;
    actor_label: string | null;
    reason: string | null;
}

/** Which staged changes a listing returns. @group Review */
export interface StagedChangeFilter {
    /** The collections whose changes the caller reviews. */
    reviewable: readonly string[];
    /** The ids the caller proposes under: their own proposals are listed whatever the collection. */
    actorIds: readonly string[];
    collection?: string;
    status?: StagedChangeStatus;
    limit: number;
    offset: number;
}

/** @group Review */
export interface StagedChangeStore {
    /**
     * Create `cora.staged_changes` if it is missing; a table that is there is
     * used as it is. Called before first use. With `create: false` nothing is
     * created, and a missing table answers `503 REVIEW_STORE_MISSING`.
     */
    ensureTable(options?: { create?: boolean }): Promise<void>;
    insert(change: NewStagedChange): Promise<StoredChange>;
    /** The changes with these ids, in the order asked; an unknown id is left out. */
    getMany(ids: readonly string[]): Promise<StoredChange[]>;
    /** A page of the changes the filter admits, newest first, and how many it admits in all. */
    list(filter: StagedChangeFilter): Promise<{ changes: StoredChange[]; total: number }>;
    /** How many changes this proposer has pending. */
    countPending(actorId: string): Promise<number>;
    /**
     * Decide pending changes: set the status, the reviewer, the time and the
     * note on each of `ids` that is still pending. Returns the ones it decided
     * — fewer than asked when another reviewer got there first.
     */
    decide(ids: readonly string[], decision: { status: "approved" | "rejected"; reviewedBy: string; note: string | null }): Promise<StoredChange[]>;
    /** Put decided changes back to pending: an approval whose write failed. */
    reopen(ids: readonly string[]): Promise<void>;
}

/** A JSONB object as the driver hands it back: parsed, or JSON text. */
function jsonObject(value: unknown): Record<string, unknown> | null {
    let raw = value;
    if (typeof raw === "string") {
        try {
            raw = JSON.parse(raw);
        } catch {
            return null;
        }
    }
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
    return Object.fromEntries(Object.entries(raw));
}

const text = (value: unknown): string | null => value === null || value === undefined ? null : String(value);
const timestamp = (value: unknown): string | null => value ? new Date(String(value)).toISOString() : null;
const jsonText = (value: Record<string, unknown> | null): string | null => value === null ? null : JSON.stringify(value);

function rowToStoredChange(row: Record<string, unknown>): StoredChange {
    return {
        id: String(row.id),
        collection_slug: String(row.collection_slug),
        operation: row.operation === "insert" || row.operation === "delete" ? row.operation : "update",
        target_record_id: text(row.target_record_id),
        before_data: jsonObject(row.before_data),
        baseline_data: jsonObject(row.baseline_data),
        proposed_data: jsonObject(row.proposed_data),
        status: row.status === "approved" || row.status === "rejected" ? row.status : "pending",
        actor_type: row.actor_type === "user" || row.actor_type === "mcp_client" ? row.actor_type : "api_key",
        actor_id: text(row.actor_id),
        actor_label: text(row.actor_label),
        reason: text(row.reason),
        reviewed_by: text(row.reviewed_by),
        reviewed_at: timestamp(row.reviewed_at),
        review_note: text(row.review_note),
        created_at: timestamp(row.created_at) ?? new Date(0).toISOString()
    };
}

/**
 * A {@link StagedChangeStore} over an owner-connection SQL executor.
 *
 * @group Review
 */
export function createStagedChangeStore(sql: SqlExecutor): StagedChangeStore {
    let ensured: Promise<void> | undefined;

    return {
        ensureTable({ create = true } = {}): Promise<void> {
            ensured ??= (async () => {
                // Looked for first: a role that may use the table is often one
                // that may not create it.
                const [found] = await sql(`SELECT to_regclass('${TABLE}') IS NOT NULL AS present`);
                if (found?.present === true) return;
                if (!create) {
                    throw new ApiError(503, "REVIEW_STORE_MISSING",
                        `The review queue has no table: "${TABLE}" does not exist, and this backend changes nothing in its database (provisioning is off). ` +
                        "Let a backend that provisions answer one review request, or create the table with the statements in the review queue's documentation.");
                }
                await sql(CREATE_TABLE);
            })().catch((error: unknown) => {
                ensured = undefined;
                throw error;
            });
            return ensured;
        },

        async insert(change: NewStagedChange): Promise<StoredChange> {
            const rows = await sql(
                `INSERT INTO ${TABLE} (collection_slug, operation, target_record_id, before_data, baseline_data, proposed_data,
                                       actor_type, actor_id, actor_label, reason)
                 VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6::jsonb, $7, $8, $9, $10)
                 RETURNING ${COLUMNS}`,
                [
                    change.collection_slug,
                    change.operation,
                    change.target_record_id,
                    jsonText(change.before_data),
                    jsonText(change.baseline_data),
                    jsonText(change.proposed_data),
                    change.actor_type,
                    change.actor_id,
                    change.actor_label,
                    change.reason
                ]
            );
            return rowToStoredChange(rows[0]);
        },

        async getMany(ids: readonly string[]): Promise<StoredChange[]> {
            const valid = ids.filter(isStagedChangeId).map(id => id.toLowerCase());
            if (valid.length === 0) return [];
            const rows = await sql(`SELECT ${COLUMNS} FROM ${TABLE} WHERE id = ANY($1::uuid[])`, [valid]);
            const byId = new Map(rows.map(row => [String(row.id), rowToStoredChange(row)]));
            return valid.flatMap(id => byId.get(id) ?? []);
        },

        async list(filter: StagedChangeFilter): Promise<{ changes: StoredChange[]; total: number }> {
            const params: unknown[] = [[...filter.reviewable], [...filter.actorIds]];
            const where = ["(collection_slug = ANY($1::text[]) OR actor_id = ANY($2::text[]))"];
            if (filter.collection !== undefined) {
                params.push(filter.collection);
                where.push(`collection_slug = $${params.length}`);
            }
            if (filter.status !== undefined) {
                params.push(filter.status);
                where.push(`status = $${params.length}`);
            }
            const counted = await sql(`SELECT count(*) AS total FROM ${TABLE} WHERE ${where.join(" AND ")}`, params);
            const rows = await sql(
                `SELECT ${COLUMNS} FROM ${TABLE}
                 WHERE ${where.join(" AND ")}
                 ORDER BY created_at DESC, id
                 LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
                [...params, filter.limit, filter.offset]
            );
            return { changes: rows.map(rowToStoredChange), total: Number(counted[0]?.total ?? 0) };
        },

        async countPending(actorId: string): Promise<number> {
            const [row] = await sql(`SELECT count(*) AS total FROM ${TABLE} WHERE actor_id = $1 AND status = 'pending'`, [actorId]);
            return Number(row?.total ?? 0);
        },

        async decide(ids, decision): Promise<StoredChange[]> {
            const valid = ids.filter(isStagedChangeId);
            if (valid.length === 0) return [];
            const rows = await sql(
                `UPDATE ${TABLE}
                 SET status = $2, reviewed_by = $3, reviewed_at = NOW(), review_note = $4
                 WHERE id = ANY($1::uuid[]) AND status = 'pending'
                 RETURNING ${COLUMNS}`,
                [valid, decision.status, decision.reviewedBy, decision.note]
            );
            return rows.map(rowToStoredChange);
        },

        async reopen(ids: readonly string[]): Promise<void> {
            const valid = ids.filter(isStagedChangeId);
            if (valid.length === 0) return;
            await sql(
                `UPDATE ${TABLE}
                 SET status = 'pending', reviewed_by = NULL, reviewed_at = NULL, review_note = NULL
                 WHERE id = ANY($1::uuid[])`,
                [valid]
            );
        }
    };
}
