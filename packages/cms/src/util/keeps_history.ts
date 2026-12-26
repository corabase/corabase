import type { AdminCollection } from "@corabase/cms-types";
import { DEFAULT_DATA_SOURCE_KEY } from "@corabase/types";

/**
 * Whether the backend keeps a history of the collection's records: it was asked
 * to (`history: true`), and they are in the default database. An entry is
 * written in the transaction of the change, so another database's tables have
 * none, whatever they declare.
 */
export function keepsHistory(collection: Pick<AdminCollection, "history" | "dataSource">): boolean {
    return Boolean(collection.history) && (collection.dataSource ?? DEFAULT_DATA_SOURCE_KEY) === DEFAULT_DATA_SOURCE_KEY;
}
