import type { VectorSearch, VectorSearchParams } from "@corabase/types";
import { warnDeprecated } from "../util/deprecation";

/**
 * A caller's `vectorSearch` as the wire and the drivers spell it: the column
 * under `property`, the inner product as `inner_product`. One place, so that a
 * server or a driver older than the newer names never sees them.
 */
export function toVectorSearchParams(search: VectorSearch | undefined): VectorSearchParams | undefined {
    if (!search) return undefined;
    if (search.property !== undefined) {
        warnDeprecated("find.vectorSearch.property", "`vectorSearch: { property }` is deprecated; name the column with `column`.");
    }
    return {
        property: search.column ?? search.property,
        vector: search.vector,
        ...(search.distance !== undefined && { distance: search.distance === "ip" ? "inner_product" : search.distance }),
        ...(search.threshold !== undefined && { threshold: search.threshold })
    };
}
