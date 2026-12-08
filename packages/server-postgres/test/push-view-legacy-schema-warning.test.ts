/**
 * `cora db push` says so when a view's query still names `rebase.<table>`.
 *
 * Boot rewrites such a query to `cora.` and warns once per view. `db push`
 * writes `views.sql` from the same plan, so it applied the rewritten query
 * too, and said nothing: the author kept the old spelling with no hint that it
 * is one. The step that writes `views.sql` now prints the same line boot logs.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, describe, expect, it, jest } from "@jest/globals";
import { resetDeclaredResources } from "@corabase/types";
import { writePostgresDdl } from "../src/schema/generate-files";

const scratch: string[] = [];
afterEach(() => resetDeclaredResources());
afterAll(() => {
    for (const dir of scratch.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

/** A backend whose one view reads `rebase.<table>`. Returns its schema directory. */
function projectWithView(query: string): string {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "corabase-push-view-"));
    scratch.push(root);
    const dir = path.join(root, "backend", "schema");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "songs.ts"),
        "import { col, defineTable } from \"@corabase/types\";\n\n" +
        "export const songs = defineTable(\"songs\", {\n" +
        "    columns: { id: col.integer().primaryKey(), artist: col.text() },\n" +
        "    rls: \"admin-only\"\n});\n");
    fs.writeFileSync(path.join(dir, "artists.ts"),
        "import { col, defineView } from \"@corabase/types\";\n\n" +
        "export const artists = defineView(\"artists\", {\n" +
        `    query: ${JSON.stringify(query)},\n` +
        "    columns: { artist: col.text().primaryKey() }\n});\n");
    fs.writeFileSync(path.join(dir, "index.ts"), "export { songs } from \"./songs\";\nexport { artists } from \"./artists\";\n");
    return dir;
}

async function warningsOf(dir: string): Promise<{ warnings: string[]; views: string }> {
    const outputPath = path.join(path.dirname(dir), ".corabase", "sql", "schema.sql");
    const warnings: string[] = [];
    const spy = jest.spyOn(console, "warn").mockImplementation((line?: unknown) => { warnings.push(String(line)); });
    const log = jest.spyOn(console, "log").mockImplementation(() => undefined);
    try {
        await writePostgresDdl({ schemaDir: dir, outputPath });
    } finally {
        spy.mockRestore();
        log.mockRestore();
    }
    return { warnings, views: fs.readFileSync(path.join(path.dirname(outputPath), "views.sql"), "utf-8") };
}

describe("views.sql for a view naming rebase.<table>", () => {
    it("is written against cora, and the push says which view still names the old schema", async () => {
        const { warnings, views } = await warningsOf(projectWithView("SELECT DISTINCT s.artist FROM songs s JOIN rebase.users u ON u.id::text = s.artist"));
        expect(views).toContain("JOIN cora.users u");
        expect(warnings.join("\n")).toMatch(/The view public\.artists names rebase\.users/);
    });

    it("says nothing for a view that names cora", async () => {
        const { warnings } = await warningsOf(projectWithView("SELECT DISTINCT artist FROM public.songs"));
        expect(warnings.join("\n")).not.toMatch(/The view/);
    });
});
