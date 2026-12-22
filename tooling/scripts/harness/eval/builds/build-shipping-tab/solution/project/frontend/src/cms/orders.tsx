import { customizeTable } from "@corabase/cms";
import { ShippingTab } from "../views/ShippingTab";

export const ordersCms = customizeTable("orders", {
    entityViews: [{ key: "shipping", name: "Shipping", Builder: ShippingTab }]
});
