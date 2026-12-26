import { createElement, memo } from "react";
import { jsx } from "react/jsx-runtime";
import { renderToString } from "react-dom/server";
import { resetDeprecationWarningsForTests } from "@corabase/common";
import type { EntityHistoryEntry, EntityStatus, RowHistoryEntry, RowStatus } from "@corabase/types";
import { readRenamedProps, withOldNames, type OrOldNames } from "../src/util/deprecation";

interface Handed { parentRowIds: string[]; path: string; parentEntityIds: string[] }
const RENAMED = { parentEntityIds: "parentRowIds" } as const;

const handed = (): Handed => {
    const props = { parentRowIds: ["1"], path: "a" };
    return withOldNames("collection.widgets", props, RENAMED);
};
const MESSAGE = "[Corabase] Deprecated: `parentEntityIds` of `collection.widgets` is deprecated; use `parentRowIds` instead.";

let warn: jest.SpyInstance;
beforeEach(() => {
    resetDeprecationWarningsForTests();
    warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => warn.mockRestore());

describe("an object handed to an app, one of whose members was renamed", () => {
    it("answers to the old name, and warns once", () => {
        const props = handed();
        expect(props.parentEntityIds).toEqual(["1"]);
        expect(handed().parentEntityIds).toEqual(["1"]);
        expect(warn.mock.calls).toEqual([[MESSAGE]]);
    });

    it("warns when the old name is unpacked, and not when only the new one is", () => {
        const { parentRowIds, ...rest } = handed();
        expect(parentRowIds).toEqual(["1"]);
        expect(rest).toEqual({ path: "a", parentEntityIds: ["1"] });
        expect(warn).not.toHaveBeenCalled();
        const { parentEntityIds } = handed();
        expect(parentEntityIds).toEqual(["1"]);
        expect(warn).toHaveBeenCalledTimes(1);
    });

    it.each<[string, (props: Handed) => unknown]>([
        ["a spread", props => ({ ...props })],
        ["Object.assign", props => Object.assign({}, props)],
        ["Object.entries", props => Object.fromEntries(Object.entries(props))],
        ["JSON", props => JSON.parse(JSON.stringify(props))],
        ["for…in", props => {
            const copy: Record<string, unknown> = {};
            for (const key in props) copy[key] = props[key as keyof Handed];
            return copy;
        }]
    ])("%s carries the old name along without a warning", (_, over) => {
        expect(over(handed())).toEqual({ parentRowIds: ["1"], path: "a", parentEntityIds: ["1"] });
        expect(warn).not.toHaveBeenCalled();
    });

    it("still warns once it is frozen, as React freezes props in development", () => {
        const props = Object.freeze(handed());
        expect(props.parentEntityIds).toEqual(["1"]);
        expect(warn).toHaveBeenCalledTimes(1);
    });

    it("reaches a component, and one behind a wrapper that spreads its props", () => {
        const Old = (props: Handed) => createElement("i", null, props.parentEntityIds.join());
        const Wrapper = (props: Handed) => createElement(Old, { ...props });
        expect(renderToString(jsx(Old, handed()))).toBe("<i>1</i>");
        expect(warn.mock.calls).toEqual([[MESSAGE]]);
        expect(renderToString(jsx(Wrapper, handed()))).toBe("<i>1</i>");
        const New = (props: Handed) => createElement("i", null, props.parentRowIds.join());
        const Memo = memo(New);
        expect(renderToString(jsx(Memo, handed()))).toBe("<i>1</i>");
        expect(warn).toHaveBeenCalledTimes(1);
    });

    it("gives the old name what it held, where the new one holds something else", () => {
        const now = (row: object, id: string) => [row, id];
        const before = (record: { id: string }) => record.id;
        const props = withOldNames("collection.table", { onRow: now }, { onRecord: "onRow" }, { onRecord: before });
        expect(props.onRow).toBe(now);
        expect(warn).not.toHaveBeenCalled();
        expect(Object.entries(props)).toEqual([["onRow", now], ["onRecord", before]]);
        expect(props.onRecord).toBe(before);
        expect(warn).toHaveBeenCalledTimes(1);
    });

    it("has no old name where it has no new one", () => {
        const props: { path: string; parentRowIds?: string[] } = { path: "a" };
        expect(withOldNames("x", props, RENAMED)).toBe(props);
    });
});

describe("the props of a component, one of which was renamed", () => {
    interface Props { rowId: string; path?: string; entityId?: string }
    const read = (given: OrOldNames<Props, { entityId: "rowId" }>) =>
        readRenamedProps<Props>("DetailViewBinding", given, { entityId: "rowId" });

    it("are the same object when nothing old is given", () => {
        const given = { rowId: "1" };
        expect(read(given)).toBe(given);
    });

    it("take the old name for the new one, and warn once", () => {
        expect(read({ entityId: "1", path: "a" })).toEqual({ rowId: "1", path: "a" });
        expect(read({ entityId: "2" })).toEqual({ rowId: "2" });
        expect(warn.mock.calls).toEqual([["[Corabase] Deprecated: `entityId` of `DetailViewBinding` is deprecated; use `rowId` instead."]]);
    });

    it("take the new name where both are given, and warn that the other is ignored", () => {
        expect(read({ rowId: "1", entityId: "2" })).toEqual({ rowId: "1" });
        expect(warn).toHaveBeenCalledTimes(1);
    });

    it("say nothing about an old name that a wrapper passed on with the new one", () => {
        expect(read({ rowId: "1", entityId: "1" })).toEqual({ rowId: "1" });
        expect(warn).not.toHaveBeenCalled();
    });

    it("type-check with either name, and not with neither", () => {
        // @ts-expect-error a row is needed
        expect(read({ path: "a" })).toEqual({ path: "a" });
    });
});

describe("the types of @corabase/types that were renamed", () => {
    it("are the same type under either name", () => {
        const status: RowStatus = "existing";
        const old: EntityStatus = status;
        const entry = { id: "1", entity_id: "7" };
        const revision: Pick<RowHistoryEntry, "id" | "entity_id"> = entry;
        const oldRevision: Pick<EntityHistoryEntry, "id" | "entity_id"> = revision;
        expect([old, oldRevision]).toEqual(["existing", entry]);
    });
});
