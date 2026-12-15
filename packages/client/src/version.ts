/**
 * The version of this `@corabase/client`, injected from its `package.json` by
 * the build (`vite.config.ts`). Run from source, as the unit tests do, it is
 * `0.0.0-dev`.
 */
declare const __CORABASE_CLIENT_VERSION__: string | undefined;

/** This SDK's version, as its `package.json` says. */
export const CLIENT_VERSION: string =
    typeof __CORABASE_CLIENT_VERSION__ === "string" ? __CORABASE_CLIENT_VERSION__ : "0.0.0-dev";

/**
 * What the SDK sends as `x-corabase-client` on every request, and as `client`
 * in the socket's `AUTHENTICATE` frame: `js/<version>`.
 */
export const CLIENT_IDENTIFIER = `js/${CLIENT_VERSION}`;
