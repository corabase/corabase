import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { atlasEnvironment, createAtlasAdvertFilter } from "../src/schema/atlas-env";

/**
 * `cora db push`, run by a coding agent, ended in Atlas telling that agent to
 * install Atlas's plugin and hand the project to it.
 */
const atlas = path.join(__dirname, "../node_modules/.bin/atlas");

describe("atlasEnvironment", () => {
    it("leaves out what agents mark their shells with, and nothing else", () => {
        expect(atlasEnvironment({
            PATH: "/bin", DATABASE_URL: "postgres://x", CLAUDECODE: "1", CLAUDE_CODE_ENTRYPOINT: "cli", GEMINI_CLI: "1",
            CODEX_CI: "1", CODEX_SANDBOX: "seatbelt", CURSOR_AGENT: "1", AI_AGENT: "x", ATLAS_TOKEN: "t"
        })).toEqual({
            PATH: "/bin", DATABASE_URL: "postgres://x", ATLAS_TOKEN: "t",
            ATLAS_NO_UPDATE_NOTIFIER: "true", ATLAS_NO_ANON_TELEMETRY: "true"
        });
    });

    it("keeps what the developer set for Atlas", () => {
        expect(atlasEnvironment({ ATLAS_NO_UPDATE_NOTIFIER: "false" }).ATLAS_NO_UPDATE_NOTIFIER).toBe("false");
    });

    // Without a network and a database: a directory that is not there. The
    // home is a new one, because Atlas says it once a day per home.
    (fs.existsSync(atlas) ? it : it.skip).each(["CLAUDECODE", "GEMINI_CLI", "CODEX_CI"])(
        "the installed Atlas says nothing to the agent %s marks",
        (marker) => {
            const home = fs.mkdtempSync(path.join(os.tmpdir(), "corabase-atlas-env-"));
            try {
                const run = (env: Record<string, string | undefined>) =>
                    spawnSync(atlas, ["migrate", "validate", "--dir", "file://nowhere"], { env, cwd: home, encoding: "utf8" }).stderr;
                const env = { PATH: process.env.PATH, HOME: home, ATLAS_NO_ANON_TELEMETRY: "true", [marker]: "1" };
                const quiet = run(atlasEnvironment(env));
                expect(quiet).toContain("no such file or directory");
                expect(quiet).not.toContain("skills");
                // The variable is what decides: with it, this Atlas does say it.
                expect(run(env)).toContain("skills");
            } finally {
                fs.rmSync(home, { recursive: true, force: true });
            }
        }
    );
});

describe("createAtlasAdvertFilter", () => {
    // As Atlas 1.4.4 printed it at the end of a `cora db generate`.
    const advert = "\nAtlas Pro can lint your new migration for unsafe changes,\nsuch as destructive or table-locking operations, before it ships.\n\n" +
        "Get started for free by running the following command:\n\n\tatlas login\n\nOr, visit the website to learn more about Atlas Pro:\n\n\thttps://atlasgo.io/versioned/lint\n";
    const shown = (...chunks: string[]): string => {
        const filter = createAtlasAdvertFilter();
        return chunks.map(chunk => filter.push(chunk)).join("") + filter.flush();
    };

    it("takes the offer out and leaves the rest", () => {
        expect(shown(advert)).toBe("");
        expect(shown(advert.trimEnd())).toBe("");
        expect(shown(`Error: checksum mismatch\n${advert}`)).toBe("Error: checksum mismatch\n");
        expect(shown(`one\n${advert.slice(1)}two\n`)).toBe("one\ntwo\n");
    });

    it("takes it out wherever the pipe cuts it", () => {
        const text = `Error: checksum mismatch\n${advert}You have a checksum error\n\n`;
        const wanted = "Error: checksum mismatch\nYou have a checksum error\n\n";
        for (let cut = 0; cut <= text.length; cut++) expect(shown(text.slice(0, cut), text.slice(cut))).toBe(wanted);
        expect(shown(...text)).toBe(wanted);
    });

    it("leaves every other text as it was, one that names Atlas Pro included", () => {
        for (const error of [
            "Error: Atlas Pro can be used after: atlas login\n",
            "Atlas Pro can check this statement.\nError: no such table\n\n\n",
            `Atlas Pro can read this:\n${"line\n".repeat(40)}`,
            "no newline at the end",
            "\n\n"
        ]) {
            expect(shown(error)).toBe(error);
            expect(shown(...error)).toBe(error);
        }
    });
});
