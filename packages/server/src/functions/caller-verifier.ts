/**
 * The host's token verifier, as the portable guards reach it.
 *
 * `requireAuth`, `requireAdmin` and `requireScope` live in
 * `@corabase/server/functions`, which carries no crypto. When no Corabase auth
 * middleware resolved the caller, they ask the verifier the Node host
 * installed here: `src/auth/middleware.ts` installs it as it loads, so it is
 * reachable wherever the server is. It verifies with the request's own backend
 * (`services.jwt`) first and the process default second; when neither is
 * configured it cannot verify anything. On a host that never loaded the
 * server nothing is installed. In both cases the guards answer 500
 * `AUTH_MIDDLEWARE_MISSING`.
 *
 * Keyed with `Symbol.for` because the root and `/functions` are separate
 * bundles: a module-local slot would be invisible to the other copy.
 *
 * @module
 */
import type { Context } from "hono";
import type { HonoEnv } from "../api/types";

/** What the Node host installs. */
export interface CallerVerifier {
    /**
     * Whether a token on this request could be verified at all: the backend
     * answering it, or the process default, has a signing key configured.
     */
    canVerify(c: Context<HonoEnv>): boolean;
    /**
     * Verify the request's bearer credential and set `user` on success.
     * `"verified"`: the caller is on the context. A `Response`: the refusal to
     * send, 401 for a missing or bad token.
     */
    verify(c: Context<HonoEnv>): Promise<"verified" | Response>;
}

const VERIFIER_SLOT = Symbol.for("@corabase/server:caller-verifier");

type GlobalWithVerifier = typeof globalThis & { [VERIFIER_SLOT]?: CallerVerifier };

/** @internal Installed by the Node host as it loads. */
export function installCallerVerifier(verifier: CallerVerifier | undefined): void {
    (globalThis as GlobalWithVerifier)[VERIFIER_SLOT] = verifier;
}

/** The verifier this process installed, if any. */
export function callerVerifier(): CallerVerifier | undefined {
    return (globalThis as GlobalWithVerifier)[VERIFIER_SLOT];
}
