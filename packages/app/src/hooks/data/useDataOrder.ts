import { useMemo } from "react";
import { AdminRow } from "@corabase/cms-types";

export interface DataOrderProps<M extends Record<string, any>> {
    data: AdminRow<M>[];
    rowsDisplayedFirst?: AdminRow<M>[];
}

/**
 * This hook is used to have some entities at the beginning of data.
 *
 * The result is the same array until `data` or `rowsDisplayedFirst`
 * changes. It used to be rebuilt on every call whenever rows were pinned, so
 * the table controller around it — and everything rendering from that — was
 * new on every render.
 *
 * @param path
 * @param rowsDisplayedFirst
 * @group Hooks and utilities
 */
export function useDataOrder<M extends Record<string, any>>(
    {
        data,
        rowsDisplayedFirst
    }: DataOrderProps<M>): AdminRow<M>[] {

    return useMemo(() => {
        if (!rowsDisplayedFirst)
            return data;
        const displayedFirstId = new Set(rowsDisplayedFirst.map((e) => e.id));
        return [...rowsDisplayedFirst, ...data.filter((e) => !displayedFirstId.has(e.id))];
    }, [data, rowsDisplayedFirst]);

}
