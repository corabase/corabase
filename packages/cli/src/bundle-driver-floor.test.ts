import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildBundle, CORA_SCHEMA_DRIVER_FLOOR, detectPreCoraSchemaDriver } from "./bundle";

/**
 * A bundle says runtime contract 1 — "the schema is `cora`" — because the CLI
 * that built it stamps its own constant. The database driver in it is the one
 * the project declares, which the runtime installs. A CLI of 0.40 or later
 * over a project still on `@corabase/server-postgres@0.39` built a contract-1
 * bundle every gate accepted; the 0.39 driver, told by the image's packages
 * that the schema is `cora`, then provisioned and read an empty `cora` beside
 * the populated `rebase` (sign-in found no users). The build refuses it.
 */

let scratch: string;

beforeEach(() => {
    scratch = fs.mkdtempSync(path.join(os.tmpdir(), "corabase-driver-floor-"));
});

afterEach(() => {
    fs.rmSync(scratch, { recursive: true, force: true });
});

function write(relative: string, content: string): void {
    const full = path.join(scratch, relative);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
}

function installed(name: string, version: string, under = ""): void {
    write(path.join(under, "node_modules", name, "package.json"), JSON.stringify({ name, version }));
}

const build = () => buildBundle({ projectRoot: scratch, appName: "backend", app: { type: "backend", runtime: "managed" }, runtimeRange: "^1" });

describe("the database driver a bundle may carry", () => {
    it("is at least 0.40.0, the first that keeps its tables in cora", () => {
        expect(CORA_SCHEMA_DRIVER_FLOOR).toBe("0.40.0");
    });

    it("refuses a declared range that can never reach 0.40.0", () => {
        write("backend/package.json", JSON.stringify({ dependencies: { "@corabase/server-postgres": "^0.39.2" } }));

        const [finding] = detectPreCoraSchemaDriver(scratch);
        expect(finding).toEqual({ name: "@corabase/server-postgres", found: "^0.39.2", where: "backend/package.json" });
    });

    it("refuses an installed driver below 0.40.0, whatever the range says", () => {
        write("package.json", JSON.stringify({ dependencies: { "@corabase/server-postgres": ">=0.39.0" } }));
        installed("@corabase/server-postgres", "0.39.4", "backend");

        expect(detectPreCoraSchemaDriver(scratch)).toEqual([
            { name: "@corabase/server-postgres", found: "0.39.4", where: "backend/node_modules/@corabase/server-postgres" }
        ]);
    });

    it("refuses the pre-rename package name too", () => {
        write("package.json", JSON.stringify({ dependencies: { "@rebasepro/server-postgres": "^0.38.0" } }));

        expect(detectPreCoraSchemaDriver(scratch).map(f => f.name)).toEqual(["@rebasepro/server-postgres"]);
    });

    it("accepts a driver of 0.40.0 or later, a workspace link and a range it cannot read", () => {
        write("package.json", JSON.stringify({ dependencies: { "@corabase/server-postgres": "^0.41.0" } }));
        write("backend/package.json", JSON.stringify({ dependencies: { "@corabase/server-postgres": "workspace:*" } }));
        installed("@corabase/server-postgres", "0.42.0-canary.3");

        expect(detectPreCoraSchemaDriver(scratch)).toEqual([]);

        write("backend/package.json", JSON.stringify({ dependencies: { "@corabase/server-postgres": "latest" } }));
        expect(detectPreCoraSchemaDriver(scratch)).toEqual([]);
    });

    it("is refused by the builder itself, before anything is built, saying what to upgrade", async () => {
        write("backend/package.json", JSON.stringify({ dependencies: { "@corabase/server-postgres": "^0.39.2" } }));
        write("backend/schema/index.ts", "export {};");

        const refusal = await build().then(() => undefined, (err: unknown) => err);
        expect(refusal).toBeInstanceOf(Error);
        const message = refusal instanceof Error ? refusal.message : "";
        expect(message).toContain("@corabase/server-postgres");
        expect(message).toContain("^0.39.2 (backend/package.json)");
        expect(message).toContain("0.40.0");
        expect(message).toContain("cora upgrade");
        expect(fs.existsSync(path.join(scratch, "dist-bundle"))).toBe(false);
    });
});
