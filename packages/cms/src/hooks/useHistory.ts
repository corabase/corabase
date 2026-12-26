import { useCallback, useEffect, useRef, useState, useMemo } from "react";
import { hasRowId } from "../util/identity";
import { useApiBase, useApiConfig, useRlsSimulation } from "@corabase/app";
import { simulationHeaders } from "@corabase/types";
import type { RowHistoryEntry } from "@corabase/types";
import { readRenamedProps, type OrOldNames } from "@corabase/cms-types";
import { ROW_ID } from "../util/old_names";

/**
 * What the history REST endpoint returns. The fourth declaration of this shape
 * — the two drivers had one each and disagreed on `updated_at` — now an alias
 * of the one in `@corabase/types`.
 */
export type HistoryEntryData = RowHistoryEntry;

export interface UseRowHistoryResult {
    entries: HistoryEntryData[];
    total: number;
    isLoading: boolean;
    hasMore: boolean;
    error?: Error;
    loadMore: () => void;
    revert: (historyId: string) => Promise<Record<string, unknown>>;
}

interface UseHistoryParams {
    slug: string;
    rowId: string | number | undefined;
    /** @deprecated Use `rowId` instead. */
    entityId?: string | number;
    enabled?: boolean;
    pageSize?: number;
    /**
     * Bumped by the caller when the record is saved. A save is the one event
     * that adds a revision, and nothing else here would notice it: without
     * this the open panel keeps showing the list it fetched when it opened,
     * so the revision you just created never appears.
     */
    refreshToken?: number;
}

/**
 * Hook to fetch entity history from the backend REST API.
 * Replaces the old subcollection-based approach with a proper API call.
 *
 * While access is simulated ("Simulate access") every request carries the
 * simulation, as the data views' `client.simulate()` does: the history is read
 * as the simulated identity, and the server refuses a revert as the simulated
 * write it would be.
 */
export function useHistory(params: OrOldNames<UseHistoryParams, typeof ROW_ID>): UseRowHistoryResult {
    const { slug, rowId: entityId, enabled = true, pageSize = 10, refreshToken } =
        readRenamedProps<UseHistoryParams>("useHistory", params, ROW_ID);
    const apiConfig = useApiConfig();
    const apiBase = useApiBase();
    const { simulation } = useRlsSimulation();
    const simulated = useMemo(() => simulationHeaders(simulation), [simulation]);

    const [entries, setEntries] = useState<HistoryEntryData[]>([]);
    const [total, setTotal] = useState(0);
    const [isLoading, setIsLoading] = useState(false);
    const [hasMore, setHasMore] = useState(true);
    const [error, setError] = useState<Error | undefined>();
    const [refreshTrigger, setRefreshTrigger] = useState(0);

    // Track the current entity identity so we can detect stale responses.
    // `refreshToken` is part of the identity on purpose: a save makes the list
    // we are holding a stale page of a longer list, which is the same problem
    // as having moved to a different record.
    // So is the simulation: another identity reads another history.
    const entityKey = `${slug}/${entityId}/${refreshToken ?? 0}/${JSON.stringify(simulated)}`;
    const currentEntityRef = useRef<string | undefined>(undefined);
    // Where the next page starts: past every revision asked for, shown or not.
    const nextOffsetRef = useRef(0);
    // Cancels the request in flight, whichever page it is for.
    const abortRef = useRef<AbortController | undefined>(undefined);

    const fetchEntries = useCallback(async (
        currentOffset: number,
        signal?: AbortSignal
    ) => {
        if (!apiConfig?.apiUrl || !hasRowId(entityId) || !enabled) return;

        setIsLoading(true);
        setError(undefined);

        try {
            const token = await apiConfig.getAuthToken?.();
            const headers: Record<string, string> = {
                "Content-Type": "application/json",
                ...simulated
            };
            if (token) headers["Authorization"] = `Bearer ${token}`;

            const url = `${apiBase}/data/${slug}/${encodeURIComponent(String(entityId))}/history?limit=${pageSize}&offset=${currentOffset}`;
            const response = await fetch(url, { headers,
signal });

            // Check if the request was aborted or the entity changed while in-flight
            if (signal?.aborted) return;
            if (currentEntityRef.current !== entityKey) return;

            if (!response.ok) {
                const errorData = await response.json().catch(() => ({ error: { message: response.statusText } }));
                throw new Error(errorData.error?.message || `Failed to fetch history (${response.status})`);
            }

            const result: { data: HistoryEntryData[]; meta: { total: number; hasMore: boolean } } = await response.json();

            nextOffsetRef.current = currentOffset + result.data.length;
            if (currentOffset === 0) {
                setEntries(result.data);
            } else {
                // Offsets count from the newest revision, so one saved since the
                // last page moves the rest back, and this page starts with
                // revisions already listed, or newer than all of them.
                setEntries(prev => {
                    const listed = new Set(prev.map(entry => entry.id));
                    const oldest = prev[prev.length - 1];
                    return [...prev, ...result.data.filter(entry =>
                        !listed.has(entry.id) && !(oldest && entry.updated_at > oldest.updated_at))];
                });
            }

            setTotal(result.meta.total);
            setHasMore(result.meta.hasMore);
        } catch (err) {
            // Don't set error state for intentional aborts
            if (signal?.aborted) return;
            setError(err instanceof Error ? err : new Error(String(err)));
        } finally {
            // One that was cancelled leaves it to the request that replaced it.
            if (!signal?.aborted) setIsLoading(false);
        }
    }, [apiConfig, apiBase, slug, entityId, entityKey, enabled, pageSize, simulated]);

    // Reset the list when the entity changes, and fetch its first page.
    // Uses AbortController to cancel stale requests on entity change or unmount.
    useEffect(() => {
        const isNewEntity = currentEntityRef.current !== entityKey;

        if (isNewEntity) {
            // Reset state for new entity
            currentEntityRef.current = entityKey;
            setEntries([]);
            setTotal(0);
            nextOffsetRef.current = 0;
            setHasMore(true);
        }

        if (!enabled || !hasRowId(entityId)) {
            setIsLoading(false);
            return;
        }

        abortRef.current = new AbortController();
        fetchEntries(0, abortRef.current.signal);

        return () => {
            abortRef.current?.abort();
        };
    }, [fetchEntries, enabled, entityId, entityKey, refreshTrigger]);

    const loadMore = useCallback(() => {
        // A page that failed is still the next one: the list goes on from the
        // last page that came.
        if (!isLoading && (error || (hasMore && entries.length < total))) {
            abortRef.current?.abort();
            abortRef.current = new AbortController();
            fetchEntries(nextOffsetRef.current, abortRef.current.signal);
        }
    }, [isLoading, hasMore, error, entries.length, total, fetchEntries]);

    const revert = useCallback(async (historyId: string): Promise<Record<string, unknown>> => {
        if (!apiConfig?.apiUrl || !hasRowId(entityId)) {
            throw new Error("Cannot revert: missing API configuration or entity ID");
        }

        const token = await apiConfig.getAuthToken?.();
        const headers: Record<string, string> = {
            "Content-Type": "application/json",
            ...simulated
        };
        if (token) headers["Authorization"] = `Bearer ${token}`;

        const url = `${apiBase}/data/${slug}/${encodeURIComponent(String(entityId))}/history/${historyId}/revert`;
        const response = await fetch(url, { method: "POST",
headers });

        if (!response.ok) {
            const errorData = await response.json().catch(() => ({ error: { message: response.statusText } }));
            throw new Error(errorData.error?.message || `Failed to revert (${response.status})`);
        }

        const result = await response.json();

        // Refresh the history list after revert by resetting the entity ref
        // and triggering the effect.
        currentEntityRef.current = undefined;
        setRefreshTrigger(prev => prev + 1);

        // Return the reverted entity data so callers can update the form
        return result.data as Record<string, unknown>;
    }, [apiConfig, apiBase, slug, entityId, simulated]);

    return useMemo(() => ({
        entries,
        total,
        isLoading,
        hasMore,
        error,
        loadMore,
        revert
    }), [entries, total, isLoading, hasMore, error, loadMore, revert]);
}
