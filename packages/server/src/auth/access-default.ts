/**
 * The process default access control: what a scope check answers with on a
 * route mounted outside any backend's route groups.
 *
 * A leaf of its own, importing types only, because the scope reader in
 * `@corabase/server/functions` reads it and that entry point must load on a
 * runtime with no Node built-ins. The slot is keyed with `Symbol.for`, as the
 * `corabase` singleton's is: the root and `/functions` are separate bundles,
 * and a module-local would give each its own default, so a backend installed
 * through one would be invisible to a guard imported from the other.
 *
 * @module
 */
import type { AccessModel } from "@corabase/types";
import type { AccessControl } from "./access";

/** Built-ins only: `EMPTY_ACCESS_MODEL`, restated so this leaf imports no value. */
const EMPTY_MODEL: AccessModel = { roles: {}, scopes: {} };

const ACCESS_SLOT = Symbol.for("@corabase/server:process-access");

type GlobalWithAccess = typeof globalThis & { [ACCESS_SLOT]?: AccessControl };

function current(): AccessControl {
    return (globalThis as GlobalWithAccess)[ACCESS_SLOT] ?? { model: EMPTY_MODEL };
}

/** @internal The process default itself, to install another or to restore it. */
export function defaultAccessControl(): AccessControl {
    return current();
}

/** @internal See {@link defaultAccessControl}. */
export function setDefaultAccessControl(access: AccessControl): void {
    (globalThis as GlobalWithAccess)[ACCESS_SLOT] = access;
}

/**
 * The process default as an {@link AccessControl} that follows it — what a
 * route or a key check built outside any backend falls back to.
 */
export const processAccessControl: AccessControl = {
    get model() {
        return current().model;
    },
    get resolveKeyOwner() {
        return current().resolveKeyOwner;
    }
};
