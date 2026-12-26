import { getRowFromMemoryCache, removeRowFromMemoryCache, saveRowToMemoryCache } from "@corabase/app";
import { getChangedProperties } from "./form_utils";

/** The record a form has just created, while its own page is on its way. */
interface CreatedRecord {
    /** The key its form had, as one of a new record. */
    newKey: string;
    /** Where the form of that page looks for an edit handed to it. */
    key: string;
    /** As it was stored. */
    stored: Record<string, unknown>;
}

/** How long an edit waits for that page, which can have code to load. */
const WAIT = 10_000;

// One user, one form being typed in.
let created: CreatedRecord | undefined;

/**
 * The record at `key` was stored by the form of a new one. What is typed in
 * that form from here is an edit of the record, and goes along to its page,
 * which has a form of its own.
 */
export function beginEditOverCreate(newKey: string, key: string, stored: Record<string, unknown>, values: Record<string, unknown>): void {
    const record = { newKey, key, stored };
    created = record;
    handOverEdit(key, values);
    // An app can go elsewhere on a save. Left here, the edit would open the
    // record as changed whenever it is next opened.
    setTimeout(() => {
        if (created !== record) return;
        created = undefined;
        removeRowFromMemoryCache(key);
    }, WAIT);
}

/**
 * The form of the record at `key`, by its new or its old key, holds `values`.
 * For a record that is not on its way it does nothing.
 */
export function handOverEdit(key: string, values: Record<string, unknown>): void {
    if (!created || (created.key !== key && created.newKey !== key)) return;
    const edit = getChangedProperties(values, created.stored);
    if (Object.keys(edit).length > 0) saveRowToMemoryCache(created.key, edit);
    else removeRowFromMemoryCache(created.key);
}

/** The form of the record at `key` is on screen: what was handed over last, if anything. */
export function takeEditOverCreate(key: string): Record<string, unknown> | undefined {
    if (created?.key !== key) return undefined;
    created = undefined;
    return getRowFromMemoryCache(key) as Record<string, unknown> | undefined;
}
