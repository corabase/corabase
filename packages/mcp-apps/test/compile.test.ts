/**
 * Compiling an app the model wrote: what it is told when the code cannot
 * open, in words it can act on in the same turn.
 *
 * - A syntax error names the line and shows it.
 * - An import the view does not provide is named, with the ones it does —
 *   a module, or a name from a module the view serves part of.
 * - An app needs a default export, and imports at the top only.
 * - What compiles keeps its line numbers, so a runtime error's line is the
 *   one the model wrote.
 * - An app stored before the packages were renamed imports `@rebasepro/*`:
 *   it compiles as the same modules, and is held to the same names.
 * - An app stored before 1.0 imports `RecordForm` and `RecordDetail`: they
 *   compile as `RowForm` and `RowDetail`, and only when the server says so.
 */
import { describe, expect, it } from "vitest";
import { MCP_APP_EXPORT_ALIASES, MCP_APP_MODULES, MCP_APP_MODULE_ALIASES } from "@corabase/types";
import { MAX_APP_SOURCE, compileApp } from "../src/compile";

function failure(source: string): string {
    const result = compileApp(source, MCP_APP_MODULES);
    if (result.ok) throw new Error("expected a refusal");
    return result.error;
}

describe("compiling an app", () => {
    it("names the line of a syntax error and shows it", () => {
        expect(failure("export default function App() {\n    return <div>;\n}"))
            .toMatch(/^The app does not compile: .*at line 2: return <div>;$/);
    });

    it("names an import the view does not provide, and the ones it does", () => {
        const error = failure("import { format } from \"date-fns\";\nexport default function App() { return format(new Date(), \"P\"); }");
        expect(error).toContain("\"date-fns\"");
        expect(error).toContain("\"@corabase/ui\"");
        expect(error).toContain("\"@corabase/cms\"");
        expect(error).not.toContain("react/jsx-runtime");
    });

    it("refuses the modules an app imported before the real package names", () => {
        expect(failure("import { useQuery } from \"@corabase/mcp-apps\";\nexport default function App() { useQuery(\"orders\"); return null; }"))
            .toContain("\"@corabase/mcp-apps\", which the view does not provide");
        expect(failure("import { KpiTile } from \"@corabase/plugin-insights\";\nexport default function App() { return <KpiTile/>; }"))
            .toContain("\"@corabase/plugin-insights\", which the view does not provide");
    });

    it("names an export the view does not serve from a module it serves part of, with its line and what it does serve", () => {
        const error = failure([
            "import { useState } from \"react\";",
            "import { useRows, useData } from \"@corabase/app\";",
            "export default function App() { return null; }"
        ].join("\n"));
        expect(error).toContain("\"useData\" from \"@corabase/app\" (line 2)");
        expect(error).toContain("useRows, useRow, useRowCount, useAggregate, useRowWrites");
        expect(failure("import CMS from \"@corabase/cms\";\nexport default function App() { return null; }"))
            .toContain("a default export from \"@corabase/cms\" (line 1)");
    });

    it("takes the names it serves, renamed or alongside a type, and a namespace", () => {
        const result = compileApp([
            "import { CollectionPanel as Panel, type CollectionPanelProps, FieldValue } from \"@corabase/cms\";",
            "import type { UseRowsResult } from \"@corabase/app\";",
            "import * as App from \"@corabase/app\";",
            "import { KpiTile, SplitView } from \"@corabase/ui\";",
            "export default function Desk() { return <Panel path=\"orders\"/>; }"
        ].join("\n"), MCP_APP_MODULES);
        if (!result.ok) throw new Error(result.error);
    });

    it("refuses an app with no default export, or one importing at runtime", () => {
        expect(failure("export function App() { return null; }")).toContain("no default export");
        expect(failure("export default function App() { void import(\"react\"); return null; }")).toContain("import(…)");
    });

    it("refuses an app longer than the view takes", () => {
        expect(failure(`export default function App() { return null; }\n//${"x".repeat(MAX_APP_SOURCE)}`))
            .toContain(`at most ${MAX_APP_SOURCE}`);
    });

    it("compiles an app stored before the rename, which imports the packages by their old names", () => {
        const stored = [
            "import { useState } from \"react\";",
            "import { Button } from \"@rebasepro/ui\";",
            "import { useRows } from \"@rebasepro/app\";",
            "import { CollectionPanel } from \"@rebasepro/cms\";",
            "export default function App() {",
            "    const [open] = useState(false);",
            "    const { rows } = useRows(\"orders\");",
            "    return open ? <CollectionPanel path=\"orders\"/> : <Button>{rows?.length}</Button>;",
            "}"
        ].join("\n");
        const result = compileApp(stored, MCP_APP_MODULES, MCP_APP_MODULE_ALIASES);
        if (!result.ok) throw new Error(result.error);
        // The stored lines are the lines a runtime error names.
        expect(result.code.split("\n")[7]).toContain("_cms.CollectionPanel");
    });

    it("holds an old name to what its module serves, and says so with the current name", () => {
        const result = compileApp([
            "import { useRows, useData } from \"@rebasepro/app\";",
            "export default function App() { return null; }"
        ].join("\n"), MCP_APP_MODULES, MCP_APP_MODULE_ALIASES);
        if (result.ok) throw new Error("expected a refusal");
        expect(result.error).toContain("\"useData\" from \"@rebasepro/app\" (line 1)");
        expect(result.error).toContain("From \"@corabase/app\" it serves useRows, useRow, useRowCount, useAggregate, useRowWrites");
    });

    it("compiles an app stored before 1.0, which imports RecordForm and RecordDetail", () => {
        const stored = [
            "import { RecordForm, RecordDetail as Detail, FormField } from \"@corabase/cms\";",
            "export default function App() { return <><RecordForm collection=\"orders\" id=\"1\"/><Detail collection=\"orders\" id=\"1\"/><FormField name=\"x\"/></>; }"
        ].join("\n");
        const result = compileApp(stored, MCP_APP_MODULES, {}, MCP_APP_EXPORT_ALIASES);
        if (!result.ok) throw new Error(result.error);
        expect(result.code).toContain("_cms.RecordForm");
        // Without the aliases the old names are refused, and the refusal names the current ones.
        const refused = failure(stored);
        expect(refused).toContain("\"RecordForm\" from \"@corabase/cms\" (line 1)");
        expect(refused).toContain("RowForm, RowDetail");
    });

    it("tells an agent the current names only, and takes no old name it was not given", () => {
        const unknown = compileApp("import { format } from \"date-fns\";\nexport default function App() { return format(new Date(), \"P\"); }",
            MCP_APP_MODULES, MCP_APP_MODULE_ALIASES);
        if (unknown.ok) throw new Error("expected a refusal");
        expect(unknown.error).toContain("\"@corabase/ui\"");
        expect(unknown.error).not.toContain("@rebasepro/");
        // An alias names a module of the list, never one beside it.
        expect(failure("import { Button } from \"@rebasepro/ui\";\nexport default function App() { return <Button/>; }"))
            .toContain("\"@rebasepro/ui\", which the view does not provide");
        const stray = compileApp("import { x } from \"@rebasepro/firebase\";\nexport default function App() { return x; }",
            MCP_APP_MODULES, MCP_APP_MODULE_ALIASES);
        if (stray.ok) throw new Error("expected a refusal");
        expect(stray.error).toContain("\"@rebasepro/firebase\", which the view does not provide");
        const dangling = compileApp("import { x } from \"old\";\nexport default function App() { return x; }",
            MCP_APP_MODULES, { old: "not-a-module" });
        if (dangling.ok) throw new Error("expected a refusal");
        expect(dangling.error).toContain("\"old\", which the view does not provide");
    });

    it("compiles TSX to modules the view's require serves, keeping the lines", () => {
        const result = compileApp([
            "import { useState } from \"react\";",
            "import { Card } from \"@corabase/ui\";",
            "type Props = { n: number };",
            "export default function App() {",
            "    const [n] = useState<number>(1);",
            "    return <Card>{n}</Card>;",
            "}"
        ].join("\n"), MCP_APP_MODULES);
        if (!result.ok) throw new Error(result.error);
        expect(result.code).toContain("require('@corabase/ui')");
        expect(result.code).toContain("require(\"react/jsx-runtime\")");
        expect(result.code.split("\n")[5]).toContain("_ui.Card");
    });
});
