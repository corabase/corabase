import { ApiError } from "@corabase/server";
import { PAGE_WITH_OFFSET_MESSAGE } from "@corabase/common";

/** One of a window's two numbers off a frame: absent, or a whole number from `minimum` up. */
function windowNumber(value: unknown, name: "offset" | "page", minimum: number): number | undefined {
    if (value === undefined || value === null) return undefined;
    if (typeof value !== "number" || !Number.isInteger(value) || value < minimum) {
        throw ApiError.badRequest(
            `Invalid \`${name}\` parameter: expected a whole number of ${minimum} or more, got ${JSON.stringify(value)}.`,
            name === "offset" ? "INVALID_OFFSET" : "INVALID_PAGE"
        );
    }
    return value;
}

/**
 * The offset a socket's list read starts at, by the REST query parser's rules:
 * a whole number, or a `page` of `limit` rows, never both. A `page` was
 * dropped, so page two answered page one; a negative offset answered the first
 * page too.
 */
export function windowOffset(window: { offset?: unknown; page?: unknown }, limit: number): number | undefined {
    const offset = windowNumber(window.offset, "offset", 0);
    const page = windowNumber(window.page, "page", 1);
    if (page === undefined) return offset;
    if (offset !== undefined) throw ApiError.badRequest(PAGE_WITH_OFFSET_MESSAGE, "PAGE_WITH_OFFSET");
    return (page - 1) * limit;
}
