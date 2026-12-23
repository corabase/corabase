import { useMemo } from "react";
import type { AdminRow, CollectionConfig } from "@corabase/cms-types";
import { warnDeprecated } from "@corabase/common";
import { adminRowClickOf, adminRowOfRow, type RowClickHandler } from "../util/entity_row";

/**
 * What a click on a record calls: `onRowClick`, handed the row as the server
 * sends it and its id, or the `onEntityClick` it replaced, handed the admin's
 * view model of the record. They are handed different things, so one is not
 * the other by a new name, and `readRenamedProps` cannot tell them apart.
 *
 * @internal
 */
export function useRowClick<M extends Record<string, unknown>>(
    owner: string,
    { onRowClick, onEntityClick }: {
        onRowClick?: RowClickHandler;
        /** @deprecated Use `onRowClick` instead. */
        onEntityClick?: (adminRow: AdminRow<M>) => void;
    },
    collection: CollectionConfig | undefined
): RowClickHandler | undefined {
    // Both, one made of the other, is what a wrapper that spreads the props it was handed passes on.
    if (onEntityClick && !(onRowClick && onEntityClick === adminRowClickOf(onRowClick))) {
        warnDeprecated(`${owner}.onEntityClick`, `\`onEntityClick\` of \`${owner}\` is deprecated; use \`onRowClick\` instead.`);
    }
    return useMemo(() => {
        if (onRowClick || !onEntityClick) return onRowClick;
        return (row, id) => onEntityClick(adminRowOfRow(row, id, collection?.slug ?? "", collection) as AdminRow<M>);
    }, [onRowClick, onEntityClick, collection]);
}
