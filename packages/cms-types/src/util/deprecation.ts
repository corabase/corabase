/**
 * Deprecated aliases on the objects the panel hands to user code.
 *
 * @module
 */
import { warnDeprecated } from "@corabase/common";

/**
 * Give `target` a deprecated property `alias` that reads `target[key]`, the
 * name that replaced it, and warns once per process (via `warnDeprecated` from `@corabase/common`,
 * under `warnKey`) the first time anyone reads it.
 *
 * For an object Corabase hands to user code — a builder's props, a callback's
 * context — after one of its keys was renamed: untyped code reading the old
 * name keeps getting the value instead of `undefined`. The alias is a
 * non-enumerable getter, so spreading the object, `Object.keys`, JSON and
 * equality checks do not see it, and nothing warns unless the old name is read.
 *
 * Returns `target`, for use inline.
 */
export function withDeprecatedAlias<T extends object>(
    target: T,
    alias: string,
    key: keyof T & string,
    warnKey: string,
    message: string
): T {
    Object.defineProperty(target, alias, {
        configurable: true,
        enumerable: false,
        get: () => {
            warnDeprecated(warnKey, message);
            return target[key];
        }
    });
    return target;
}

/** Old name → the name of `T`'s member that replaced it. */
export type RenamedMembers<T> = Readonly<Record<string, keyof T & string>>;

/**
 * The props `T`, or the same with every name in `R` still as it was. For the
 * parameter of a component whose *required* props were renamed, so that a call
 * site with the old names compiles; an optional prop needs only the old name
 * declared, deprecated, beside the new one.
 */
export type OrOldNames<T, R extends RenamedMembers<T>> =
    | T
    | (Omit<T, (keyof R & string) | R[keyof R]>
        & { [Old in keyof R]: T[R[Old]] }
        & { [New in R[keyof R]]?: undefined });

/** `T`, and each member in `R` under its old name as well. */
export type WithOldNames<T, R extends RenamedMembers<T>> = T & { [Old in keyof R]: T[R[Old]] };

/** `owner` names what has the member — a component, a hook, a slot — in the warning. */
function warnRenamed(owner: string, old: string, now: string): void {
    warnDeprecated(`${owner}.${old}`, `\`${old}\` of \`${owner}\` is deprecated; use \`${now}\` instead.`);
}

/**
 * The props a component was given, under the names they have now: a member
 * given by its old name only is moved to the new one, and warned about once.
 *
 * Where both are given the new one wins. Both with the same value is what a
 * wrapper that spreads the props it was handed passes on ({@link withOldNames}
 * put the old one there), so that says nothing.
 */
export function readRenamedProps<T extends object>(owner: string, given: object, renamed: RenamedMembers<T>): T {
    let props = given;
    for (const [old, now] of Object.entries(renamed)) {
        if (!(old in given)) continue;
        if (props === given) props = { ...given };
        const value: unknown = Reflect.get(props, old);
        Reflect.deleteProperty(props, old);
        const current: unknown = Reflect.get(props, now);
        if (value === undefined || value === current) continue;
        warnRenamed(owner, old, now);
        if (current === undefined) Reflect.set(props, now, value);
    }
    // The caller's parameter is typed `OrOldNames<T, …>`; no old name is left.
    return props as T;
}

/**
 * `target`, answering to the names some of its members had before as well.
 * For an object Corabase hands to an app's code: the props of a component of
 * the app's, the argument of a callback, what a hook returns.
 *
 * An app reads such an object in more ways than by name, and each has to go on
 * working without a word about a name the app never wrote:
 *
 * - reading or unpacking the old name answers, and warns, once per process;
 * - spreading, `Object.entries`, JSON, `React.memo`'s comparison and the React
 *   devtools go over every member. They carry the old name along, so a wrapper
 *   that hands its props on keeps what it wraps working, and do not warn.
 *
 * A getter cannot tell those apart: all of them call it. What does is that
 * whatever goes over the members asks for each one's descriptor first, so this
 * is a proxy that lets one read pass for each time a descriptor was asked for.
 *
 * React copies the props of a spread in JSX, which leaves plain values behind.
 * Hand the object over whole: `jsx(Component, withOldNames(…))`, from
 * `react/jsx-runtime`.
 *
 * `was` is what an old name holds where that is not what the new one does: a
 * handler that was called with something else.
 */
export function withOldNames<T extends object, const R extends RenamedMembers<T>>(
    owner: string,
    target: T,
    renamed: R,
    was: { readonly [Old in keyof R]?: unknown } = {}
): WithOldNames<T, R> {
    const olds = Object.entries(renamed).filter(([, now]) => now in target);
    // An optional member that is not there has no old name either: its type says it may be missing.
    if (olds.length === 0) return target as WithOldNames<T, R>;
    const members = { ...target };
    for (const [old, now] of olds) Reflect.set(members, old, was[old] ?? Reflect.get(members, now));
    const nowOf = new Map<string | symbol, string>(olds);
    const enumerated = new Set<string | symbol>();
    return new Proxy(members, {
        getOwnPropertyDescriptor(object, key) {
            if (nowOf.has(key)) enumerated.add(key);
            return Reflect.getOwnPropertyDescriptor(object, key);
        },
        // `Object.freeze`, which React calls on every element's props in
        // development, asks for the descriptor to write it back and reads nothing.
        defineProperty(object, key, descriptor) {
            enumerated.delete(key);
            return Reflect.defineProperty(object, key, descriptor);
        },
        get(object, key) {
            const now = nowOf.get(key);
            if (now !== undefined && !enumerated.delete(key)) warnRenamed(owner, String(key), now);
            return Reflect.get(object, key);
        }
    }) as WithOldNames<T, R>;
}
