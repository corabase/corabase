import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { atlasEnvironment, withoutAtlasAdvert } from "../src/schema/atlas-env";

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

describe("withoutAtlasAdvert", () => {
    // As Atlas 1.4.4 printed it at the end of a `cora db generate`.
    const advert = "\nAtlas Pro can lint your new migration for unsafe changes,\nsuch as destructive or table-locking operations, before it ships.\n\n" +
        "Get started for free by running the following command:\n\n\tatlas login\n\nOr, visit the website to learn more about Atlas Pro:\n\n\thttps://atlasgo.io/versioned/lint\n";

    it("takes the offer out and leaves the rest", () => {
        expect(withoutAtlasAdvert(advert)).toBe("");
        expect(withoutAtlasAdvert(`Error: checksum mismatch\n${advert}`)).toBe("Error: checksum mismatch\n");
    });

    it("leaves an error alone, one that names Atlas Pro included", () => {
        const error = "Error: Atlas Pro can be used after: atlas login\n";
        expect(withoutAtlasAdvert(error)).toBe(error);
    });
});
