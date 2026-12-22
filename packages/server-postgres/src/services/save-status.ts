import { ApiError } from "@corabase/server";
import type { EntityStatus, SaveProps } from "@corabase/types";

const STATUSES: ReadonlySet<unknown> = new Set<EntityStatus>(["new", "existing", "copy"]);

/**
 * What a save is: its `status`, checked, or the one its shape means when it
 * names none.
 *
 * `status` decides which checks a write gets. An id sent with none, or with
 * a word nobody knows, addressed the stored row (the statement is an UPDATE)
 * while every check read it as a create: `beforeDelete` and the trash rules
 * were skipped, and the create stamps handed the row to whoever sent it. The
 * type requires `status`; a frame off the wire is not held to the type.
 *
 * - An unknown status is refused.
 * - None, with an id: an update of that row, under an update's checks. An
 *   upsert states no such thing, since it may create the row.
 * - None, without an id: a create.
 */
export function saveStatusOf(request: Pick<SaveProps, "id" | "upsert"> & { status?: unknown }): EntityStatus {
    const { status, id, upsert } = request;
    if (status === undefined || status === null) {
        return id !== undefined && id !== null && id !== "" && upsert !== true ? "existing" : "new";
    }
    if (!isEntityStatus(status)) {
        throw ApiError.badRequest(
            `Unknown save status ${JSON.stringify(status)}. Expected "new", "existing" or "copy".`
        );
    }
    return status;
}

function isEntityStatus(status: unknown): status is EntityStatus {
    return STATUSES.has(status);
}
