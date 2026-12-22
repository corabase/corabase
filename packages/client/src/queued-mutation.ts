import { warnDeprecated } from "@corabase/common";
import type { PendingMutation } from "./offline-store";

/**
 * A queued write as an app is shown it: by `onSyncError`, `onConflict` and
 * `client.offline.pending()`. What a store keeps is a {@link PendingMutation}.
 */
export interface QueuedMutation extends PendingMutation {
    /** The table the write is for, by its slug. */
    table: string;
    /** @deprecated Use `table`. */
    readonly collection: string;
}

/**
 * `op` for the app. The stored entry keeps its `collection`: a tab still on an
 * older version of the app reads the same queue.
 */
export function forApp(op: PendingMutation): QueuedMutation {
    const { collection: table, ...rest } = op;
    return {
        ...rest,
        table,
        get collection() {
            warnDeprecated("offline.mutation.collection", "`collection` of a queued offline write is deprecated; use `table`.");
            return table;
        }
    };
}
