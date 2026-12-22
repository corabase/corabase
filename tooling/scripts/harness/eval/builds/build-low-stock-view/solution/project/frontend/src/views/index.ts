import type { AppView } from "@corabase/cms-types";
import { LowStockView } from "./LowStockView";

export const views: AppView[] = [
    { slug: "low-stock", name: "Low stock", icon: "PackageOpen", roles: ["buyer", "admin"], view: LowStockView }
];
