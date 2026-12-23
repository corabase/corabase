import { unusedTypeExcludes } from "../src/schema/unused-types";

const type = (name: string, tables: string[] = [], schema = "public") => ({ schema, name, tables });

it("keeps Atlas off a type no declared table is of", () => {
    expect(unusedTypeExcludes([
        type("crm_unused"), type("crm.status", ["public.crm"]), type("theirs", [], "shop"),
        type("items_status", ["public.items"]), type("items_new"), type("items")
    ], ["public.items"], `CREATE TYPE "public"."items_new" AS ENUM ('a');`)).toEqual(["public.crm_unused", `public."crm.status"`]);
});
