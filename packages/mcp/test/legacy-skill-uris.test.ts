/**
 * `skill://rebase-<name>/…`, the skill URIs from before the rename, on the
 * stdio server.
 *
 * The changelog says the old skill URIs still resolve. The hosted `/mcp`
 * maps them (`currentSkillUri` in `@corabase/server`); this server attached
 * the SDK's catalog as is, so a host or prompt that kept
 * `skill://rebase-basics/SKILL.md` got "resource not found" here.
 *
 * The catalog is built from a temporary folder so the case does not depend on
 * where the installed `@corabase/agent-skills` points.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createServer, loadCorabaseSkills } from "../src/index";
import { currentSkillUri } from "../src/legacy-skill-uris";
import { rawHandler } from "./helpers/server-handlers";

vi.mock("node:os", async (importOriginal) => {
    const actual = await importOriginal<typeof import("node:os")>();
    return { ...actual, homedir: () => `${actual.tmpdir()}/corabase-mcp-test-home` };
});

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null;
}

const SKILL_MD = "---\nname: corabase-basics\ndescription: The basics.\n---\n# Basics\n";
const REFERENCE = "# CLI commands\n";

describe("pre-rename skill URIs on the stdio server", () => {
    let dir: string;

    beforeAll(() => {
        dir = mkdtempSync(join(tmpdir(), "corabase-mcp-legacy-skills-"));
        mkdirSync(join(dir, "corabase-basics", "references"), { recursive: true });
        writeFileSync(join(dir, "corabase-basics", "SKILL.md"), SKILL_MD);
        writeFileSync(join(dir, "corabase-basics", "references", "cli-commands.md"), REFERENCE);
        // A folder with no SKILL.md is not a skill: the catalog publishes none of it.
        mkdirSync(join(dir, "corabase-notes"));
        writeFileSync(join(dir, "corabase-notes", "private.md"), "not published\n");
    });

    afterAll(() => rmSync(dir, { recursive: true, force: true }));

    async function send() {
        const catalog = await loadCorabaseSkills(dir);
        if (!catalog) throw new Error("the temporary skills did not load");
        return rawHandler(createServer(catalog).server);
    }

    async function readText(uri: string): Promise<{ uri: unknown; text: unknown; mimeType: unknown }> {
        const file = await (await send())({ method: "resources/read", params: { uri } });
        if (!isRecord(file) || !Array.isArray(file.contents) || !isRecord(file.contents[0])) {
            throw new Error(`Not a resource: ${JSON.stringify(file)}`);
        }
        const [content] = file.contents;
        return { uri: content.uri, text: content.text, mimeType: content.mimeType };
    }

    it("reads skill://rebase-<name>/… as the same bytes as skill://corabase-<name>/…", async () => {
        for (const [path, body] of [["SKILL.md", SKILL_MD], ["references/cli-commands.md", REFERENCE]]) {
            const current = await readText(`skill://corabase-basics/${path}`);
            const legacy = await readText(`skill://rebase-basics/${path}`);
            expect(legacy.text).toBe(body);
            expect(legacy).toEqual({ ...current, uri: `skill://rebase-basics/${path}` });
        }
    });

    it("answers not found for a legacy URI with no current skill behind it", async () => {
        await expect(readText("skill://rebase-nothing/SKILL.md")).rejects.toThrow();
        await expect(readText("skill://rebase-basics/../../etc/passwd")).rejects.toThrow();
        // On disk, but not a file the catalog publishes.
        await expect(readText("skill://rebase-notes/private.md")).rejects.toThrow(/not found/i);
    });

    it("refuses a file that changed since the catalog was loaded, as the current URI does", async () => {
        const s = await send();
        const file = join(dir, "corabase-basics", "references", "cli-commands.md");
        writeFileSync(file, "# edited\n");
        try {
            await expect(s({ method: "resources/read", params: { uri: "skill://rebase-basics/references/cli-commands.md" } }))
                .rejects.toThrow(/changed/);
        } finally {
            writeFileSync(file, REFERENCE);
        }
    });

    it("lists only the current names", async () => {
        const s = await send();
        expect(JSON.stringify(await s({ method: "skills/list", params: {} }))).not.toContain("skill://rebase-");
        expect(JSON.stringify(await s({ method: "resources/list", params: {} }))).not.toContain("skill://rebase-");
    });

    it("maps the URI the way the hosted /mcp does", () => {
        expect(currentSkillUri("skill://rebase-basics/SKILL.md")).toBe("skill://corabase-basics/SKILL.md");
        expect(currentSkillUri("skill://corabase-basics/SKILL.md")).toBe("skill://corabase-basics/SKILL.md");
        expect(currentSkillUri("skill://other/SKILL.md")).toBe("skill://other/SKILL.md");
    });
});
