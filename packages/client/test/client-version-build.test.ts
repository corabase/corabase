import { describe, it, expect } from "@jest/globals";
import fs from "node:fs";
import path from "node:path";

/**
 * The built SDK sends `x-corabase-client: js/<version>` with the version of
 * the package it was built from. Run from source the version is `0.0.0-dev`,
 * so this reads the build itself: `vite.config.ts` injects the version from
 * `package.json`, and a build that lost the injection would send `0.0.0-dev`
 * from every deployed app. CI builds before it runs the unit tests.
 */
describe("the built client's version", () => {
    const pkgDir = path.resolve(__dirname, "..");
    const { version } = JSON.parse(fs.readFileSync(path.join(pkgDir, "package.json"), "utf-8")) as { version: string };
    const dist = path.join(pkgDir, "dist");

    it("is the package's own version", () => {
        if (!fs.existsSync(path.join(dist, "index.es.js"))) {
            throw new Error(`${dist} has no build: build @corabase/client first (pnpm --filter @corabase/client run build).`);
        }
        // The entry and the chunks it imports: the version lands in whichever holds `version.ts`.
        const code = fs.readdirSync(dist)
            .filter(name => name.endsWith(".js"))
            .map(name => fs.readFileSync(path.join(dist, name), "utf-8"))
            .join("\n");
        expect(code).not.toContain("__CORABASE_CLIENT_VERSION__");
        expect(code).not.toContain("0.0.0-dev");
        expect(code).toContain(`js/${version}`);
    });
});
