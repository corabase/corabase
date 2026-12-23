/**
 * The CLI reads tables through jiti, which compiles a module to CommonJS. A
 * mistake in one has to be placed as well as it is under the server's loader:
 * the file, the line in the source, and the builder as it was written.
 */
import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { loadBackendSchema } from "@corabase/server";

import { workspaceSourceAliases } from "../../vitest.config";
import { createSchemaModuleImporter } from "./import-schema-module";

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), "corabase-import-schema-")); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

it("names the module, the line and the builder of a typo", async () => {
    const dir = path.join(root, "backend", "schema");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "index.ts"), "export { notes } from \"./notes\";\n");
    fs.writeFileSync(path.join(dir, "notes.ts"), [
        "import { defineTable, col } from \"@corabase/server/schema\";",
        "",
        "interface Unused {",
        "    a: string;",
        "}",
        "export const notes = defineTable(\"notes\", {",
        "    columns: {",
        "        id: col.uuid().primaryKey(),",
        "        body: col.txt()",
        "    },",
        "    rls: \"admin-only\"",
        "});",
        ""
    ].join("\n"));
    const importModule = await createSchemaModuleImporter(root, Object.fromEntries(workspaceSourceAliases()
        .map(({ find, replacement }) => [find.source.replace(/^\^|\$$/g, "").replaceAll("\\/", "/"), replacement])));

    await expect(loadBackendSchema(dir, { importModule })).rejects.toThrow(/notes\.ts, line 9\.\n\ncol\.txt is not a function\n/);
});
