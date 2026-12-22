/**
 * @jest-environment jsdom
 */
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { AdminCollection } from "@corabase/cms-types";
import { fakeFormContext } from "../helpers/fakes";
import { InCorabase } from "../recipes/recipe_harness";
import { ordersCms } from "../../../../project/frontend/src/cms/orders";

const collection: AdminCollection = { slug: "orders", name: "Orders", singularName: "Order", table: "orders", properties: {} };
const exported: unknown = ordersCms;
const custom = exported as { table: string; entityViews: { key: string; name: string; Builder: React.ComponentType<any> }[] };
const tab = custom.entityViews.find(v => v.key === "shipping")!;

function open(row: Record<string, unknown> | undefined, edited?: Record<string, unknown>, form: Record<string, unknown> = {}) {
    cleanup();
    const setFieldValue = jest.fn();
    render(<InCorabase><tab.Builder collection={collection} row={row} id={row ? "42" : undefined} modifiedValues={edited ?? row}
        formContext={fakeFormContext(edited ?? row ?? {}, { setFieldValue, collection, ...form } as never)}/></InCorabase>);
    return setFieldValue;
}
const buttons = () => screen.queryAllByRole("button").map(b => b.textContent);

describe("shipping tab", () => {
    it("is the Shipping tab of the orders table", () => {
        expect(custom.table).toBe("orders");
        expect(tab.name).toBe("Shipping");
    });
    it("asks for a new order to be saved first", () => {
        open(undefined);
        expect(screen.getByText("Save this order first")).toBeTruthy();
        expect(buttons()).toEqual([]);
    });
    it("moves an order to its next step through the form", () => {
        const set = open({ id: 42, status: "packed" });
        expect(screen.getByText("Order 42")).toBeTruthy();
        expect(screen.getByText("Status: packed")).toBeTruthy();
        fireEvent.click(screen.getByRole("button", { name: "Mark as shipped" }));
        expect(set.mock.calls[0].slice(0, 2)).toEqual(["status", "shipped"]);
    });
    it("follows an edit that is not saved yet", () => {
        open({ id: 42, status: "packed" }, { id: 42, status: "shipped" });
        expect(screen.getByText("Status: shipped")).toBeTruthy();
        expect(buttons()).toEqual(["Mark as delivered"]);
    });
    it("offers no step after delivery, and none on a read-only record", () => {
        open({ id: 42, status: "delivered" });
        expect(buttons()).toEqual([]);
        open({ id: 42, status: "packed" }, undefined, { readOnly: true });
        expect(buttons()).toEqual([]);
    });
});
