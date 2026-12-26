import React from "react";
import { useTranslation } from "@corabase/app";

/**
 * Says how many rows a search or a filter found. The list changes under the
 * box the focus stays in, so a screen reader has nothing else to tell it.
 *
 * Mounted with the list and empty until there is something to say: a status
 * that arrives with its text already in it is not read.
 */
export function ResultCountStatus({ count, narrowed }: {
    /** `null` while counting. */
    count: number | null | undefined;
    /** Whether a search or a filter is on. */
    narrowed: boolean;
}) {
    const { t } = useTranslation();
    return (
        <span role="status" className="sr-only">
            {narrowed && typeof count === "number" ? `${t("records_in_view")}: ${count.toLocaleString()}` : ""}
        </span>
    );
}
