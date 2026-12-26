/**
 * `cora upgrade`'s rewrite of the names 1.0 renamed from Entity and Record to
 * Row, on a fixture project: what a project written for 0.42 imports, passes
 * to `customizeTable` and `<CorabaseCMS>`, and stores in `ui-config.json`
 * comes out spelled the 1.0 way, and nothing else moves.
 */
import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as tsm from "ts-morph";
import { rewriteRowNames } from "../upgrade";
import { ROW_RENAMED_EXPORTS, ROW_RENAMED_OPTION_KEYS, rewriteRowNamesInProse, rewriteRowNamesInSource } from "./row-names";

let root: string;
const write = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
};
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");
/** No git: the walk reads the directory. */
const noGit = () => { throw new Error("no git"); };

beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "corabase-row-names-"));
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

const rewrite = (text: string, file = "x.tsx") => rewriteRowNamesInSource(text, file, tsm);

describe("the map", () => {
    it("has the renamed exports and the 6 renamed options, and only the deprecated spellings of RowForm share its names", () => {
        expect(Object.keys(ROW_RENAMED_OPTION_KEYS)).toHaveLength(6);
        const { EntityFormPanel, EntityFormPanelProps, EntityFormPanelSavedParams, ...rest } = ROW_RENAMED_EXPORTS;
        const targets = [...Object.values(rest), ...Object.values(ROW_RENAMED_OPTION_KEYS)];
        expect(new Set(targets).size).toBe(targets.length);
        expect([EntityFormPanel, EntityFormPanelProps, EntityFormPanelSavedParams]).toEqual(["RowForm", "RowFormProps", "OnSavedParams"]);
        expect(ROW_RENAMED_EXPORTS.RecordForm).toBe("RowForm");
        expect(ROW_RENAMED_EXPORTS.Entity).toBe("AdminRow");
        expect(ROW_RENAMED_EXPORTS.EntityForm).toBe("AdminRowForm");
        expect(ROW_RENAMED_EXPORTS.InferEntityType).toBe("InferPropertiesRow");
    });
});

describe("a project's source", () => {
    it("renames an imported name and every use of it, and a customizeTable's options", () => {
        const before = [
            "import { customizeTable, updateRecord } from \"@corabase/cms\";",
            "import type { EntityCustomViewParams, TableEntityAction } from \"@corabase/cms-types\";",
            "import type { orders } from \"../../../backend/schema/orders\";",
            "",
            "const ship: TableEntityAction = { key: \"ship\", name: \"Ship\", onClick: ({ context, id }) => updateRecord(context, \"orders\", id, { status: \"shipped\" }) };",
            "export function Preview({ row }: EntityCustomViewParams) { return null; }",
            "",
            "export const ordersCms = customizeTable<typeof orders>(\"orders\", {",
            "    openEntityMode: \"dialog\",",
            "    defaultEntityAction: \"view\",",
            "    hideFromEntityViews: true,",
            "    entityActions: [ship],",
            "    entityViews: [{ key: \"preview\", name: \"Preview\", Builder: Preview }],",
            "    fields: { customer: { includeEntityLink: true } }",
            "});",
            ""
        ].join("\n");
        expect(rewrite(before)).toBe([
            "import { customizeTable, updateRow } from \"@corabase/cms\";",
            "import type { RowCustomViewParams, TableRowAction } from \"@corabase/cms-types\";",
            "import type { orders } from \"../../../backend/schema/orders\";",
            "",
            "const ship: TableRowAction = { key: \"ship\", name: \"Ship\", onClick: ({ context, id }) => updateRow(context, \"orders\", id, { status: \"shipped\" }) };",
            "export function Preview({ row }: RowCustomViewParams) { return null; }",
            "",
            "export const ordersCms = customizeTable<typeof orders>(\"orders\", {",
            "    openRowMode: \"dialog\",",
            "    defaultRowAction: \"view\",",
            "    hideFromRowViews: true,",
            "    rowActions: [ship],",
            "    rowViews: [{ key: \"preview\", name: \"Preview\", Builder: Preview }],",
            "    fields: { customer: { includeRowLink: true } }",
            "});",
            ""
        ].join("\n"));
    });

    it("renames JSX tags, JSX props and CollectionPanel's render prop, keeping the project's own variable names", () => {
        const before = [
            "import { CorabaseCMS, CollectionPanel as Panel, RecordForm, RecordDetail as Detail } from \"@corabase/cms\";",
            "export function Page({ entityViews, entityActions }: Props) {",
            "    const views = { entityViews };",
            "    return <CorabaseCMS entityViews={entityViews} entityActions={entityActions}>",
            "        <Panel collection=\"orders\" rowActions={(row, id) => <b>{id}</b>}/>",
            "        <RecordForm collection=\"orders\" id=\"1\"></RecordForm>",
            "        <Detail collection=\"orders\" id=\"1\"/>",
            "    </CorabaseCMS>;",
            "}"
        ].join("\n");
        expect(rewrite(before)).toBe([
            "import { CorabaseCMS, CollectionPanel as Panel, RowForm, RowDetail as Detail } from \"@corabase/cms\";",
            "export function Page({ rowViews: entityViews, rowActions: entityActions }: Props) {",
            "    const views = { rowViews: entityViews };",
            "    return <CorabaseCMS rowViews={entityViews} rowActions={entityActions}>",
            "        <Panel collection=\"orders\" renderRowActions={(row, id) => <b>{id}</b>}/>",
            "        <RowForm collection=\"orders\" id=\"1\"></RowForm>",
            "        <Detail collection=\"orders\" id=\"1\"/>",
            "    </CorabaseCMS>;",
            "}"
        ].join("\n"));
    });

    it("renames through a namespace import, a re-export (keeping the project's export name), and the slot names", () => {
        const before = [
            "import * as cms from \"@corabase/cms\";",
            "import { useSlot } from \"@corabase/cms\";",
            "export { RecordForm, EntityForm as Form } from \"@corabase/cms\";",
            "const A = cms.RecordForm;",
            "type R = cms.EntityFormProps;",
            "const slots = [{ slot: \"entity.row.actions\" }, { slot: 'entity.field.before' }, { slot: `entity.field.after` }];"
        ].join("\n");
        expect(rewrite(before, "x.ts")).toBe([
            "import * as cms from \"@corabase/cms\";",
            "import { useSlot } from \"@corabase/cms\";",
            "export { RowForm as RecordForm, AdminRowForm as Form } from \"@corabase/cms\";",
            "const A = cms.RowForm;",
            "type R = cms.AdminRowFormProps;",
            "const slots = [{ slot: \"row.actions\" }, { slot: 'field.before' }, { slot: `field.after` }];"
        ].join("\n"));
    });

    it("leaves a file that imports nothing from Corabase, a name the project declares itself, and a property of something else", () => {
        const own = "type Entity = { id: string };\nconst openEntityMode = 1;\nexport const x: Entity = { id: String(openEntityMode) };\n";
        expect(rewrite(own, "x.ts")).toBe(own);
        const mixed = [
            "import { customizeTable } from \"@corabase/cms\";",
            "interface Entity { id: string }",
            "const e: Entity = { id: \"1\" };",
            "const RecordForm = other.RecordForm;"
        ].join("\n");
        expect(rewrite(mixed, "x.ts")).toBe(mixed);
    });

    it("renames the names in prose, never the bare word Entity", () => {
        expect(rewriteRowNamesInProse("Use `RecordForm`, `entityViews` and `EntityCustomViewParams`; an Entity is a row. See ./RecordForm.tsx."))
            .toBe("Use `RowForm`, `rowViews` and `RowCustomViewParams`; an Entity is a row. See ./RecordForm.tsx.");
    });
});

describe("rewriteRowNames on a fixture project", () => {
    it("rewrites the source, the agent instructions and ui-config.json, lists them, and a dry run writes nothing", async () => {
        write("corabase.json", "{}");
        write("frontend/src/cms/users.tsx", "import { customizeTable } from \"@corabase/cms\";\nexport const usersCms = customizeTable(\"users\", {\n    openEntityMode: \"dialog\"\n});\n");
        write("frontend/src/BlogEntryPreview.tsx", "import type { EntityCustomViewParams } from \"@corabase/cms-types\";\nexport function BlogEntryPreview({ modifiedValues }: EntityCustomViewParams) { return null; }\n");
        write("frontend/src/plain.ts", "export const entityViews = [];\n");
        write("frontend/src/cms/ui-config.json", "{\n    \"tables\": {\n        \"posts\": {\n            \"entityViews\": [\"preview\"],\n            \"fields\": { \"author\": { \"includeEntityLink\": true } }\n        }\n    }\n}\n");
        write("AGENTS.md", "Add a tab with `entityViews` in `customizeTable`.\n");
        write("node_modules/@corabase/cms/index.ts", "import { RecordForm } from \"@corabase/cms\";\n");

        const expected = ["AGENTS.md", "frontend/src/BlogEntryPreview.tsx", "frontend/src/cms/ui-config.json", "frontend/src/cms/users.tsx"];
        expect(await rewriteRowNames(root, true, noGit)).toEqual(expected);
        expect(read("frontend/src/cms/users.tsx")).toContain("openEntityMode");

        expect(await rewriteRowNames(root, false, noGit)).toEqual(expected);
        expect(read("frontend/src/cms/users.tsx")).toBe("import { customizeTable } from \"@corabase/cms\";\nexport const usersCms = customizeTable(\"users\", {\n    openRowMode: \"dialog\"\n});\n");
        expect(read("frontend/src/BlogEntryPreview.tsx")).toBe("import type { RowCustomViewParams } from \"@corabase/cms-types\";\nexport function BlogEntryPreview({ modifiedValues }: RowCustomViewParams) { return null; }\n");
        expect(read("frontend/src/plain.ts")).toBe("export const entityViews = [];\n");
        expect(JSON.parse(read("frontend/src/cms/ui-config.json"))).toEqual({ tables: { posts: { rowViews: ["preview"], fields: { author: { includeRowLink: true } } } } });
        expect(read("frontend/src/cms/ui-config.json")).toMatch(/^\{\n {4}"tables"/);
        expect(read("AGENTS.md")).toBe("Add a tab with `rowViews` in `customizeTable`.\n");
        expect(read("node_modules/@corabase/cms/index.ts")).toContain("RecordForm");

        // Idempotent: a second run changes nothing.
        expect(await rewriteRowNames(root, false, noGit)).toEqual([]);
    });
});
