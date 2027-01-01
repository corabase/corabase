import jwt from "jsonwebtoken";
import { createPublicKey, type KeyObject } from "crypto";
import { logger } from "../utils/logger";

/**
 * Minimal JWKS-backed id_token verification, shared by the OIDC providers.
 *
 * Apple's id_token used to be `split(".")` + `JSON.parse`, justified by the
 * comment "we only need the payload". That skips `aud` — nothing confirmed the
 * token was minted for *this* Services ID rather than another one under the
 * same Apple team — along with `iss`, `exp` and the signature. Microsoft did
 * not request an id_token at all and inferred verification from a directory
 * attribute instead.
 *
 * Deliberately hand-rolled rather than pulling in a JWKS client: the only
 * cryptography here is `jsonwebtoken`'s (already a dependency) and Node's own
 * JWK→KeyObject import. What this file adds is key discovery and a cache.
 */

export interface OidcIdTokenClaims {
    sub: string;
    iss: string;
    aud: string | string[];
    exp: number;
    email?: string;
    email_verified?: boolean | string;
    nonce?: string;
    [claim: string]: unknown;
}

export interface VerifyOidcIdTokenOptions {
    /** The compact JWS to verify. */
    idToken: string;
    /** JWKS endpoint of the issuer. */
    jwksUri: string;
    /**
     * Expected `iss`. A `RegExp` is for multi-tenant issuers whose tenant id is
     * part of the issuer URL (Entra ID with `tenantId: "common"`); everything
     * else passes the exact string.
     */
    issuer: string | RegExp;
    /** Expected `aud` — the client/services id this backend is configured with. */
    audience: string;
    /** Permitted signing algorithms. Defaults to RS256, which is what Apple and Entra use. */
    algorithms?: jwt.Algorithm[];
    /** Seconds of clock skew tolerated on `exp`/`iat`. Defaults to 60. */
    clockToleranceSec?: number;
    /** Expected `nonce`, when the client bound one to the authorization request. */
    nonce?: string;
    /** Injection point for tests; defaults to global `fetch`. */
    fetchImpl?: typeof fetch;
}

interface Jwk {
    kid?: string;
    kty?: string;
    alg?: string;
    use?: string;
    [param: string]: unknown;
}

interface CachedJwks {
    keys: Jwk[];
    fetchedAt: number;
}

const JWKS_TTL_MS = 10 * 60 * 1000;
/**
 * How soon the keys may be asked for again over a `kid` they do not have. The
 * `kid` is read before any signature is checked, so whoever sends tokens picks
 * it: without this each made-up one was a request to the issuer.
 */
const JWKS_REFRESH_COOLDOWN_MS = 30 * 1000;
/**
 * How long the last keys go on being used while the issuer does not answer. An
 * issuer that is down for a minute is no reason to refuse everybody it signed in.
 */
const JWKS_STALE_MS = 24 * 60 * 60 * 1000;
const JWKS_TIMEOUT_MS = 10 * 1000;

/**
 * The issuer's keys could not be read, so nothing is known about the token. Not
 * the same as a bad token: a caller that ends a session on a bad one must not
 * end it on this.
 */
export class JwksUnavailableError extends Error {
    constructor(jwksUri: string, cause: unknown) {
        super(`The signing keys at ${jwksUri} could not be read: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
        this.name = "JwksUnavailableError";
    }
}
const jwksCache = new Map<string, CachedJwks>();
/** The request each issuer's keys are being read with, which callers at the same moment share. */
const jwksInFlight = new Map<string, Promise<Jwk[]>>();

/** Drops the JWKS cache. Exported for tests; nothing in the runtime calls it. */
export function resetJwksCache(): void {
    jwksCache.clear();
    jwksInFlight.clear();
}

async function loadJwks(jwksUri: string, fetchImpl: typeof fetch, forceRefresh: boolean): Promise<Jwk[]> {
    const cached = jwksCache.get(jwksUri);
    if (cached && Date.now() - cached.fetchedAt < (forceRefresh ? JWKS_REFRESH_COOLDOWN_MS : JWKS_TTL_MS)) {
        return cached.keys;
    }
    const underWay = jwksInFlight.get(jwksUri);
    if (underWay) return underWay;
    const request = fetchJwks(jwksUri, fetchImpl).catch((error: unknown) => {
        // Asked again over a key these do not have, the old ones are no answer.
        if (!forceRefresh && cached && Date.now() - cached.fetchedAt < JWKS_STALE_MS) {
            logger.warn("[auth] The issuer's signing keys could not be read; going on with the last ones", {
                jwksUri, error: error instanceof Error ? error.message : String(error)
            });
            return cached.keys;
        }
        throw new JwksUnavailableError(jwksUri, error);
    }).finally(() => {
        if (jwksInFlight.get(jwksUri) === request) jwksInFlight.delete(jwksUri);
    });
    jwksInFlight.set(jwksUri, request);
    return request;
}

async function fetchJwks(jwksUri: string, fetchImpl: typeof fetch): Promise<Jwk[]> {
    const response = await fetchImpl(jwksUri, { signal: AbortSignal.timeout(JWKS_TIMEOUT_MS) });
    if (!response.ok) {
        throw new Error(`JWKS fetch failed (${response.status})`);
    }
    const body = await response.json() as { keys?: Jwk[] };
    const keys = Array.isArray(body.keys) ? body.keys : [];
    jwksCache.set(jwksUri, { keys, fetchedAt: Date.now() });
    return keys;
}

function toKeyObject(jwk: Jwk): KeyObject {
    // `format: "jwk"` is Node's own importer — no third-party JWK parsing.
    return createPublicKey({ key: jwk as Record<string, unknown>, format: "jwk" } as Parameters<typeof createPublicKey>[0]);
}

function decodeKid(idToken: string): string | undefined {
    const decoded = jwt.decode(idToken, { complete: true });
    return decoded?.header?.kid;
}

/**
 * Verify an id_token's signature, `aud`, `iss` and `exp`, and return its claims.
 *
 * Throws on any failure — callers treat a throw as "reject this sign-in",
 * never as "continue without the claims".
 */
export async function verifyOidcIdToken(options: VerifyOidcIdTokenOptions): Promise<OidcIdTokenClaims> {
    const {
        idToken,
        jwksUri,
        issuer,
        audience,
        algorithms = ["RS256"],
        clockToleranceSec = 60,
        nonce,
        fetchImpl = fetch
    } = options;

    if (!idToken || typeof idToken !== "string") {
        throw new Error("id_token missing");
    }

    const kid = decodeKid(idToken);

    // An unknown `kid` is the normal signal that the issuer rotated its keys,
    // so miss the cache once before giving up.
    let keys = await loadJwks(jwksUri, fetchImpl, false);
    let jwk = keys.find((k) => !kid || k.kid === kid);
    if (!jwk) {
        keys = await loadJwks(jwksUri, fetchImpl, true);
        jwk = keys.find((k) => !kid || k.kid === kid);
    }
    if (!jwk) {
        throw new Error(`No JWKS key matches kid "${kid ?? "<none>"}"`);
    }

    const claims = jwt.verify(idToken, toKeyObject(jwk), {
        algorithms,
        audience,
        clockTolerance: clockToleranceSec
    }) as OidcIdTokenClaims;

    // `jsonwebtoken` only compares `iss` against a string or a list, so the
    // multi-tenant case is checked here rather than passed through.
    const issuerOk = typeof issuer === "string" ? claims.iss === issuer : issuer.test(String(claims.iss ?? ""));
    if (!issuerOk) {
        throw new Error(`Unexpected id_token issuer "${claims.iss}"`);
    }

    if (nonce !== undefined && claims.nonce !== nonce) {
        throw new Error("id_token nonce mismatch");
    }

    return claims;
}

/**
 * `verifyOidcIdToken` that reports failure as `null` and logs it, for the one
 * call site that has to decide between "reject" and "degrade".
 */
export async function tryVerifyOidcIdToken(
    providerId: string,
    options: VerifyOidcIdTokenOptions
): Promise<OidcIdTokenClaims | null> {
    try {
        return await verifyOidcIdToken(options);
    } catch (error) {
        logger.error(`[${providerId}] id_token verification failed`, {
            error: error instanceof Error ? error.message : error
        });
        return null;
    }
}
