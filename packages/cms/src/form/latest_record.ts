import type { RowStatus } from "@corabase/types";
import type { AdminRow } from "@corabase/cms-types";

/** The record a form has from its own save, and the one it had been handed by then. */
export interface SavedOver<M extends Record<string, unknown>> {
    record: AdminRow<M>;
    over: AdminRow<M> | undefined;
}

/**
 * What a form has once its save is answered with `saved`.
 *
 * `before` and `now` are the record it was handed when the save began and at
 * this moment. The listener can be faster than the answer: mostly with the
 * same version, whose values it can spell differently (a relation with its
 * target loaded), or else with a later one, which is then the one to go on from.
 */
export function savedOver<M extends Record<string, unknown>>(
    saved: AdminRow<M>,
    before: AdminRow<M> | undefined,
    now: AdminRow<M> | undefined
): SavedOver<M> {
    const later = now !== undefined && now !== before
        && now.etag !== undefined && saved.etag !== undefined && now.etag !== saved.etag;
    return { record: later ? now : saved, over: now };
}

/**
 * The record a form edits, as it was last heard of.
 *
 * The caller hands the stored record in, and hears of a save by its listener,
 * after the form did. Until it hands in another, the one the save returned is
 * the later: a second save made against the first one's version was refused as
 * a change made elsewhere, and sent again what the first had stored.
 */
export function latestRecord<M extends Record<string, unknown>>(
    handedIn: AdminRow<M> | undefined,
    saved: SavedOver<M> | undefined,
    status: RowStatus
): AdminRow<M> | undefined {
    if (saved && status === "existing" && (!handedIn || handedIn === saved.over)) return saved.record;
    return handedIn;
}
