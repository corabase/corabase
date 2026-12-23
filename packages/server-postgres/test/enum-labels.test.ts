import { describe, expect, it } from "@jest/globals";
import { addsLabel, splitOffLabels } from "../src/schema/enum-labels";

const LABEL = `ALTER TYPE "public"."order ""state""" ADD VALUE 'it''s; sent' AFTER 'new'`;

describe("splitOffLabels", () => {
    it("puts the labels a migration uses in one of their own before it", () => {
        const sql = `-- Add value to enum type: "state"\n${LABEL};\n-- Modify "orders" table\nALTER TABLE "public"."orders" ALTER COLUMN "state" SET DEFAULT 'it''s; sent';\n`;
        const split = splitOffLabels("/m/20261231235959_ship.sql", sql);
        expect(split?.labels.file).toBe("/m/20261231235959_ship_enum_labels.sql");
        expect(split?.labels.sql).toContain(`\n${LABEL};\n`);
        expect(split?.rest).toEqual({
            file: "/m/20270101000000_ship.sql",
            sql: `-- Modify "orders" table\nALTER TABLE "public"."orders" ALTER COLUMN "state" SET DEFAULT 'it''s; sent';\n`
        });
    });

    it("leaves a migration whole that adds none, or uses none of those it adds", () => {
        expect(splitOffLabels("/m/20261231235959_a.sql", "CREATE TABLE t (s text DEFAULT 'sent');\n")).toBeUndefined();
        expect(splitOffLabels("/m/20261231235959_a.sql", `${LABEL};\nALTER TABLE t ADD COLUMN s text DEFAULT 'sent';\n`)).toBeUndefined();
    });
});

it("tells a label from a word of it in another statement", () => {
    expect(addsLabel(LABEL)).toBe(true);
    expect(addsLabel("COMMENT ON TYPE t IS 'ALTER TYPE t ADD VALUE ''x'''")).toBe(false);
});
