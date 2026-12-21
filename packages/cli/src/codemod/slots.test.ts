/**
 * `cora upgrade`'s rewrite of the overrides and element props to slots, on a
 * fixture project: what a project written for 0.42 passes to `<Corabase
 * components>`, `customizeTable`, `<CorabaseCMS homePage>` and the rest comes
 * out as slot contributions, what cannot be rewritten is reported by line, and
 * nothing else moves.
 */
import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as tsm from "ts-morph";
import { rewriteSlots } from "../upgrade";
import { PART_SLOT_NAMES, rewriteSlotsInProse, rewriteSlotsInSource } from "./slots";

let root: string;
const write = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
};
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");
/** No git: the walk reads the directory. */
const noGit = () => { throw new Error("no git"); };

beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "corabase-slots-"));
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

const rewrite = (text: string, file = "x.tsx") => rewriteSlotsInSource(text, file, tsm);
const lines = (...l: string[]) => l.join("\n");

describe("the map", () => {
    it("has the 19 override names, each a different slot in the slot style", () => {
        expect(Object.keys(PART_SLOT_NAMES)).toHaveLength(19);
        const slots = Object.values(PART_SLOT_NAMES);
        expect(new Set(slots).size).toBe(slots.length);
        for (const slot of slots) expect(slot).toMatch(/^[a-z]+\.[a-z-]+$/);
    });
});

describe("a project's source", () => {
    it("writes <Corabase components> as slots, dropping wrap, and keeps the slots already there first", () => {
        const before = lines(
            "import { Corabase } from \"@corabase/app\";",
            "import { insightSlots } from \"./InsightSlots\";",
            "export function App() {",
            "    return <Corabase client={client} slots={insightSlots} components={{",
            "        \"Shell.AppBar\": { Component: MyAppBar },",
            "        \"EditView.FormActions\": { Component: Actions, wrap: true }",
            "    }}/>;",
            "}"
        );
        expect(rewrite(before).text).toBe(lines(
            "import { Corabase } from \"@corabase/app\";",
            "import { insightSlots } from \"./InsightSlots\";",
            "export function App() {",
            "    return <Corabase client={client} slots={[...insightSlots, { slot: \"shell.app-bar\", Component: MyAppBar }, { slot: \"form.action-bar\", Component: Actions }]}/>;",
            "}"
        ));
        const alone = lines(
            "import { Corabase } from \"@corabase/app\";",
            "export const App = () => <Corabase components={{ \"Auth.LoginView\": { Component: Login } }}/>;"
        );
        expect(rewrite(alone).text).toBe(lines(
            "import { Corabase } from \"@corabase/app\";",
            "export const App = () => <Corabase slots={[{ slot: \"auth.login\", Component: Login }]}/>;"
        ));
    });

    it("writes a customizeTable's components as slots, a typed map as a list, and the hook's names", () => {
        const before = lines(
            "import { customizeTable } from \"@corabase/cms\";",
            "import { useComponentOverride } from \"@corabase/app\";",
            "import type { ComponentOverrideMap, OverridableComponentName } from \"@corabase/cms-types\";",
            "import type { posts } from \"../../../backend/schema/posts\";",
            "",
            "const shared: ComponentOverrideMap = {",
            "    \"Collection.EmptyState\": { Component: Empty },",
            "    HomePage: { Component: Home }",
            "};",
            "const which: OverridableComponentName = \"Entity.Form\";",
            "export function Form(props: Props) {",
            "    const Resolved = useComponentOverride(\"Entity.Form\", DefaultForm);",
            "    return <Resolved {...props}/>;",
            "}",
            "export const postsCms = customizeTable<typeof posts>(\"posts\", {",
            "    components: { \"Entity.Form\": { Component: Form } },",
            "    sort: [\"createdAt\", \"desc\"]",
            "});",
            ""
        );
        expect(rewrite(before).text).toBe(lines(
            "import { customizeTable } from \"@corabase/cms\";",
            "import { useSlotComponent } from \"@corabase/app\";",
            "import type { AnySlotContribution, PartSlotName } from \"@corabase/cms-types\";",
            "import type { posts } from \"../../../backend/schema/posts\";",
            "",
            "const shared: AnySlotContribution[] = [",
            "    { slot: \"collection.empty-state\", Component: Empty },",
            "    { slot: \"home.page\", Component: Home }",
            "];",
            "const which: PartSlotName = \"row.form\";",
            "export function Form(props: Props) {",
            "    const Resolved = useSlotComponent(\"row.form\", DefaultForm);",
            "    return <Resolved {...props}/>;",
            "}",
            "export const postsCms = customizeTable<typeof posts>(\"posts\", {",
            "    slots: [{ slot: \"row.form\", Component: Form }],",
            "    sort: [\"createdAt\", \"desc\"]",
            "});",
            ""
        ));
    });

    it("merges a customizeTable's components into its slots, and renames a shorthand", () => {
        const both = lines(
            "import { customizeTable } from \"@corabase/cms\";",
            "export const a = customizeTable(\"a\", { slots: [toolbar], components: { \"Collection.Card\": { Component: Card } } });",
            "export const b = customizeTable(\"b\", { components });"
        );
        expect(rewrite(both, "x.ts").text).toBe(lines(
            "import { customizeTable } from \"@corabase/cms\";",
            "export const a = customizeTable(\"a\", { slots: [toolbar, { slot: \"collection.card\", Component: Card }] });",
            "export const b = customizeTable(\"b\", { slots: components });"
        ));
    });

    it("moves <CorabaseCMS homePage={<Home/>}> and <CorabaseShell appBar> into <Corabase slots>, and drops an undefined one", () => {
        const before = lines(
            "import { Corabase, CorabaseAuth } from \"@corabase/app\";",
            "import { CorabaseCMS, CorabaseShell } from \"@corabase/cms\";",
            "import { CorabaseStudio } from \"@corabase/studio\";",
            "export const App = () => (",
            "    <Corabase client={client}>",
            "        <CorabaseAuth/>",
            "        <CorabaseCMS tableCustomizations={tables} homePage={<Home/>}/>",
            "        <CorabaseStudio tools={undefined} homePage={undefined}/>",
            "        <CorabaseShell title=\"Acme\" appBar={<AcmeBar/>}/>",
            "    </Corabase>",
            ");"
        );
        const out = rewrite(before);
        expect(out.leftovers).toEqual([]);
        expect(out.text).toBe(lines(
            "import { Corabase, CorabaseAuth } from \"@corabase/app\";",
            "import { CorabaseCMS, CorabaseShell } from \"@corabase/cms\";",
            "import { CorabaseStudio } from \"@corabase/studio\";",
            "export const App = () => (",
            "    <Corabase slots={[{ slot: \"home.page\", Component: Home }, { slot: \"shell.app-bar\", Component: AcmeBar }]} client={client}>",
            "        <CorabaseAuth/>",
            "        <CorabaseCMS tableCustomizations={tables}/>",
            "        <CorabaseStudio tools={undefined}/>",
            "        <CorabaseShell title=\"Acme\"/>",
            "    </Corabase>",
            ");"
        ));
    });

    it("reports an element prop it cannot move, and what is gone with nothing in its place", () => {
        const before = lines(
            "import { Corabase, CorabaseAuth, GlobalComponentOverrideProvider } from \"@corabase/app\";",
            "export const App = () => (",
            "    <Corabase client={client}>",
            "        <CorabaseAuth loginView={<Login authController={auth}/>}/>",
            "    </Corabase>",
            ");"
        );
        const out = rewrite(before);
        expect(out.text).toBe(before);
        expect(out.leftovers).toEqual([
            { line: 1, message: expect.stringContaining("`GlobalComponentOverrideProvider` is gone in 1.0") },
            { line: 4, message: expect.stringContaining("`<CorabaseAuth loginView>` is gone in 1.0: put the component in the `auth.login` slot") }
        ]);
    });

    it("renames @corabase/forms' FieldProps to FieldAttributes, and leaves the field's own FieldProps", () => {
        const before = lines(
            "import { Field, type FieldProps } from \"@corabase/forms\";",
            "import type { FieldProps as CmsFieldProps } from \"@corabase/cms\";",
            "type A = FieldProps<string, \"input\">;",
            "type B = CmsFieldProps;"
        );
        expect(rewrite(before, "x.ts").text).toBe(lines(
            "import { Field, type FieldAttributes } from \"@corabase/forms\";",
            "import type { FieldProps as CmsFieldProps } from \"@corabase/cms\";",
            "type A = FieldAttributes<string, \"input\">;",
            "type B = CmsFieldProps;"
        ));
    });

    it("leaves an object that only shares a key with a part name, and a file that imports nothing from Corabase", () => {
        const routes = lines(
            "import { Corabase } from \"@corabase/app\";",
            "const routes = { HomePage: \"/\", DetailView: \"/detail\" };",
            "const pages = { HomePage: { title: \"Home\" } };"
        );
        expect(rewrite(routes, "x.ts").text).toBe(routes);
        const own = "const components = { \"Entity.Form\": { Component: Form } };\n";
        expect(rewrite(own, "x.ts").text).toBe(own);
    });

    it("rewrites the names in prose, an override name only where it is quoted", () => {
        expect(rewriteSlotsInProse("Wrap `Entity.Form` with useComponentOverride; a \"HomePage\" override is a ComponentOverrideMap. The HomePage is nice."))
            .toBe("Wrap `row.form` with useSlotComponent; a \"home.page\" override is a AnySlotContribution[]. The HomePage is nice.");
    });
});

describe("rewriteSlots on a fixture project", () => {
    it("rewrites the source and the agent instructions, lists them and what is left, and a dry run writes nothing", async () => {
        write("corabase.json", "{}");
        write("frontend/src/App.tsx", lines(
            "import { Corabase, CorabaseAuth } from \"@corabase/app\";",
            "import { CorabaseCMS } from \"@corabase/cms\";",
            "export const App = () => (",
            "    <Corabase client={client} components={{ \"Shell.AppBar\": { Component: Bar } }}>",
            "        <CorabaseAuth loginView={<Login authController={auth}/>}/>",
            "        <CorabaseCMS homePage={<Home/>}/>",
            "    </Corabase>",
            ");",
            ""
        ));
        write("frontend/src/cms/posts.tsx", "import { customizeTable } from \"@corabase/cms\";\nexport const postsCms = customizeTable(\"posts\", {\n    components: { \"Collection.Table\": { Component: Table } }\n});\n");
        write("frontend/src/plain.ts", "export const components = { \"Entity.Form\": { Component: Form } };\n");
        write("AGENTS.md", "Replace a part with `<Corabase components>`: `\"Entity.Form\"`.\n");
        write("node_modules/@corabase/cms/index.tsx", "import { Corabase } from \"@corabase/app\";\nconst x = <Corabase components={{ \"Entity.Form\": { Component: Form } }}/>;\n");

        const expected = ["AGENTS.md", "frontend/src/App.tsx", "frontend/src/cms/posts.tsx"];
        const dry = await rewriteSlots(root, true, noGit);
        expect(dry.changed).toEqual(expected);
        expect(read("frontend/src/cms/posts.tsx")).toContain("components");

        const run = await rewriteSlots(root, false, noGit);
        expect(run.changed).toEqual(expected);
        expect(run.leftovers).toEqual([{ file: "frontend/src/App.tsx", line: 5, message: expect.stringContaining("`auth.login` slot") }]);
        expect(read("frontend/src/App.tsx")).toBe(lines(
            "import { Corabase, CorabaseAuth } from \"@corabase/app\";",
            "import { CorabaseCMS } from \"@corabase/cms\";",
            "export const App = () => (",
            "    <Corabase client={client} slots={[{ slot: \"shell.app-bar\", Component: Bar }, { slot: \"home.page\", Component: Home }]}>",
            "        <CorabaseAuth loginView={<Login authController={auth}/>}/>",
            "        <CorabaseCMS/>",
            "    </Corabase>",
            ");",
            ""
        ));
        expect(read("frontend/src/cms/posts.tsx")).toBe("import { customizeTable } from \"@corabase/cms\";\nexport const postsCms = customizeTable(\"posts\", {\n    slots: [{ slot: \"collection.table\", Component: Table }]\n});\n");
        expect(read("frontend/src/plain.ts")).toBe("export const components = { \"Entity.Form\": { Component: Form } };\n");
        expect(read("AGENTS.md")).toBe("Replace a part with `<Corabase slots>`: `\"row.form\"`.\n");
        expect(read("node_modules/@corabase/cms/index.tsx")).toContain("components");

        // Idempotent: a second run changes nothing, and still reports what is left.
        const again = await rewriteSlots(root, false, noGit);
        expect(again.changed).toEqual([]);
        expect(again.leftovers).toHaveLength(1);
    });
});
