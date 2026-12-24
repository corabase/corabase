import { useEffect, useMemo, useReducer, useState } from "react";
import { FindParams, isUnsupported } from "@corabase/types";
import { isConnectionLostError } from "../../util/realtime";
import { messageOf, useSdkData } from "./sdkData";
import { useStableFilterValues } from "./useStableFilterValues";

/**
 * @group Hooks and utilities
 */
export interface UseRowCountResult {
    /** How many rows match; undefined until counted. */
    count?: number;
    loading: boolean;
    error?: string;
}

interface CountState extends UseRowCountResult {
    /** What the count is of: another collection's, or another filter's, is never shown as this one's. */
    accessor: unknown;
    filter: unknown;
}

/**
 * How many rows of a collection match `where`. Live where the data source can
 * count live; elsewhere counted again after every write to the collection, as
 * {@link useRows} is read again. `where` is compared by value.
 *
 * ```tsx
 * const { count } = useRowCount<Order>("orders", { status: ["==", "pending"] });
 * ```
 *
 * @group Hooks and utilities
 */
export function useRowCount<M extends Record<string, unknown> = Record<string, unknown>>(
    collection: string,
    where?: FindParams<M>["where"]
): UseRowCountResult {
    const { data, changes } = useSdkData("useRowCount");
    const filter = useStableFilterValues(where);
    const accessor = useMemo(() => data.table<M>(collection), [data, collection]);
    const live = !isUnsupported(accessor.listenCount);

    const [version, recount] = useReducer((n: number) => n + 1, 0);
    useEffect(() => live ? undefined : changes.subscribe(collection, recount), [live, changes, collection]);

    const [state, setState] = useState<CountState>({ accessor, filter, loading: true });

    useEffect(() => {
        setState((current) => current.accessor !== accessor || current.filter !== filter
            ? { accessor, filter, loading: true }
            : current.loading ? current : { ...current, loading: true });
        let cancelled = false;
        const onCount = (count: number) => {
            if (!cancelled) setState({ accessor, filter, count, loading: false });
        };
        const onError = (error: unknown) => {
            if (cancelled) return;
            // The connection is down, not the table: the last count stays until
            // the subscription's next one.
            setState((current) => isConnectionLostError(error)
                && current.count !== undefined && current.accessor === accessor && current.filter === filter
                ? { ...current, loading: false }
                : { accessor, filter, loading: false, error: messageOf(error) });
        };

        const params: FindParams<M> = filter !== undefined ? { where: filter } : {};
        let unsubscribe: (() => void) | undefined;
        if (live) {
            try {
                unsubscribe = accessor.listenCount(params, onCount, onError);
            } catch (error) {
                onError(error);
            }
        } else {
            Promise.resolve()
                .then(() => accessor.count(params))
                .then(onCount, onError);
        }
        return () => {
            cancelled = true;
            unsubscribe?.();
        };
    }, [accessor, live, filter, version]);

    // Until the effect catches up with new arguments, the state is the old count's.
    const current = state.accessor === accessor && state.filter === filter;
    return useMemo(() => {
        if (!current) return { loading: true };
        const { count, loading, error } = state;
        return { ...(count !== undefined && { count }), loading, ...(error !== undefined && { error }) };
    }, [current, state]);
}
