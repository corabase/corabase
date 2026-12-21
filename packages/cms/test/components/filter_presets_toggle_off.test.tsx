/**
 * @jest-environment jsdom
 */
import React, { useState } from "react";
import { afterAll, beforeAll, describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react";
import type { EntityTableController, FilterPreset } from "@corabase/cms-types";
import type * as App from "@corabase/app";

/**
 * Switching a filter preset off takes back what it set, and nothing else: not
 * the filters of another preset that is on, nor an order it never set.
 */

jest.mock("@corabase/app", () => ({
    ...jest.requireActual<typeof App>("@corabase/app"),
    useTranslation: () => ({ t: (key: string) => key })
}));

import { FilterPresetsButton } from "../../src/components/CollectionViewBinding/FilterPresetsButton";

// jsdom measures nothing, and the chips fold into one with no room.
let measured: jest.SpiedFunction<typeof HTMLElement.prototype.getBoundingClientRect>;
beforeAll(() => {
    measured = jest.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
        const width = this.className.includes("relative flex") ? 2000 : 50;
        const box = { x: 0, y: 0, top: 0, left: 0, right: width, bottom: 10, width, height: 10 };
        return { ...box, toJSON: () => box };
    });
});
afterAll(() => measured.mockRestore());

type Row = Record<string, unknown>;
type Controller = EntityTableController<Row>;
type State = { filters: Controller["filterValues"], sort: Controller["sortBy"] };

let state: State;
function Toolbar({ presets, sort }: { presets: FilterPreset[], sort?: State["sort"] }) {
    const [filterValues, setFilterValues] = useState<State["filters"]>(undefined);
    const [sortBy, setSortBy] = useState<State["sort"]>(sort);
    state = { filters: filterValues, sort: sortBy };
    const controller: Controller = {
        data: [],
        dataLoading: false,
        noMoreToLoad: true,
        filterValues,
        setFilterValues,
        clearFilter: () => setFilterValues(undefined),
        sortBy,
        setSortBy
    };
    return <FilterPresetsButton<Row> filterPresets={presets} tableController={controller}/>;
}
const click = (label: string) => fireEvent.click(screen.getAllByText(label)[0]);

const active: FilterPreset = { label: "Active", filterValues: { status: ["==", "active"] } };
const vip: FilterPreset = { label: "Active VIP", filterValues: { status: ["==", "active"], tier: ["==", "vip"] } };

describe("switching a filter preset off", () => {

    it("leaves on the other preset that shares a filter with it", () => {
        render(<Toolbar presets={[active, vip]}/>);
        click("Active VIP");
        expect(state.filters).toEqual(vip.filterValues);
        click("Active VIP");
        expect(state.filters).toEqual(active.filterValues);
    });

    it("switches off, also when another preset that is on includes it", () => {
        render(<Toolbar presets={[active, vip]}/>);
        click("Active VIP");
        click("Active");
        expect(state.filters).toEqual({ tier: ["==", "vip"] });
    });

    it("leaves the order alone when the preset states none", () => {
        render(<Toolbar presets={[active]} sort={[["created_at", "desc"]]}/>);
        click("Active");
        click("Active");
        expect(state).toEqual({ filters: undefined, sort: [["created_at", "desc"]] });
    });

    it("takes back the order it set, but not one set since", () => {
        render(<Toolbar presets={[{ ...active, sort: ["name", "asc"] }, { label: "By date", filterValues: { tier: ["==", "vip"] }, sort: ["created_at", "desc"] }]}/>);
        click("Active");
        expect(state.sort).toEqual([["name", "asc"]]);
        click("Active");
        expect(state.sort).toBeUndefined();

        click("Active");
        click("By date");
        click("Active");
        expect(state.sort).toEqual([["created_at", "desc"]]);
    });
});
