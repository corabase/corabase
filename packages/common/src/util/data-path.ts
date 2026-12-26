/**
 * A data path — `folders/f1/docs`, a table, a row's key, a relation of that row
 * — as one string, for the doors that carry one: the socket, the driver, the
 * admin panel.
 *
 * A key is whatever text the database holds, so a `/` inside one is written
 * `%2F`: bare, it would end the key there and address another row. A `%` is
 * written `%25` only where it would otherwise read as one of those two, so
 * every key without a slash is written as it is.
 */

/** The segments as one path. Every key in it comes back from {@link splitDataPath} as it is here. */
export function joinDataPath(segments: readonly (string | number)[]): string {
    return segments
        .map(segment => String(segment).replace(/%(?=2f|25)/gi, "%25").replace(/\//g, "%2F"))
        .join("/");
}

/** The segments of a path, keys as the database holds them. Empty ones, from a doubled or outer slash, name nothing. */
export function splitDataPath(path: string): string[] {
    return path.split("/")
        .filter(segment => segment !== "")
        .map(segment => segment.replace(/%(2f|25)/gi, (_, code: string) => code === "25" ? "%" : "/"));
}
