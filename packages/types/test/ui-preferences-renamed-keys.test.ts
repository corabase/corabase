import {
    readUiTablePreferences,
    UI_PREFERENCE_FIELD_KEYS,
    UI_PREFERENCE_RENAMED_KEYS,
    UI_PREFERENCE_TABLE_KEYS,
    uiTablePreferencesProblems,
    upgradeUiTablePreferences
} from "../src/types/ui_preferences";

// The preference keys renamed for 1.0 (`openEntityMode` → `openRowMode` and
// friends) are stored data: `cora.ui_preferences`, the UI config files and
// the browser's local storage hold them as an older panel wrote them. Every
// reader maps them; nothing writes them.
describe("preferences stored before the Row rename", () => {
    it("reads every old table key under its new name", () => {
        expect(readUiTablePreferences({
            openEntityMode: "dialog",
            defaultEntityAction: "view",
            entityActions: ["archive"],
            entityViews: ["preview"],
            hideFromEntityViews: true,
            name: "Orders"
        })).toEqual({
            openRowMode: "dialog",
            defaultRowAction: "view",
            rowActions: ["archive"],
            rowViews: ["preview"],
            hideFromRowViews: true,
            name: "Orders"
        });
    });

    it("reads the old field key, in nested fields and in an array's `of` too", () => {
        expect(readUiTablePreferences({
            fields: {
                author: { includeEntityLink: true },
                tags: { of: { includeEntityLink: false }, fields: { inner: { includeEntityLink: true } } }
            }
        })).toEqual({
            fields: {
                author: { includeRowLink: true },
                tags: { of: { includeRowLink: false }, fields: { inner: { includeRowLink: true } } }
            }
        });
    });

    it("keeps the new key when a value carries both", () => {
        expect(upgradeUiTablePreferences({ openEntityMode: "dialog", openRowMode: "split" })).toEqual({ openRowMode: "split" });
    });

    it("still refuses what is not a preference, and an old key with a wrong value", () => {
        expect(readUiTablePreferences({ properties: {} })).toBeUndefined();
        expect(readUiTablePreferences({ openEntityMode: "sideways" })).toBeUndefined();
        expect(readUiTablePreferences("nope")).toBeUndefined();
    });

    it("validates only the new keys: an old one is not a preference until it is upgraded", () => {
        expect(uiTablePreferencesProblems({ openEntityMode: "dialog" })).toHaveLength(1);
        for (const current of Object.values(UI_PREFERENCE_RENAMED_KEYS.table)) {
            expect(UI_PREFERENCE_TABLE_KEYS).toContain(current);
        }
        for (const current of Object.values(UI_PREFERENCE_RENAMED_KEYS.field)) {
            expect(UI_PREFERENCE_FIELD_KEYS).toContain(current);
        }
        for (const old of [...Object.keys(UI_PREFERENCE_RENAMED_KEYS.table), ...Object.keys(UI_PREFERENCE_RENAMED_KEYS.field)]) {
            expect([...UI_PREFERENCE_TABLE_KEYS, ...UI_PREFERENCE_FIELD_KEYS]).not.toContain(old);
        }
    });
});
