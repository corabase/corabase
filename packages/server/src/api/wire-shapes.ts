/**
 * Which wire shapes a caller reads: the 1.0 ones, or the ones before them.
 *
 * A deployed frontend keeps the SDK it was built with while Cloud swaps the
 * runtime under it, so a response must not change shape for a caller that did
 * not ask for the change. The SDK says which version it is on every request
 * (`x-corabase-client: js/<version>`, and `client` in the socket's
 * `AUTHENTICATE` frame); a server answers the shapes settled for 1.0 only to
 * an SDK at or above {@link NEW_WIRE_SHAPES_SINCE}, and everyone else — an
 * older SDK, a `curl`, a client that names itself some other way — gets the
 * shapes it always got.
 *
 * What the gate covers, each documented where it is answered:
 *
 * - the error codes `CLIENT_SCHEMA_STALE` and `DATABASE_SCHEMA_STALE`, where
 *   an older caller is told `SCHEMA_DRIFT` for both (`errors.ts`);
 * - storage: a listing as `{ data, meta }`, and the error envelope for the
 *   two requests that named no object (`storage/routes.ts`);
 * - the socket's error frames, every one carrying `payload.error` as
 *   `{ message, code }` (`server-postgres`'s socket and realtime service).
 *
 * Request names are not gated: a server reads the old spelling and the new.
 *
 * This file imports nothing at runtime: `errors.ts` reads it, and `errors.ts`
 * is in the graph of `@corabase/server/functions`.
 *
 * @module
 */

/**
 * The first SDK that reads the 1.0 wire shapes. Any 0.43 prerelease
 * (`0.43.0-rc.1`) and any `1.0.0-rc` is at or above it: a prerelease of
 * 0.43.0 counts as 0.43.0, and `-0` is the lowest prerelease there is.
 */
export const NEW_WIRE_SHAPES_SINCE = "0.43.0-0";

/**
 * The header an SDK names itself in. `CLIENT_VERSION_HEADER` in
 * `@corabase/types`, spelt out because this file may not import it at runtime
 * (a test holds the two equal).
 */
export const CLIENT_HEADER = "x-corabase-client";

/** `major.minor.patch` of a version, with a prerelease counted as its release. */
function versionCore(version: string): [number, number, number] | undefined {
    const match = /^(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.exec(version.trim());
    if (!match) return undefined;
    return [Number(match[1]), Number(match[2]), Number(match[3])];
}

const SINCE = versionCore(NEW_WIRE_SHAPES_SINCE) as [number, number, number];

/**
 * Does the SDK that named itself `client` read the 1.0 wire shapes?
 *
 * `client` is what the SDK sends: `js/<semver>`. Missing, malformed, another
 * SDK's prefix, or a version below {@link NEW_WIRE_SHAPES_SINCE} — the old
 * shapes. A source build of the SDK calls itself `js/0.0.0-dev`, which is
 * below it too; the SDK reads both shapes, so that costs nothing.
 */
export function clientReadsNewWireShapes(client: string | null | undefined): boolean {
    if (typeof client !== "string" || !client.startsWith("js/")) return false;
    const core = versionCore(client.slice(3));
    if (!core) return false;
    for (let i = 0; i < 3; i++) {
        if (core[i] !== SINCE[i]) return core[i] > SINCE[i];
    }
    // The same release, or a prerelease of it: `-0` is below every other one.
    return true;
}

/** What {@link requestReadsNewWireShapes} reads a request through: a Hono context, or anything with its `req.header`. */
export interface ClientHeaderSource {
    req: { header(name: string): string | undefined };
}

/** Does the SDK that sent this request read the 1.0 wire shapes? See {@link clientReadsNewWireShapes}. */
export function requestReadsNewWireShapes(c: ClientHeaderSource): boolean {
    const header = typeof c.req?.header === "function" ? c.req.header(CLIENT_HEADER) : undefined;
    return clientReadsNewWireShapes(header);
}
