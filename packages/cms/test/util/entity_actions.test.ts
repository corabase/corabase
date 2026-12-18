/**
 * @jest-environment jsdom
 */
import { mergeRowActions } from "../../src/util/entity_actions";
import type { RowAction } from "@corabase/cms-types";

describe("mergeRowActions", () => {

    const editAction: RowAction = {
        key: "edit",
        name: "Edit",
        onClick: jest.fn()
    };

    const deleteAction: RowAction = {
        key: "delete",
        name: "Delete",
        onClick: jest.fn()
    };

    const copyAction: RowAction = {
        key: "copy",
        name: "Copy",
        onClick: jest.fn()
    };

    const customAction: RowAction = {
        key: "export",
        name: "Export Data",
        onClick: jest.fn()
    };

    const anotherCustom: RowAction = {
        key: "archive",
        name: "Archive",
        onClick: jest.fn()
    };

    it("returns the original actions when new list is empty", () => {
        const result = mergeRowActions([editAction, deleteAction], []);
        expect(result).toEqual([editAction, deleteAction]);
    });

    it("returns the new actions when current list is empty", () => {
        const result = mergeRowActions([], [customAction, anotherCustom]);
        expect(result).toEqual([customAction, anotherCustom]);
    });

    it("replaces existing actions with the same key", () => {
        const updatedEdit: RowAction = {
            key: "edit",
            name: "Edit V2",
            onClick: jest.fn()
        };

        const result = mergeRowActions([editAction, deleteAction], [updatedEdit]);
        expect(result).toHaveLength(2);
        expect(result[0].name).toBe("Edit V2");
        expect(result[1].key).toBe("delete");
    });

    it("appends new non-reserved actions", () => {
        const result = mergeRowActions([editAction], [customAction]);
        expect(result).toHaveLength(2);
        expect(result[0].key).toBe("edit");
        expect(result[1].key).toBe("export");
    });

    it("does NOT append new actions with reserved keys (edit, copy, delete) unless they replace existing ones", () => {
        // If "delete" is not in the current list, it shouldn't be added since it's reserved
        const result = mergeRowActions([editAction], [deleteAction]);
        // delete is reserved and not in current actions => not appended
        expect(result).toHaveLength(1);
        expect(result[0].key).toBe("edit");
    });

    it("does append a custom action that replaces an existing reserved key", () => {
        const customDeleteOverride: RowAction = {
            key: "delete",
            name: "Custom Delete",
            onClick: jest.fn()
        };

        // "delete" is in current actions, so it gets replaced
        const result = mergeRowActions([editAction, deleteAction], [customDeleteOverride]);
        expect(result).toHaveLength(2);
        const mergedDelete = result.find(a => a.key === "delete");
        expect(mergedDelete?.name).toBe("Custom Delete");
    });

    it("handles actions with undefined keys", () => {
        const noKeyAction: RowAction = {
            name: "No Key Action",
            onClick: jest.fn()
        };

        const result = mergeRowActions([editAction], [noKeyAction]);
        // key is undefined, which is not in reservedKeys, so it should be appended
        expect(result).toHaveLength(2);
        expect(result[1].name).toBe("No Key Action");
    });

    it("merges properties from both current and new action on key match", () => {
        const baseAction: RowAction = {
            key: "export",
            name: "Export",
            icon: "download",
            onClick: async () => undefined
        };

        const overrideAction: RowAction = {
            key: "export",
            name: "Export CSV",
            onClick: async () => undefined
        };

        const result = mergeRowActions([baseAction], [overrideAction]);
        expect(result).toHaveLength(1);
        expect(result[0].name).toBe("Export CSV");
        // icon from base should still be preserved via spread
        expect(result[0].icon).toBe("download");
    });

    it("handles both lists empty", () => {
        const result = mergeRowActions([], []);
        expect(result).toEqual([]);
    });
});
