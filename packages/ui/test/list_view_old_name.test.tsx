/**
 * @jest-environment jsdom
 */
import React from "react";
import { renderToString } from "react-dom/server";
import { ListView } from "../src";

/** A selected row's list has no border of its own: it sits beside the record. */
const bordered = (props: { selectedRowId?: string; selectedEntityId?: string }) =>
    renderToString(<ListView<{ id: string }> data={[{ id: "1" }]} renderRow={() => <i/>} {...props}/>)
        .startsWith("<div class=\"w-full rounded-lg overflow-hidden border ");

it("ListView takes selectedEntityId for selectedRowId, and warns once", () => {
    const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    expect([bordered({}), bordered({ selectedRowId: "1" })]).toEqual([true, false]);
    expect(warn).not.toHaveBeenCalled();

    expect([bordered({ selectedEntityId: "1" }), bordered({ selectedEntityId: "2" })]).toEqual([false, false]);
    expect(warn.mock.calls).toEqual([["[Corabase] Deprecated: `selectedEntityId` of `ListView` is deprecated; use `selectedRowId` instead."]]);
    warn.mockRestore();
});
