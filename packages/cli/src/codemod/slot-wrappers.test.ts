/**
 * A wrapper that typed the built-in part by hand compiles as a slot
 * contribution once `cora upgrade` has written its props as the slot's.
 */
import { describe, expect, it } from "vitest";
import * as tsm from "ts-morph";
import { rewriteSlotWrappers } from "./slot-wrappers";

const rewrite = (files: Record<string, string>) => {
    const { texts, leftovers } = rewriteSlotWrappers(new Map(Object.entries(files)), tsm);
    return { files: { ...files, ...Object.fromEntries(texts) }, left: [...leftovers].flatMap(([file, found]) => found.map(({ line, message }) => `${file}:${line} ${message}`)) };
};
const CMS = "import { customizeTable } from \"@corabase/cms\";\nimport { Empty } from \"../Panels\";\nexport const t = customizeTable(\"x\", { slots: [{ slot: \"collection.empty-state\", Component: Empty }] });\n";
const EMPTY = "import React from \"react\";\n\nexport function Empty({ OriginalComponent, ...props }: { OriginalComponent?: React.ComponentType<Record<string, unknown>> }) {\n    return OriginalComponent ? <OriginalComponent {...props}/> : null;\n}\n";

describe("a wrapper in a slot", () => {
    it("takes the slot's own props, wherever it is written", () => {
        const { files, left } = rewrite({ "src/cms/x.tsx": CMS, "src/Panels.tsx": EMPTY });
        expect(left).toEqual([]);
        expect(files["src/Panels.tsx"]).toBe(EMPTY
            .replace("\"react\";", "\"react\";\nimport type { SlotComponentProps } from \"@corabase/cms\";")
            .replace("{ OriginalComponent?: React.ComponentType<Record<string, unknown>> }", "SlotComponentProps<\"collection.empty-state\">"));
        expect(rewrite(files).files).toEqual(files);
    });

    it("keeps the other props it declares, and an import of the types it has", () => {
        const { files } = rewrite({
            "a.tsx": "import type { AnySlotContribution } from \"@corabase/cms-types\";\nconst Bar: React.FC<{ OriginalComponent: React.ComponentType; title?: string }> = ({ OriginalComponent }) => <OriginalComponent/>;\nexport const slots: AnySlotContribution[] = [{ slot: \"shell.app-bar\", Component: Bar }];\n"
        });
        expect(files["a.tsx"]).toContain("import type { AnySlotContribution, SlotComponentProps } from \"@corabase/cms-types\";\nconst Bar: React.FC<SlotComponentProps<\"shell.app-bar\"> & { title?: string }> = ");
    });

    it("is left alone where its type takes any component, or it is in no part slot", () => {
        const any = { "src/cms/x.tsx": CMS, "src/Panels.tsx": EMPTY.replace("Record<string, unknown>", "any") };
        const elsewhere = { "src/cms/x.tsx": CMS.replace("collection.empty-state", "row.actions"), "src/Panels.tsx": EMPTY };
        for (const files of [any, elsewhere]) expect(rewrite(files)).toEqual({ files, left: [] });
    });

    it("is reported where the type is not only this slot's", () => {
        const named = { "src/cms/x.tsx": CMS, "src/Panels.tsx": EMPTY.replace("{ OriginalComponent?: React.ComponentType<Record<string, unknown>> }", "Wrapper").replace("\n\n", "\ninterface Wrapper { OriginalComponent?: React.ComponentType<Record<string, unknown>> }\n") };
        const drawn = { "src/cms/x.tsx": CMS, "src/Panels.tsx": EMPTY, "src/Page.tsx": "import { Empty } from \"./Panels\";\nexport const Page = () => <Empty/>;\n" };
        for (const files of [named, drawn]) {
            const result = rewrite(files);
            expect(result.files).toEqual(files);
            expect(result.left).toEqual([expect.stringMatching(/^src\/Panels\.tsx:3 .*`SlotComponentProps<"collection\.empty-state">`, from `@corabase\/cms`\.$/)]);
        }
    });
});
