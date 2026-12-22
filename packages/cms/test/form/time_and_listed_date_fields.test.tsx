import React from "react";
import { expect, it, jest } from "@jest/globals";
import { render } from "@testing-library/react";
import { compileSchema } from "@corabase/common";
import { collectionAdminRowDataOptions, buildCorabaseData, type DateProperty } from "@corabase/cms-types";
import { col, defineTable, json, type DataDriver } from "@corabase/types";
import { collectionsFromTables } from "../../src/tables/project_table";
import { DateTimeFieldBinding } from "../../src/form/field_bindings/DateTimeFieldBinding";
import { fakeFormContext } from "../helpers/fakes";

/** A date field shows what the server served, from the table's own declaration to the input. */

jest.mock("@corabase/app", () => {
    const actual = jest.requireActual<Record<string, unknown>>("@corabase/app");
    return {
        ...actual,
        useCustomizationController: () => ({ plugins: [], propertyConfigs: {}, locale: undefined }),
        useAuthController: () => ({ user: { uid: "u1" } })
    };
});

const shops = defineTable("shops", {
    columns: {
        id: col.integer().primaryKey(),
        opens: col.time(),
        closures: col.jsonb(json.array(json.date())),
        visits: col.timestamp({ withTimezone: true }).array()
    },
    rls: "admin-only"
});
const [collection] = collectionsFromTables(compileSchema([shops]).map(table => table.descriptor));
const row = { id: 1, opens: "09:30:00", closures: ["2024-01-01T10:00:00.000Z"], visits: ["2024-01-01T10:00:00.000Z"] };

const shown = (property: unknown, value: unknown): string => render(<DateTimeFieldBinding {...{
    propertyKey: "due",
    property: { name: "Due", ...(property as DateProperty) },
    value: value as Date,
    setValue: () => undefined,
    setFieldValue: () => undefined,
    error: undefined,
    showError: false,
    disabled: false,
    isSubmitting: false,
    autoFocus: false,
    touched: false,
    includeDescription: false,
    partOfArray: false,
    minimalistView: false,
    hideLabel: true,
    context: fakeFormContext({})
}}/>).container.querySelector("input")?.value ?? "no input";

it("fills the fields of a time column and of dates in lists", async () => {
    const driver: DataDriver = {
        fetchCollection: async () => [row],
        fetchOne: async () => row,
        save: async () => row,
        delete: async () => undefined,
        checkUniqueField: async () => true
    };
    const { data: [entity] } = await buildCorabaseData(driver, collectionAdminRowDataOptions(() => collection)).table("shops").find();
    const { opens, closures, visits } = collection.properties as Record<string, { of?: unknown }>;
    const values = entity.values as { opens: unknown; closures: unknown[]; visits: unknown[] };
    expect(shown(opens, values.opens)).toBe("09:30");
    expect(shown(closures.of, values.closures[0])).not.toBe("");
    expect(shown(visits.of, values.visits[0])).not.toBe("");
});
