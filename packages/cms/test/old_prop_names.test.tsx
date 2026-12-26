/**
 * @jest-environment jsdom
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { renderToString } from "react-dom/server";
import { resetDeprecationWarningsForTests } from "@corabase/common";
import { useDataTableController } from "@corabase/app";
import type { AdminCollection, AdminRow, RowCustomViewParams } from "@corabase/cms-types";
import {
    AdminRowForm,
    CollectionCardViewBinding,
    CollectionRowActions,
    CollectionTableBinding,
    CollectionViewActions,
    CollectionViewBinding,
    DetailViewBinding,
    EditViewBinding,
    ExportCollectionAction,
    ImportCollectionAction,
    RowCardBinding,
    RowFormBinding,
    RowPreviewBinding,
    RowViewBinding,
    useRowTitle
} from "../src";
import { resolveNavigationFrom } from "../src/hooks/useResolvedNavigationFrom";
import { useHistory } from "../src/hooks/useHistory";
import { EditFormActions } from "../src/components/EditFormActions";
import { EntityFormActions } from "../src/form/EntityFormActions";
import { PropertyTableCell } from "../src/components/CollectionTableBinding/PropertyTableCell";
import { uniqueValueErrors } from "../src/form/validation";
import { renderBuilder } from "../src/util/render_builder";
import { fakeCollectionRegistry, fakeFormContext, fakeNavigationState } from "./helpers/fakes";

/**
 * A prop, and a member of what the panel hands an app, that was renamed goes on
 * working under the name it had, and says once what to write instead. How is
 * `cms-types/test/renamed_members.test.ts`; this is that each of them does.
 * `onEntityClick` is handed something else than `onRowClick`, and has
 * `components/row_click_is_one_shape.test.tsx`.
 */
let warned: unknown[] = [];
const warnings = () => warned.map(String).filter(message => message.startsWith("[Corabase] Deprecated"));
const says = (owner: string, old: string, now: string) =>
    `[Corabase] Deprecated: \`${old}\` of \`${owner}\` is deprecated; use \`${now}\` instead.`;

beforeEach(() => {
    resetDeprecationWarningsForTests();
    warned = [];
    jest.spyOn(console, "warn").mockImplementation(message => {
        warned.push(message);
    });
    jest.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
    jest.restoreAllMocks();
});

const collection: AdminCollection = { slug: "posts", name: "Posts", properties: { title: { type: "string", name: "Title" } } };
const row: AdminRow = { id: "1", path: "posts", values: { title: "Hello" } };

/**
 * What a component says of its props. It reads them before anything else, so
 * what it goes on to need — a router, a client — need not be there.
 */
function given(component: unknown, props: object): string[] {
    try {
        renderToString(React.createElement(component as React.FC<object>, props));
    } catch {
        // Past the reading of its props.
    }
    return warnings();
}

const PARENTS = { parentEntityIds: ["parentRowIds", ["1"]] } as const;
const ROW = { entity: ["adminRow", row] } as const;
const HIGHLIGHTED = { highlightedEntities: ["highlightedRows", [row]] } as const;
const ACTIONS = { ...PARENTS, collectionEntitiesCount: ["rowCount", 3] } as const;
const FORM = { ...PARENTS, EntityFormActionsComponent: ["RowFormActionsComponent", () => null] } as const;
/** A component that hands its props to a hook: whatever they are, as {@link given} does. */
const hook = (use: unknown) => function Hook(props: object) {
    (use as (given: object) => unknown)(props);
    return null;
};

const COMPONENTS: [string, unknown, Readonly<Record<string, readonly [string, unknown]>>][] = [
    ["AdminRowForm", AdminRowForm, FORM],
    ["CollectionCardViewBinding", CollectionCardViewBinding, HIGHLIGHTED],
    ["CollectionRowActions", CollectionRowActions, ROW],
    ["CollectionTableBinding", CollectionTableBinding, HIGHLIGHTED],
    ["CollectionViewActions", CollectionViewActions, ACTIONS],
    ["CollectionViewBinding", CollectionViewBinding, { ...PARENTS, selectedEntityId: ["selectedRowId", "1"] }],
    ["DetailViewBinding", DetailViewBinding, { ...PARENTS, entityId: ["rowId", "1"] }],
    ["EditViewBinding", EditViewBinding, { ...PARENTS, entityId: ["rowId", "1"] }],
    ["ExportCollectionAction", ExportCollectionAction, ACTIONS],
    ["ImportCollectionAction", ImportCollectionAction, ACTIONS],
    ["PropertyTableCell", PropertyTableCell, ROW],
    ["RowCardBinding", RowCardBinding, ROW],
    ["RowFormBinding", RowFormBinding, FORM],
    ["RowPreviewBinding", RowPreviewBinding, ROW],
    ["RowViewBinding", RowViewBinding, ROW],
    ["form.action-bar", EditFormActions, ROW],
    ["form.action-bar", EntityFormActions, ROW],
    ["useDataTableController", hook(useDataTableController), { entitiesDisplayedFirst: ["rowsDisplayedFirst", [row]] }],
    ["useHistory", hook(useHistory), { entityId: ["rowId", "1"] }],
    ["useRowTitle", hook(useRowTitle), ROW]
];

describe("a renamed prop", () => {
    it.each(COMPONENTS)("of %s is read by its old name, with one warning", (owner, component, renamed) => {
        const names = Object.entries(renamed);
        const old = { collection, path: "posts", ...Object.fromEntries(names.map(([name, [, value]]) => [name, value])) };
        const expected = names.map(([name, [now]]) => says(owner, name, now)).sort();
        expect([...given(component, old)].sort()).toEqual(expected);
        expect(given(component, old)).toHaveLength(expected.length);
    });

    it.each(COMPONENTS)("of %s says nothing by its new name", (_owner, component, renamed) => {
        expect(given(component, { collection, path: "posts", ...Object.fromEntries(Object.values(renamed)) })).toEqual([]);
    });
});

describe("a renamed member of what an app is handed", () => {
    it("reaches a view of the app's", () => {
        const Builder = ({ parentEntityIds }: RowCustomViewParams) => <i>{parentEntityIds?.join()}</i>;
        const params = { collection, parentRowIds: ["7"], formContext: fakeFormContext({}) };
        expect(renderToString(renderBuilder(Builder, params))).toBe("<i>7</i>");
        expect(warnings()).toEqual([says("Builder", "parentEntityIds", "parentRowIds")]);
    });

    it("reaches a unique-value validator", async () => {
        const seen: unknown[] = [];
        await uniqueValueErrors({
            properties: { title: { type: "string", validation: { unique: true } } },
            values: { title: "a" },
            entityId: "1",
            validator: async ({ entityId, rowId }) => seen.push(entityId, rowId) > 0
        });
        expect(seen).toEqual(["1", "1"]);
        expect(warnings()).toEqual([says("uniqueFieldValidator", "entityId", "rowId")]);
    });

    it("reaches a caller of resolveNavigationFrom", async () => {
        const context = {
            navigationStateController: fakeNavigationState(),
            collectionRegistryController: fakeCollectionRegistry([collection]),
            data: { table: () => ({ findById: async () => row.values }) }
        };
        const [, resolved] = await resolveNavigationFrom({ path: "posts/1", context });
        if (resolved.type !== "entity") throw new Error("not a row");
        expect([resolved.adminRow, resolved.rowId]).toEqual([row, "1"]);
        expect(warnings()).toEqual([]);
        expect([resolved.entity, resolved.entityId]).toEqual([row, "1"]);
        expect(warnings()).toEqual([says("resolveNavigationFrom", "entity", "adminRow"), says("resolveNavigationFrom", "entityId", "rowId")]);
    });
});
