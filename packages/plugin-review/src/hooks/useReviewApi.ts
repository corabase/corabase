import { useCallback, useMemo } from "react";
import { useApiBase, useApiConfig, useCorabaseEmbedHost, type CorabaseEmbedHost } from "@corabase/app";
import type { FilterValues } from "@corabase/types";
import {
    DEFAULT_REVIEW_FUNCTION_NAME,
    REVIEW_QUEUE_TOOL,
    type ReviewConfig,
    type StagedChange,
    type StagedChangeConflict,
    type StagedChangeListResponse,
    type StagedChangeStatus
} from "../config/types";

/** A failed request, with the server's `error.code` when it sent one. */
export class ReviewRequestError extends Error {
    readonly status: number;
    readonly code: string | undefined;

    constructor(status: number, message: string, code?: string) {
        super(message);
        this.name = "ReviewRequestError";
        this.status = status;
        this.code = code;
    }
}

/** The `error` of an error envelope, when the body is one. */
function errorOf(body: unknown): { message?: string; code?: string } {
    if (typeof body !== "object" || body === null || !("error" in body)) return {};
    const error = body.error;
    if (typeof error !== "object" || error === null) return {};
    return {
        message: "message" in error && typeof error.message === "string" ? error.message : undefined,
        code: "code" in error && typeof error.code === "string" ? error.code : undefined
    };
}

/** A plain object, or a 502 naming what arrived instead. */
function objectOf(value: unknown, what: string): Record<string, unknown> {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
        throw new ReviewRequestError(502, `The server answered ${what} with something that is not an object.`);
    }
    return Object.fromEntries(Object.entries(value));
}

const STATUSES = new Set(["pending", "approved", "rejected"]);
const OPERATIONS = new Set(["insert", "update", "delete"]);

/** The strings of a list, whatever else it holds. */
const strings = (value: unknown): string[] =>
    Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];

/** Why a change no longer applies, or undefined when the server sent none. */
function readConflict(value: unknown): StagedChangeConflict | undefined {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
    const conflict = objectOf(value, "a conflict");
    const reason = conflict.reason === "missing" || conflict.reason === "unseen" ? conflict.reason : "changed";
    return {
        reason,
        fields: strings(conflict.fields),
        current: typeof conflict.current === "object" && conflict.current !== null ? objectOf(conflict.current, "a row") : null
    };
}

/** A staged change as the review function sends it, checked field by field. */
export function readStagedChange(value: unknown): StagedChange {
    const row = objectOf(value, "a staged change");
    const text = (key: string): string | null => typeof row[key] === "string" ? String(row[key]) : null;
    const data = (key: string): Record<string, unknown> | null =>
        typeof row[key] === "object" && row[key] !== null && !Array.isArray(row[key]) ? objectOf(row[key], key) : null;
    const operation = text("operation");
    const status = text("status");
    if (!text("id") || !text("collection_slug") || !operation || !OPERATIONS.has(operation) || !status || !STATUSES.has(status)) {
        throw new ReviewRequestError(502, "The server answered with a staged change missing its id, collection, operation or status.");
    }
    const hidden = strings(row.hidden_fields);
    const conflict = readConflict(row.conflict);
    return {
        id: String(row.id),
        collection_slug: String(row.collection_slug),
        operation: operation === "insert" ? "insert" : operation === "delete" ? "delete" : "update",
        target_record_id: text("target_record_id"),
        before_data: data("before_data"),
        proposed_data: data("proposed_data"),
        status: status === "approved" ? "approved" : status === "rejected" ? "rejected" : "pending",
        actor_type: row.actor_type === "user" || row.actor_type === "mcp_client" ? row.actor_type : "api_key",
        actor_id: text("actor_id"),
        actor_label: text("actor_label"),
        reason: text("reason"),
        reviewed_by: text("reviewed_by"),
        reviewed_at: text("reviewed_at"),
        review_note: text("review_note"),
        created_at: text("created_at") ?? new Date(0).toISOString(),
        ...(hidden.length > 0 ? { hidden_fields: hidden } : {}),
        ...(conflict ? { conflict } : {})
    };
}

/** The `data` array of an answer, as objects. */
function dataArray(body: unknown, what: string): unknown[] {
    const data = objectOf(body, what).data;
    if (!Array.isArray(data)) throw new ReviewRequestError(502, `The server answered ${what} without a data list.`);
    return data;
}

/** A number field of an object, or undefined. */
function numberField(value: unknown, key: string): number | undefined {
    if (typeof value !== "object" || value === null || !(key in value)) return undefined;
    const field: unknown = Reflect.get(value, key);
    return typeof field === "number" ? field : undefined;
}

/** A row of a listing: the `data` array of `GET /data/<slug>`. */
export type ReviewRow = Record<string, unknown>;

/** A page of the queue, and where the panel shows the same one, when the server says. */
export interface ReviewQueueAnswer extends StagedChangeListResponse {
    panelUrl?: string;
}

/** What the review queue asks the backend. */
export interface ReviewApi {
    /**
     * The queue can be read here and not decided: it is drawn inside an
     * assistant's app, whose connection is the assistant's too. The server
     * could not tell a person's click there from the assistant approving what
     * it proposed.
     */
    readOnly: boolean;
    /** Open an address in the person's browser, where this place cannot navigate. */
    openLink?: (url: string) => Promise<void>;
    /** False until the panel knows where the API is. */
    ready: boolean;
    listChanges(params: { collection: string; status?: StagedChangeStatus; limit?: number; offset?: number }): Promise<ReviewQueueAnswer>;
    countChanges(params: { collection: string; status?: StagedChangeStatus }): Promise<number>;
    decide(action: "approve" | "reject", ids: string[], note?: string): Promise<StagedChange[]>;
    /** Rows of a state-field collection in one state. */
    listRowsInState(params: { collection: string; field: string; value: string; limit?: number; offset?: number }): Promise<{ rows: ReviewRow[]; total: number }>;
    /** Set one row's state field: the approval or rejection of a state-field review. */
    setRowState(params: { collection: string; id: string; field: string; value: string }): Promise<void>;
}

/** A queue as the server sends it, over either door. */
function readQueue(body: unknown): ReviewQueueAnswer {
    const data = dataArray(body, "the review queue").map(readStagedChange);
    const { meta, panel_url: panelUrl } = objectOf(body, "the review queue");
    const total = numberField(meta, "total") ?? data.length;
    const offset = numberField(meta, "offset") ?? 0;
    return {
        data,
        meta: {
            total,
            limit: numberField(meta, "limit") ?? data.length,
            offset,
            hasMore: offset + data.length < total
        },
        ...(typeof panelUrl === "string" ? { panelUrl } : {})
    };
}

/**
 * The queue inside an assistant's app: read through the server's tools, since
 * the frame has no network, and never decided there.
 */
function embeddedReviewApi(host: CorabaseEmbedHost): ReviewApi {
    const queue = async (args: Record<string, unknown>): Promise<ReviewQueueAnswer> => {
        if (!host.callTool) throw new ReviewRequestError(0, "This view cannot call the server's tools.");
        return readQueue(await host.callTool(REVIEW_QUEUE_TOOL, args));
    };
    const refuse = async (): Promise<never> => {
        throw new ReviewRequestError(403, "Changes are approved and rejected in the admin panel.");
    };
    return {
        ready: true,
        readOnly: true,
        ...(host.openLink ? { openLink: host.openLink } : {}),
        // The tool lists what is waiting, the one status the queue asks for.
        listChanges: ({ collection, limit, offset }) => queue({ table: collection,
...(limit ? { limit } : {}),
...(offset ? { offset } : {}) }),
        countChanges: async ({ collection }) => (await queue({ table: collection,
limit: 1 })).meta.total,
        listRowsInState: async ({ collection, field, value, limit, offset }) => {
            const filter: FilterValues<string> = { [field]: ["==", value] };
            const read = { path: collection,
filter };
            const [rows, total] = await Promise.all([
                host.dataDriver.fetchCollection({ ...read,
limit: limit ?? 50,
...(offset ? { offset } : {}) }),
                host.dataDriver.count?.(read)
            ]);
            return { rows,
total: total ?? rows.length };
        },
        decide: refuse,
        setRowState: refuse
    };
}

/**
 * The review function's routes and the data API, as the signed-in reviewer;
 * inside an assistant's app, the server's tools, to read only.
 *
 * Plain requests, made when the queue opens and after each decision: the queue
 * is a list a person works through, not a live view.
 */
export function useReviewApi(config: ReviewConfig): ReviewApi {
    const apiConfig = useApiConfig();
    const apiBase = useApiBase();
    const host = useCorabaseEmbedHost();
    const functionName = config.functionName ?? DEFAULT_REVIEW_FUNCTION_NAME;

    const request = useCallback(async (path: string, init: { method?: string; body?: unknown } = {}): Promise<unknown> => {
        if (!apiBase) throw new ReviewRequestError(0, "The admin panel has no API address configured.");
        const token = await apiConfig?.getAuthToken?.();
        const headers: Record<string, string> = { "Content-Type": "application/json" };
        if (token) headers.Authorization = `Bearer ${token}`;
        const response = await fetch(`${apiBase}${path}`, {
            method: init.method ?? "GET",
            headers,
            ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {})
        });
        const text = await response.text();
        let body: unknown;
        try {
            body = text ? JSON.parse(text) : undefined;
        } catch {
            body = undefined;
        }
        if (!response.ok) {
            const error = errorOf(body);
            throw new ReviewRequestError(response.status, error.message ?? `${response.status} ${response.statusText}`, error.code);
        }
        return body;
    }, [apiBase, apiConfig]);

    return useMemo((): ReviewApi => {
        if (host) return embeddedReviewApi(host);
        const fn = `/functions/${encodeURIComponent(functionName)}`;
        return {
            ready: !!apiBase,
            readOnly: false,
            listChanges: async ({ collection, status, limit, offset: from }) => {
                const query = new URLSearchParams({ collection,
...(status ? { status } : {}),
...(limit ? { limit: String(limit) } : {}),
...(from ? { offset: String(from) } : {}) });
                return readQueue(await request(`${fn}/changes?${query}`));
            },
            countChanges: async ({ collection, status }) => {
                const query = new URLSearchParams({ collection,
...(status ? { status } : {}) });
                return numberField(await request(`${fn}/changes/count?${query}`), "count") ?? 0;
            },
            decide: async (action, ids, note) => {
                const body = { ...(note ? { note } : {}) };
                if (ids.length === 1) {
                    const answer = await request(`${fn}/changes/${encodeURIComponent(ids[0])}/${action}`, { method: "POST",
body });
                    return [readStagedChange(objectOf(answer, "a decision").data)];
                }
                const answer = await request(`${fn}/changes/batch`, { method: "POST",
body: { ...body,
action,
ids } });
                return dataArray(answer, "a decision").map(readStagedChange);
            },
            listRowsInState: async ({ collection, field, value, limit, offset }) => {
                const query = new URLSearchParams({ [field]: `eq.${value}`,
limit: String(limit ?? 50),
...(offset ? { offset: String(offset) } : {}) });
                const body = await request(`/data/${encodeURIComponent(collection)}?${query}`);
                const rows = dataArray(body, `the "${collection}" listing`).map(row => objectOf(row, "a row"));
                return { rows,
total: numberField(objectOf(body, "a listing").meta, "total") ?? rows.length };
            },
            setRowState: async ({ collection, id, field, value }) => {
                await request(`/data/${encodeURIComponent(collection)}/${encodeURIComponent(id)}`, { method: "PATCH",
body: { [field]: value } });
            }
        };
    }, [apiBase, functionName, host, request]);
}
