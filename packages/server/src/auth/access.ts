/**
 * The access model this backend serves, and the one gate every scope check
 * goes through.
 *
 * The model — the app's declared roles and scopes beside the built-in ones —
 * comes from the users collection's `auth` block. Each backend holds its own
 * ({@link AccessControl}) and its route groups put it on the request, so the
 * checks below judge a caller against the backend answering them.
 *
 * Who holds what:
 *
 * - A credential that narrows its person — an API key, an MCP token — puts
 *   its scopes in the request context (`c.set("scopes", …)`) when it is
 *   verified. That list is the whole answer for it.
 * - Anyone else is a person (or the service key, which is the `admin` role),
 *   and holds what their roles hold: `scopesForRoles`.
 *
 * @module
 */

import type { Context, MiddlewareHandler } from "hono";
import {
    ADMIN_ROLE,
    ADMIN_SCOPES,
    BUILT_IN_SCOPES,
    hasAdminRole,
    isDataPlaneScope,
    parseScope,
    roleNameProblem,
    scopesBeyond,
    scopesForRoles,
    validateScopes,
    type AccessModel,
    type AuthTableDescriptor,
    type RoleDefinition,
    type ScopeDefinition
} from "@corabase/types";
import type { HonoEnv } from "../api/types";
import { ApiError } from "../api/errors";
import type { AuthRepository } from "./interfaces";
import { defaultAccessControl, processAccessControl, setDefaultAccessControl } from "./access-default";
import { requireScope, scopeMissing } from "../functions/guards";
import { getScopes, hasScope } from "../functions/context";

/** The account a personal key acts as, as it is now. Null when it no longer exists. */
export type KeyOwnerResolver = (uid: string) => Promise<{ roles: string[] } | null>;

/**
 * How a personal key finds its owner in an account store: the account as it
 * is now — a missing or disabled one is no owner — and its roles.
 *
 * One read where the store answers both at once: `getAccountAccessState`, the
 * statement every access token is already judged against, which reads roles
 * and `disabled_at` together. Otherwise the account, then its roles — the two
 * reads this always made, one round trip more per request.
 */
export function keyOwnerResolverFor(
    repo: Pick<AuthRepository, "getUserById" | "getUserRoleIds" | "getAccountAccessState">
): KeyOwnerResolver {
    if (typeof repo.getAccountAccessState === "function") {
        const readAccount = repo.getAccountAccessState.bind(repo);
        return async (uid) => {
            const account = await readAccount(uid);
            // A disabled owner's keys stop with them.
            if (!account || account.disabled) return null;
            return { roles: account.roles };
        };
    }
    return async (uid) => {
        const user = await repo.getUserById(uid);
        if (!user || user.disabled) return null;
        return { roles: await repo.getUserRoleIds(uid) };
    };
}

/**
 * One backend's access model — the app's declared roles and scopes beside the
 * built-in ones — and, when `auth.personalKeys` is on and the backend has an
 * account store to read owners from, how a personal key finds its owner.
 *
 * Every backend holds its own (`backend.services.access`), so a role one
 * backend declares grants nothing on another in the same process.
 */
export interface AccessControl {
    readonly model: AccessModel;
    /**
     * How a personal key finds its owner, or undefined when personal keys are
     * off — in which case every personal key, however valid, is refused.
     */
    readonly resolveKeyOwner?: KeyOwnerResolver;
}

/** The process default's access model. Built-ins only until one is configured. */
export function getAccessModel(): AccessModel {
    return defaultAccessControl().model;
}

/**
 * How a personal key finds its owner in the process default, or undefined
 * when personal keys are off there.
 */
export function getKeyOwnerResolver(): KeyOwnerResolver | undefined {
    return defaultAccessControl().resolveKeyOwner;
}

/**
 * Set the process default's access model, and — when the app enables
 * `auth.personalKeys` and has an account store to read owners from — how
 * personal keys find their owner. For a test, or a server wired by hand that
 * uses the module-level API; a backend built by `createCorabaseBackend` carries
 * its own.
 */
export function configureAccess(options: { model: AccessModel; resolveKeyOwner?: KeyOwnerResolver }): void {
    setDefaultAccessControl({ model: options.model, resolveKeyOwner: options.resolveKeyOwner });
}

// The process default lives in a leaf the portable scopes reader can import.
/** @internal */
export { defaultAccessControl, setDefaultAccessControl, processAccessControl } from "./access-default";

/**
 * The access control serving this request: the backend's whose route group is
 * answering it, or the process default for a route mounted outside any.
 */
export function accessOf(c: Context<HonoEnv>): AccessControl {
    return c.get("services")?.access ?? processAccessControl;
}

/** The resource names Corabase's own scopes use; an app scope may not reuse one. */
const BUILT_IN_RESOURCES = new Set(BUILT_IN_SCOPES.map(scope => scope.slice(0, scope.indexOf(":"))));

/** A declaration the access model cannot be built from. Fails the boot. */
export class AccessModelError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "AccessModelError";
    }
}

/**
 * Build the access model from the `auth` options of the table defined with
 * `defineAuthTable`, refusing anything that would read as a grant it is not.
 *
 * - `admin` may not be declared: it is built in and holds everything, and a
 *   declaration would either repeat that or quietly narrow it.
 * - An app scope may not reuse a built-in resource name (`logs:export`): the
 *   built-in resources are Corabase's, and a reader of `logs:*` should not have
 *   to know which half is whose.
 * - A role may not list a data-plane scope: a person's data access is the
 *   table's `rls`, so `data:write` on a role would grant nothing and look like
 *   it granted something.
 *
 * @param auth The auth table's descriptor `auth` (roles and scopes); absent when the project declares no
 *   auth table, which serves the built-in roles only.
 * @param table The auth table's name, for the messages.
 */
export function accessModelFromAuthTable(
    auth: Pick<AuthTableDescriptor, "roles" | "scopes"> | undefined,
    table = "users"
): AccessModel {
    const declaredScopes: Record<string, ScopeDefinition> = { ...(auth?.scopes ?? {}) };
    const declaredRoles: Record<string, RoleDefinition> = { ...(auth?.roles ?? {}) };
    const where = `the "${table}" auth table's \`auth\` options`;

    for (const [name, definition] of Object.entries(declaredScopes)) {
        const parsed = parseScope(name);
        if (!parsed || parsed.target !== undefined) {
            throw new AccessModelError(
                `auth.scopes: "${name}" in ${where} is not a scope name. Name scopes resource:action, ` +
                "lower-case, without a target — for example \"project:deploy\".");
        }
        const resource = name.slice(0, name.indexOf(":"));
        if (BUILT_IN_RESOURCES.has(resource)) {
            throw new AccessModelError(
                `auth.scopes: "${name}" in ${where} uses the built-in resource "${resource}". ` +
                `App scopes need their own resource name; the built-in ones are ${[...BUILT_IN_RESOURCES].join(", ")}.`);
        }
        if (typeof definition?.label !== "string" || definition.label.trim() === "") {
            throw new AccessModelError(`auth.scopes: "${name}" in ${where} needs a label — it is what a person granting it reads.`);
        }
    }

    const model: AccessModel = { roles: declaredRoles, scopes: declaredScopes };

    for (const [role, definition] of Object.entries(declaredRoles)) {
        if (role === ADMIN_ROLE) {
            throw new AccessModelError(
                `auth.roles: "admin" in ${where} is built in — it holds every scope — and cannot be declared. ` +
                "Declare a role with another name for a narrower set.");
        }
        if (!Array.isArray(definition?.scopes)) {
            throw new AccessModelError(`auth.roles: "${role}" in ${where} needs a scopes list.`);
        }
        const dataPlane = definition.scopes.filter(scope => isDataPlaneScope(parseScope(scope)?.scope ?? ""));
        if (dataPlane.length > 0) {
            throw new AccessModelError(
                `auth.roles: "${role}" in ${where} lists ${dataPlane.join(", ")}. ` +
                "Every signed-in person already holds the data plane; what they may do with rows is the " +
                "table's `rls`. List admin-plane and app scopes only.");
        }
        const problems = validateScopes(definition.scopes, model);
        if (problems.length > 0) {
            throw new AccessModelError(
                `auth.roles: "${role}" in ${where} lists ${problems.map(p => `"${p.scope}" (${p.reason})`).join(", ")}. ` +
                `Role scopes are ${ADMIN_SCOPES.join(", ")} and the app's own auth.scopes.`);
        }
    }

    return model;
}

/** Narrow a context's user to the roles it carries. */
function rolesOf(user: unknown): string[] {
    if (typeof user !== "object" || user === null || !("roles" in user)) return [];
    const roles = user.roles;
    return Array.isArray(roles) ? roles.filter((role): role is string => typeof role === "string") : [];
}

/**
 * Whether this request's caller holds the `admin` role. The service key signs
 * in as one.
 */
export function callerIsAdmin(c: Context<HonoEnv>): boolean {
    return hasAdminRole(rolesOf(c.get("user")));
}

// `requireScope`, `hasScope` and `scopeMissing` have one implementation, in
// `../functions`: the root and `@corabase/server/functions` export the same
// functions. Re-exported here for the server's own routes.
export { requireScope, scopeMissing, hasScope };

/**
 * Refuse a request unless its caller holds the scope for its HTTP method:
 * `read` for GET and HEAD, `write` for everything else. For an admin surface
 * whose reads and writes split exactly along the method.
 */
export function requireScopeByMethod(scopes: { read: string; write: string }): MiddlewareHandler<HonoEnv> {
    const read = requireScope(scopes.read);
    const write = requireScope(scopes.write);
    return async (c, next) => {
        const method = c.req.method.toUpperCase();
        return (method === "GET" || method === "HEAD" ? read : write)(c, next);
    };
}

/**
 * What a set of roles holds beyond this request's caller — the scopes, plus
 * `admin` itself when the roles include it and the caller does not hold it.
 * Empty when the caller covers every one.
 *
 * `admin` is named separately because it is more than its scopes: it is the
 * RLS role that reads every row, so a role listing every admin-plane scope
 * still cannot hand it out.
 */
function beyondCaller(c: Context<HonoEnv>, roles: readonly string[]): string[] {
    const beyond = scopesBeyond(scopesForRoles(roles, accessOf(c).model), getScopes(c) ?? []);
    if (hasAdminRole(roles) && !hasAdminRole(rolesOf(c.get("user")))) beyond.unshift(ADMIN_ROLE);
    return beyond;
}

/**
 * Refuse to let the caller act on an account — edit it, reset its password,
 * delete it — when that account holds anything the caller does not.
 *
 * `users:write` is the scope that lets a support role manage accounts, and
 * without this it would also let that role reset an administrator's password
 * and sign in as them.
 */
export function assertMayManageAccount(c: Context<HonoEnv>, targetRoles: readonly string[]): void {
    const beyond = beyondCaller(c, targetRoles);
    if (beyond.length > 0) {
        throw new ApiError(403, "ACCOUNT_OUTRANKS_CALLER",
            `This account holds ${beyond.join(", ")}, which you do not, so you cannot change it.`,
            { beyond });
    }
}

/**
 * Read a `roles` body field as the exact list that is then judged and written.
 *
 * Every entry must be a string `roleNameProblem` accepts. Filtering out the bad
 * entries instead is how the ceiling once judged one list and the write stored
 * another: `["support", ["admin"]]` was judged as `["support"]` and written as
 * `{support,admin}`, and `"support,admin"` was one undeclared role to the check
 * and two roles to Postgres.
 */
export function readRoleNames(value: unknown): string[] {
    if (!Array.isArray(value)) {
        throw new ApiError(400, "INVALID_ROLE", "roles must be an array of role names, e.g. [\"editor\"]");
    }
    const problems = value.flatMap(entry => {
        const problem = roleNameProblem(entry);
        return problem ? [`${JSON.stringify(entry)} ${problem}`] : [];
    });
    if (problems.length > 0) {
        throw new ApiError(400, "INVALID_ROLE",
            `Not valid role names: ${problems.join("; ")}. A role name is a non-empty string without , { } " \\ or control characters.`,
            { problems });
    }
    return [...new Set<string>(value)];
}

/** Refuse to let the caller grant roles that hold anything the caller does not. */
export function assertMayGrantRoles(c: Context<HonoEnv>, roles: readonly string[]): void {
    const beyond = beyondCaller(c, roles);
    if (beyond.length > 0) {
        throw new ApiError(403, "ROLE_EXCEEDS_CALLER",
            `These roles hold ${beyond.join(", ")}, which you do not, so you cannot grant them.`,
            { beyond });
    }
}
