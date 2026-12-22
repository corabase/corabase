/**
 * The custom claims of an MCP caller: what `customizeAccessToken` puts on a
 * session token, which a tenancy rule (`tenant: { from: { claim } }`) and a
 * policy (`cora.jwt()`) read.
 *
 * An MCP access token carries none, so a claim-tenanted table was empty over
 * MCP for the same person REST serves its rows to. Kept beside the caller
 * rather than on it, and resolved on the first call that reaches the
 * database: listing tools needs no claims, and the hook may be slow.
 */
import type { AuthAdapter } from "@corabase/types";
import type { McpCaller } from "./mcp-tools.js";

type Claims = Record<string, unknown> | undefined;

const claimsOf = new WeakMap<McpCaller, () => Promise<Claims>>();

/** The caller, with where its claims come from. Asked at most once per caller. */
export function withCallerClaims(caller: McpCaller, resolve: () => Promise<Claims>): McpCaller {
    let resolved: Promise<Claims> | undefined;
    claimsOf.set(caller, () => (resolved ??= resolve()));
    return caller;
}

/** The claims this caller's session token would carry now, or undefined when it has none. */
export async function callerClaims(caller: McpCaller): Promise<Claims> {
    return claimsOf.get(caller)?.();
}

/**
 * The claims a token minted for this account now would carry, as
 * impersonation reads them. An adapter that cannot look an account up has
 * none to give.
 */
export async function currentClaims(adapter: AuthAdapter | undefined, uid: string): Promise<Claims> {
    return (await adapter?.resolveUser?.(uid))?.claims;
}
