/**
 * @jest-environment jsdom
 */
import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { db, InCorabase } from "../recipes/recipe_harness";
import { views } from "../../../../project/frontend/src/views";

const view = views.find(v => v.slug === "low-stock")!;
const renderView = () => {
    const View = view.view as React.ComponentType;
    return render(<InCorabase>{React.isValidElement(view.view) ? view.view : <View/>}</InCorabase>);
};
const listed = () => screen.queryAllByTestId("low-stock-row").map(r => ["Lamp", "Chair", "Desk", "Sofa"].find(n => r.textContent?.includes(n)));

describe("low stock view", () => {
    beforeEach(() => {
        db.failSaveOf = undefined;
        db.rows = {
            products: [
                { id: "p1", name: "Lamp", stock: 4, reorderLevel: 5 },
                { id: "p2", name: "Chair", stock: 0, reorderLevel: 10 },
                { id: "p3", name: "Desk", stock: 5, reorderLevel: 5 },
                { id: "p4", name: "Sofa", stock: 0, reorderLevel: 50, discontinued: true }
            ]
        };
    });

    it("is a screen for buyers and admins", () => {
        expect(view.name).toBe("Low stock");
        expect([...(view.roles ?? [])].sort()).toEqual(["admin", "buyer"]);
    });
    it("lists what is under its reorder level, the shortest first", async () => {
        renderView();
        await waitFor(() => expect(listed()).toEqual(["Chair", "Lamp"]));
        expect(screen.getByText("10 short")).toBeTruthy();
        expect(screen.getByText("1 short")).toBeTruthy();
    });
    it("restocks a product to twice its level, and it leaves the list", async () => {
        renderView();
        fireEvent.click(await screen.findByRole("button", { name: "Restock Chair" }));
        await waitFor(() => expect(listed()).toEqual(["Lamp"]));
        expect(db.rows.products.find(r => r.id === "p2")).toMatchObject({ name: "Chair", stock: 20, reorderLevel: 10 });
    });
    it("says so when a restock is refused, and keeps the product listed", async () => {
        db.failSaveOf = "p1";
        renderView();
        fireEvent.click(await screen.findByRole("button", { name: "Restock Lamp" }));
        expect(await screen.findByText(/Saving p1 was refused/)).toBeTruthy();
        expect(listed()).toEqual(["Chair", "Lamp"]);
    });
    it("says when nothing is low", async () => {
        db.rows = { products: [{ id: "p3", name: "Desk", stock: 5, reorderLevel: 5 }] };
        renderView();
        expect(await screen.findByText("Everything is in stock")).toBeTruthy();
    });
});
