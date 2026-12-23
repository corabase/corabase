import { ApiError } from "@corabase/server";
import type { RuntimeTable } from "../model/runtime-table";
import { declaredCheckViolation } from "./check-violation";
import { extractPgError, pgErrorToFriendlyMessage } from "./pg-error-utils";

/** A row others still reference, in the words Postgres has for it; 23503 is also a save's link to a row that is not there. */
const STILL_REFERENCED = /^update or delete on table/i;

/**
 * The 4xx for a write whose data the database refused: SQLSTATE classes 22
 * (data exception) and 23 (integrity constraint violation), which are the
 * caller's. `undefined` for any other failure.
 *
 * Within class 23, a conflict with rows already there is a 409 rather than a
 * 400: a duplicate key, a row an exclusion constraint finds overlapping another
 * (23P01), and a row other rows still reference. A delete refused by a foreign
 * key is the last whichever way the key is declared — `RESTRICT` raises 23001,
 * `NO ACTION` raises 23503 — while a *save* raising 23503 named a target that
 * does not exist, which is the caller's data.
 */
export function dataRefusal(
    error: unknown,
    collectionSlug: string,
    runtime: RuntimeTable | undefined,
    operation?: "save" | "delete"
): ApiError | undefined {
    const pgError = extractPgError(error);
    if (!pgError) return undefined;
    // A declared rule the database refused answers as the API's own check of it does.
    const declared = declaredCheckViolation(pgError, runtime?.descriptor);
    if (declared) return declared;
    if (!/^2[23]/.test(pgError.code ?? "")) return undefined;
    const { message, code, violations } = pgErrorToFriendlyMessage(pgError, collectionSlug, { table: runtime?.descriptor });
    /** Carries the field(s), never the values. */
    const details = violations.length > 0 ? { collection: collectionSlug, violations } : undefined;
    const deletes = operation ? operation === "delete" : STILL_REFERENCED.test(pgError.message);
    const conflict = code === "23505" || code === "23001" || code === "23P01" || (code === "23503" && deletes);
    return conflict
        ? ApiError.conflict(message, `PG_${code}`, details)
        : ApiError.badRequest(message, `PG_${code}`, details);
}
