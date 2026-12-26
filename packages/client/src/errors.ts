import { CorabaseApiError } from "@corabase/types";

/**
 * Is it the table that is not there, rather than a row of it? A server before
 * 0.44 says `NOT_FOUND` for both.
 */
export const isTableNotServed = (error: unknown): boolean =>
    error instanceof CorabaseApiError && error.status === 404 && (error.code === "TABLE_NOT_FOUND" || error.code === "NO_TABLES");

/**
 * Client-side logic error (e.g. accessing an unknown table when a typed
 * dictionary is available). A subclass of {@link CorabaseApiError}, so a single
 * `catch (e) { if (e instanceof CorabaseApiError) ... }` covers it too.
 *
 * The canonical definition now lives in `@corabase/types`; re-exported here to
 * preserve the historical `import { CorabaseClientError } from ".../errors"` path.
 */
export { CorabaseClientError } from "@corabase/types";
