import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { dataCommand } from "./data";

/**
 * What `cora data import` says when it stops, and what it says it wrote.
 *
 * The server counts a refused row from 0 within the request it came in, so row
 * 700 of a file was reported as "Row 199 of 500"; a batch whose answer never
 * came said nothing of the rows before it; and rows `--ignore-duplicates` left
 * alone were counted as imported.
 */
describe("cora data import, over several requests", () => {
    const saved = process.cwd();
    let root: string;
    let printed: string[];
    let sent: { rows: unknown[]; prefer: string | null }[];

    const answers = (answer: (request: number, rows: unknown[]) => Response) => vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
        const { rows }: { rows: unknown[] } = JSON.parse(String(init?.body));
        sent.push({ rows, prefer: new Headers(init?.headers).get("Prefer") });
        return answer(sent.length, rows);
    }));
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
    const wrote = (rows: unknown[]) => json(200, { data: [], meta: { written: rows.length } });
    const run = (...flags: string[]) => dataCommand("import", ["node", "cora", "data", "import", "posts", "--file", "rows.csv", ...flags]);

    beforeEach(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), "corabase-data-import-"));
        fs.writeFileSync(path.join(root, "corabase.json"), "{}");
        fs.writeFileSync(path.join(root, ".env"), "CORABASE_SERVICE_KEY=svc\nCORABASE_BASE_URL=http://api.test\n");
        fs.writeFileSync(path.join(root, "rows.csv"), `id\n${Array.from({ length: 5 }, (_, i) => i + 1).join("\n")}\n`);
        process.chdir(root);
        vi.stubEnv("CORABASE_JSON", "0");
        printed = [];
        sent = [];
        const print = (...parts: unknown[]) => { printed.push(parts.map(String).join(" ")); };
        vi.spyOn(console, "log").mockImplementation(print);
        vi.spyOn(console, "error").mockImplementation(print);
        vi.spyOn(process.stderr, "write").mockImplementation((text) => { print(text); return true; });
        vi.spyOn(process, "exit").mockImplementation((code) => { throw new Error(`exit:${code}`); });
    });
    afterEach(() => {
        process.chdir(saved);
        fs.rmSync(root, { recursive: true, force: true });
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
        vi.unstubAllEnvs();
    });

    it.each(["Row 1 of 2 (id \"4\") failed: Not permitted.", "Row 1: 'nope' is not a column."])("names the row of the file: %s", async (message) => {
        answers((request, rows) => request < 2 ? wrote(rows) : json(403, { error: { code: "WRITE_DENIED", message } }));
        await expect(run("--batch", "2")).rejects.toThrow("exit:1");
        const said = printed.join("\n");
        expect(said).toContain("Rows 3–4 of posts were refused (2 written before them)");
        expect(said).toContain(`WRITE_DENIED (403): ${message.replace(/^Row 1( of 2)?/, "Row 4")}`);
    });

    it("says what is known when no answer comes to a request", async () => {
        answers((request, rows) => {
            if (request < 2) return wrote(rows);
            throw new TypeError("fetch failed");
        });
        await expect(run("--batch", "2")).rejects.toThrow("exit:1");
        expect(printed.join("\n")).toContain("Rows 1–2 of posts are written. Rows 3–4 of posts may be written or not.");
    });

    it("counts as imported only what was written", async () => {
        answers((request, rows) => json(200, { data: [], meta: { written: request === 1 ? rows.length - 1 : rows.length } }));
        await run("--batch", "2", "--upsert", "id", "--ignore-duplicates");
        expect(printed.join("\n")).toContain("Imported 4 row(s) into posts");
        expect(printed.join("\n")).toContain("1 already there");
    });

    // The rows came back only to be dropped, and a caller who may add rows
    // they cannot read was refused for it.
    it("does not ask for the rows back", async () => {
        answers((_request, rows) => wrote(rows));
        await run();
        expect(sent.map(request => request.prefer)).toEqual(["return=minimal"]);
    });
});
