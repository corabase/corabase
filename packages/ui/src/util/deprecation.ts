const warned = new Set<string>();

/**
 * Say once, per process, that a component was given a prop by the name it had
 * before. The kit depends on no other package, so this is its own copy of what
 * `warnDeprecated` in `@corabase/common` does for the rest.
 */
export function warnRenamedProp(component: string, old: string, now: string): void {
    const key = `${component}.${old}`;
    if (warned.has(key)) return;
    warned.add(key);
    console.warn(`[Corabase] Deprecated: \`${old}\` of \`${component}\` is deprecated; use \`${now}\` instead.`);
}
