/**
 * The callers a policy lets in, as {@link World}s an expression can be read for.
 *
 * Decided by the role a caller arrives as and by whose functions the policy
 * calls. On a Supabase project Corabase also serves, `anon` comes through
 * PostgREST with the anon key's claims and no `app.*` settings, and `cora_user`
 * comes through Corabase with `cora.uid()` at `'anonymous'` and no claims.
 */
import type { DbPolicy, DbSnapshot } from "../types";
import { DEFAULT_CORABASE_REQUEST_ROLE } from "../types";

import { bool, isAlwaysTrueFor, isUnconditionalTrue, NULL, text, UNKNOWN, type Value, type World } from "./evaluate";
import { ANONYMOUS_ROLES, isCorabaseDatabase, isPublicRole, policyReachedBy, relationAt, sameRole } from "./util";

/**
 * The role(s) a Corabase app runs every request as, signed-in or not: what the
 * scan resolved (`--request-role`, the roles recorded in `cora.schema_meta`),
 * or `cora_user` for a snapshot that carries none.
 */
export const requestRolesOf = (snapshot: DbSnapshot): string[] =>
    snapshot.requestRoles && snapshot.requestRoles.length > 0 ? snapshot.requestRoles : [DEFAULT_CORABASE_REQUEST_ROLE];

const CALLER: Value = { kind: "caller" };
const PRESENT: Value = { kind: "unknown", nonNull: true };

type Calls = Record<"uid" | "roles" | "jwt" | "is_anonymous", Value>;

const inSchemas = (schemas: string[], calls: Partial<Calls & { role: Value }>): Record<string, Value> =>
    Object.fromEntries(schemas.flatMap((schema) => Object.entries(calls).map(([name, value]) => [`${schema}.${name}`, value])));

/** What Corabase's request path sets, and its functions therefore return. */
function corabaseWorld(snapshot: DbSnapshot, signedIn: boolean): World {
    const uid = signedIn ? CALLER : text("anonymous");
    const jwt: Value = {
        kind: "json",
        fields: { sub: uid, roles: PRESENT, is_anonymous: bool(false) },
        rest: signedIn ? UNKNOWN : NULL
    };
    const roles = signedIn ? PRESENT : text("anon");
    const calls: Calls = { uid, roles, jwt, is_anonymous: bool(false) };
    return {
        calls: {
            ...inSchemas(["cora", "rebase"], calls),
            ...(snapshot.authHelpers === "corabase" ? inSchemas(["auth"], calls) : {}),
            // Unset, or empty where Corabase also fills Supabase's claims.
            ...(snapshot.authHelpers === "supabase" && !signedIn ? { "auth.uid": NULL } : {})
        },
        settings: { "app.uid": uid, "app.user_id": uid, "app.user_roles": roles, "app.jwt": jwt }
    };
}

/** What PostgREST sets from the request's JWT, and Supabase's functions return. */
function supabaseWorld(signedIn: boolean, currentUser?: string): World {
    const role = text(signedIn ? "authenticated" : "anon");
    const jwt: Value = {
        kind: "json",
        fields: { role, iss: PRESENT, exp: PRESENT, iat: PRESENT, ref: PRESENT, ...(signedIn ? { sub: CALLER, is_anonymous: bool(false) } : {}) },
        rest: signedIn ? UNKNOWN : NULL
    };
    return {
        calls: {
            ...inSchemas(["auth"], { uid: signedIn ? CALLER : NULL, role, jwt }),
            // Nothing set `app.*` on this request.
            ...inSchemas(["cora", "rebase"], {
                uid: NULL,
                roles: text(""),
                jwt: { kind: "json", fields: {}, rest: NULL },
                is_anonymous: bool(false)
            })
        },
        settings: { "request.jwt.claims": jwt },
        ...(currentUser ? { currentUser } : {})
    };
}

/** A world, and whether the database itself says its functions answer that way. */
export interface Reading {
    world: World;
    /** False where the convention is assumed: whatever sets the claims decides. */
    certain: boolean;
}

const isRequestRole = (snapshot: DbSnapshot, role: string): boolean =>
    isCorabaseDatabase(snapshot) && requestRolesOf(snapshot).some((name) => sameRole(name, role));

const hasSupabaseHelpers = (snapshot: DbSnapshot): boolean =>
    snapshot.authHelpers === "supabase" || (snapshot.platform === "supabase" && snapshot.authHelpers === undefined);

/** The signed-out callers that arrive as `role`. */
export function signedOutReadings(snapshot: DbSnapshot, role: string): Reading[] {
    if (isRequestRole(snapshot, role)) return [{ world: corabaseWorld(snapshot, false), certain: true }];
    if (!ANONYMOUS_ROLES.includes(role.toLowerCase())) return [];
    const named = isPublicRole(role) ? undefined : role;
    if (snapshot.platform === "corabase") {
        return isPublicRole(role) ? [{ world: corabaseWorld(snapshot, false), certain: true }] : [];
    }
    return [{ world: supabaseWorld(false, named), certain: hasSupabaseHelpers(snapshot) }];
}

/** The signed-in callers that arrive as `role`: anyone with an account, and nothing else known of them. */
export function signedInReadings(snapshot: DbSnapshot, role: string): Reading[] {
    if (isRequestRole(snapshot, role)) return [{ world: corabaseWorld(snapshot, true), certain: true }];
    if (sameRole(role, "authenticated")) return [{ world: supabaseWorld(true, role), certain: hasSupabaseHelpers(snapshot) }];
    if (!isPublicRole(role)) return [];
    return [snapshot.platform === "corabase"
        ? { world: corabaseWorld(snapshot, true), certain: true }
        : { world: supabaseWorld(true), certain: hasSupabaseHelpers(snapshot) }];
}

/** The roles callers reach `policy` as; PUBLIC stands for itself only when no exposed role is named. */
function reachingRoles(snapshot: DbSnapshot, policy: DbPolicy): string[] {
    const reached = policyReachedBy(snapshot, policy);
    if (!reached.includes("PUBLIC")) return reached;
    const named = snapshot.exposedRoles.filter((role) => !isPublicRole(role));
    const reaching = policyReachedBy(snapshot, { ...policy, roles: named });
    return reaching.length > 0 ? reaching : ["PUBLIC"];
}

/** Is `clause` a constant truth on the policy's table? */
export const isOpenToAll = (snapshot: DbSnapshot, policy: DbPolicy, clause: string | null): boolean =>
    isUnconditionalTrue(clause, relationAt(snapshot, policy.schema, policy.table));

/**
 * Who `clause` is true for on every row: a signed-out caller, else any signed-in
 * one, else nobody it can be certain of.
 */
export function everyRowFor(
    snapshot: DbSnapshot,
    policy: DbPolicy,
    clause: string | null
): { who: "signed-out" | "signed-in"; role: string; certain: boolean } | null {
    if (clause === null) return null;
    const rel = relationAt(snapshot, policy.schema, policy.table);
    const roles = reachingRoles(snapshot, policy);
    const kinds = [["signed-out", signedOutReadings], ["signed-in", signedInReadings]] as const;
    for (const [who, readings] of kinds) {
        const open = roles.flatMap((role) => readings(snapshot, role)
            .filter(({ world }) => isAlwaysTrueFor(clause, world, rel))
            .map(({ certain }) => ({ who, role, certain })));
        const worst = open.find(({ certain }) => certain) ?? open[0];
        if (worst) return worst;
    }
    return null;
}

/**
 * Does a RESTRICTIVE clause take any row away from a caller arriving as `role`?
 * Judged for the caller with the least: a gate every signed-out request passes is
 * no gate for the role they arrive as.
 */
export function restrictsRole(snapshot: DbSnapshot, gate: DbPolicy, clause: string | null, role: string): boolean {
    if (clause === null || isOpenToAll(snapshot, gate, clause)) return false;
    const rel = relationAt(snapshot, gate.schema, gate.table);
    const signedOut = signedOutReadings(snapshot, role);
    const readings = signedOut.length > 0 ? signedOut : signedInReadings(snapshot, role);
    return !readings.some(({ world, certain }) => certain && isAlwaysTrueFor(clause, world, rel));
}
