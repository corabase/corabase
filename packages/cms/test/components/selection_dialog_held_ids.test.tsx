/**
 * @jest-environment jsdom
 */
import React from "react";
import type { AdminCollection, AdminRow, AdminSelectionController } from "@corabase/cms-types";
import type { FindParams } from "@corabase/types";
import { beforeAll, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react";

/**
 * A picker opened on a value leaves that value alone until a row is picked.
 *
 * The multi-select picker reports its selection on every tick, and a field
 * writes what it reports. What it opens with is not a pick: reporting it wrote
 * the field on open, without the rows that could not be read.
 */

type Tag = { name: string };
const tag = (id: string, name: string): AdminRow<Tag> => ({ id, path: "tags", values: { name } });
const rows = [tag("1", "one"), tag("2", "two")];

const find = jest.fn<(params?: FindParams) => Promise<{ data: AdminRow<Tag>[] }>>();
const findById = jest.fn<(id: string | number) => Promise<AdminRow<Tag> | undefined>>();

jest.mock("../../src/hooks/useSidePanel", () => {
    const controller = { open: () => undefined, close: () => undefined, replace: () => undefined };
    return { useSidePanel: () => controller };
});
jest.mock("../../src/hooks/navigation/contexts/UrlContext", () => {
    const controller = { resolveDatabasePathsFrom: (p: string) => p };
    return { useUrlController: () => controller };
});
jest.mock("../../src/components/SideDialogs", () => {
    const context = { close: () => undefined, setBlocked: () => undefined };
    return { useSideDialogContext: () => context };
});

// The table is not under test: per row, the click on it and the tick of its
// checkbox, as the real table and its row actions make them.
jest.mock("../../src/components/CollectionTableBinding", () => ({
    CollectionTableBinding: ({ actions, onRowClick, selectionController }: {
        actions?: React.ReactNode,
        onRowClick?: (row: Tag, id: string) => void,
        selectionController: AdminSelectionController<Tag>
    }) => <div>
        {rows.map(row => <React.Fragment key={row.id}>
            <button onClick={() => onRowClick?.(row.values, String(row.id))}>{`row ${row.values.name}`}</button>
            <input type="checkbox" aria-label={`check ${row.values.name}`}
                checked={selectionController.isEntitySelected(row)}
                onChange={event => selectionController.toggleEntitySelection(row, event.target.checked)}/>
        </React.Fragment>)}
        {actions}
    </div>,
    CollectionRowActions: () => null
}));

jest.mock("@corabase/app", () => {
    const analytics = { onAnalyticsEvent: () => undefined };
    const data = { table: () => ({ find, findById }) };
    const columnIds: string[] = [];
    const permissions = { canCreate: () => false };
    const translation = { t: (key: string) => key };
    return {
        CollectionScopeProvider: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
        ErrorView: ({ error }: { error: string }) => <div>{error}</div>,
        IconForView: () => null,
        useAuthController: () => ({}),
        useCustomizationController: () => ({}),
        useAnalyticsController: () => analytics,
        useData: () => data,
        useDataTableController: () => ({}),
        useColumnIds: () => columnIds,
        useLargeLayout: () => true,
        usePermissions: () => permissions,
        useTranslation: () => translation,
        rowOfAdminRow: (entity: AdminRow<Tag>) => entity.values,
        adminRowOfRow: (row: Record<string, unknown>, id: string | number, path: string) => ({ id, path, values: row })
    };
});

import { SelectionTableBinding, type SelectionProps } from "../../src/components/ReferenceTable/SelectionTableBinding";

beforeAll(() => {
    Object.assign(Element.prototype, { scrollIntoView: () => undefined });
});

beforeEach(() => {
    find.mockReset().mockResolvedValue({ data: [rows[0]] });
    findById.mockReset().mockResolvedValue(undefined);
});

const collection: AdminCollection<Tag> = {
    slug: "tags",
    name: "Tags",
    singularName: "Tag",
    properties: { name: { type: "string", name: "Name" } }
};

type Report = NonNullable<SelectionProps<Tag>["onMultipleRowsSelected"]>;
const HELD = ["1", "9"];

async function openOn(props: Partial<SelectionProps<Tag>>) {
    const report = jest.fn<Report>();
    await act(async () => {
        render(<SelectionTableBinding<Tag> collection={collection} path="tags" multiselect={true}
            onMultipleRowsSelected={report} {...props}/>);
    });
    return { report, reportedIds: () => report.mock.calls.map(([, ids]) => ids) };
}
const click = (name: string) => act(async () => { fireEvent.click(screen.getByText(name)); });
const tick = (name: string) => act(async () => { fireEvent.click(screen.getByLabelText(`check ${name}`)); });

describe("the multi-select picker, opened on a value", () => {

    it("reports nothing on open when a held row cannot be found", async () => {
        const { report } = await openOn({ selectedIds: HELD });
        expect(find).toHaveBeenCalledTimes(1);
        expect(report).not.toHaveBeenCalled();
    });

    it("reports nothing on open when the held rows fail to load", async () => {
        find.mockRejectedValue(new Error("503"));
        findById.mockRejectedValue(new Error("503"));
        const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
        const { report } = await openOn({ selectedIds: HELD });
        expect(report).not.toHaveBeenCalled();
        warn.mockRestore();
    });

    it("reports nothing on open when nothing is held", async () => {
        const { report } = await openOn({});
        expect(report).not.toHaveBeenCalled();
    });

    it("keeps a held row it could not find when another is picked, by click or checkbox", async () => {
        const { reportedIds } = await openOn({ selectedIds: HELD });
        await click("row two");
        expect(reportedIds()).toEqual([["1", "9", "2"]]);
        await tick("two");
        expect(reportedIds()).toEqual([["1", "9", "2"], ["1", "9"]]);
    });

    it("keeps the held rows when one is picked before they are read", async () => {
        let answer: (found: { data: AdminRow<Tag>[] }) => void = () => undefined;
        find.mockReturnValue(new Promise(resolve => { answer = resolve; }));
        const { report, reportedIds } = await openOn({ selectedIds: HELD });
        await click("row two");
        await act(async () => answer({ data: [rows[0]] }));

        const last = reportedIds().pop();
        expect(last).toEqual(["1", "9", "2"]);
        expect(report.mock.lastCall?.[0][0]).toEqual({ name: "one" });
    });

    it("drops everything held on Clear", async () => {
        const { reportedIds } = await openOn({ selectedIds: HELD });
        await click("clear");
        expect(reportedIds()).toEqual([[]]);
    });

    it("shows the held rows ticked", async () => {
        await openOn({ selectedIds: HELD });
        expect(screen.getByLabelText<HTMLInputElement>("check one").checked).toBe(true);
        expect(screen.getByLabelText<HTMLInputElement>("check two").checked).toBe(false);
    });

    it("settles when the caller hands the picks straight back as the ids", async () => {
        const report = jest.fn<Report>();
        function Controlled() {
            const [ids, setIds] = React.useState<string[]>(HELD);
            return <SelectionTableBinding<Tag> collection={collection} path="tags" multiselect={true} selectedIds={ids}
                onMultipleRowsSelected={(picked, pickedIds) => { report(picked, pickedIds); setIds(pickedIds); }}/>;
        }
        await act(async () => { render(<Controlled/>); });
        await click("row two");
        await click("row one");
        expect(report.mock.calls.map(([, ids]) => ids)).toEqual([["1", "9", "2"], ["9", "2"]]);
    });

    it("keeps a second pick made before the caller hands the first one back", async () => {
        const report = jest.fn<Report>();
        const echoes: (() => void)[] = [];
        function Late() {
            const [ids, setIds] = React.useState<string[]>([]);
            return <SelectionTableBinding<Tag> collection={collection} path="tags" multiselect={true} selectedIds={ids}
                onMultipleRowsSelected={(picked, pickedIds) => { report(picked, pickedIds); echoes.push(() => setIds(pickedIds)); }}/>;
        }
        await act(async () => { render(<Late/>); });
        await click("row one");
        await click("row two");
        await act(async () => echoes[0]());
        expect(screen.getByLabelText<HTMLInputElement>("check two").checked).toBe(true);
        await act(async () => echoes[1]());
        await click("row one");
        expect(report.mock.calls.map(([, ids]) => ids)).toEqual([["1"], ["1", "2"], ["2"]]);
    });

    it("hands an unread row over with its key columns, composite ones too", async () => {
        const { report } = await openOn({ selectedIds: ["7:::en"], collection: {
            ...collection,
            properties: {
                post: { type: "number", name: "Post", isId: true },
                locale: { type: "string", name: "Locale", isId: true },
                name: { type: "string", name: "Name" }
            }
        } });
        await click("row two");
        expect(report.mock.lastCall?.[0][0]).toEqual({ post: 7, locale: "en" });
    });

    it("holds maxSelection for the checkbox as for the row, and still unticks", async () => {
        const { reportedIds } = await openOn({ maxSelection: 1 });
        await tick("one");
        await tick("two");
        await click("row two");
        expect(reportedIds()).toEqual([["1"]]);
        await tick("one");
        await tick("two");
        expect(reportedIds()).toEqual([["1"], [], ["2"]]);
    });
});
