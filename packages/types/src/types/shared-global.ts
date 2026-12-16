/**
 * The object behind a process-wide slot on `globalThis`, found under any of the
 * `Symbol.for` names the slot has had.
 *
 * Shared state lives on `globalThis` so that two copies of this package in one
 * process agree (see `registry()` in resources.ts). The names moved with the
 * package (`@rebasepro/types.*` up to 0.38, `@corabase/types.*` since 0.39), and
 * a copy that read only its own spelling shared nothing with a copy from the
 * other side: a driver built against `@rebasepro/types` registered resources,
 * kinds and capabilities into a registry this copy never read.
 *
 * So the slot is looked up under each name in turn, and the first value
 * `accepts` takes is the one. It is put only under the first name (the current
 * one) when that is empty: every copy in a deployed process is 0.39 or later,
 * so none reads the old names any more. A name another copy already holds is
 * never replaced: that copy keeps reading it. Names are frozen once shipped; a
 * rename adds one to the front of the list.
 *
 * Not exported from the package.
 */
export function sharedGlobal<T>(names: readonly symbol[], accepts: (value: unknown) => value is T, create: () => T): T {
    let found: T | undefined;
    for (const name of names) {
        const value: unknown = Reflect.get(globalThis, name);
        if (accepts(value)) { found = value; break; }
    }
    const shared = found ?? create();
    const current = names[0];
    if (current !== undefined) {
        const value: unknown = Reflect.get(globalThis, current);
        if (value === undefined || value === null) Reflect.set(globalThis, current, shared);
    }
    return shared;
}
