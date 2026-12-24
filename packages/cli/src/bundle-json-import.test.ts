/**
 * A JSON file a function imports reaches the bundle, loads under plain Node, and
 * travels through every step between the build and the pod.
 *
 * A `cora cloud deploy` of a project builds on the developer's machine with
 * the same `buildBundle` that `cora build` runs; the platform compiles only to
 * rebuild the uploaded source on a newer framework release. So there is one
 * build to pin, and three copies of its input and output to keep in step: the
 * bundle, the archive uploaded from it, and the source a rebuild starts from.
 */
import fs from "fs";
import os from "os";
import path from "path";
import { execFileSync } from "child_process";
import { createRequire } from "module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildBundle } from "./bundle";
import { packBundle } from "./commands/cloud/bundle-deploy";
import { listSourceFiles } from "./commands/cloud/rebuild-source";

const require = createRequire(import.meta.url);

let scratch: string;

function write(relative: string, content: string): void {
    const file = path.join(scratch, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
}

const build = () => buildBundle({
    projectRoot: scratch,
    appName: "backend",
    app: { type: "backend", runtime: "managed" },
    runtimeRange: "^1",
    vendor: false
});

beforeEach(() => {
    scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "corabase-bundle-json-")));
    write("backend/functions/greet.ts",
        "import lines from \"./lines.json\";\n" +
        "export const hello: string = lines.hello;\n" +
        "export default { fetch: () => undefined, routes: [] };\n");
    write("backend/functions/lines.json", "{ \"hello\": \"hola\" }\n");
    // This repository's TypeScript, not whatever `tsc` is on the PATH.
    fs.mkdirSync(path.join(scratch, "node_modules/.bin"), { recursive: true });
    fs.symlinkSync(require.resolve("typescript/bin/tsc"), path.join(scratch, "node_modules/.bin/tsc"));
    vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
    fs.rmSync(scratch, { recursive: true, force: true });
    vi.restoreAllMocks();
});

describe("a build that does not compile", () => {
    // It said "the bundle was not written", having deleted the one before it:
    // `cora start` had nothing left to start.
    it("leaves the last build that did, and says so", async () => {
        const { outDir } = await build();
        const files = () => fs.readdirSync(outDir, { recursive: true }).sort();
        const before = files();
        const good = fs.readFileSync(path.join(scratch, "backend/functions/greet.ts"), "utf8");
        write("backend/functions/greet.ts", `const broken: number = "x";\n${good}`);
        write("backend/functions/added.ts", "export default { fetch: () => undefined, routes: [] };\n");

        await expect(build()).rejects.toThrow("the bundle was not written, and dist-bundle/ still holds the last build that compiled.");
        expect(files()).toEqual(before);

        write("backend/functions/greet.ts", good);
        await build();
        expect(files()).toContain("backend/functions/added.js");
        expect(fs.existsSync(path.join(scratch, ".corabase/previous-bundle"))).toBe(false);
    });

    it("leaves it too when it is refused after it compiled", async () => {
        const { outDir } = await build();
        const before = fs.readFileSync(path.join(outDir, "manifest.json"), "utf8");
        const bucket = (key: string) => ({ kind: "bucket" as const, key, engine: "s3", transport: "server" as const, options: {} });
        await expect(buildBundle({
            projectRoot: scratch, appName: "backend", app: { type: "backend", runtime: "managed" }, runtimeRange: "^1", vendor: false,
            resources: { version: 1, resources: [bucket("a-b"), bucket("a_b")] }
        })).rejects.toThrow("both map to the environment variable");
        expect(fs.readFileSync(path.join(outDir, "manifest.json"), "utf8")).toBe(before);
    });

    // The next build deleted what the killed one had set aside.
    it("leaves it after a build that was killed, and the next one fails", async () => {
        const { outDir } = await build();
        fs.mkdirSync(path.join(scratch, ".corabase/previous-bundle"), { recursive: true });
        fs.renameSync(outDir, path.join(scratch, ".corabase/previous-bundle/dist-bundle"));
        fs.mkdirSync(path.join(outDir, "backend"), { recursive: true });
        write("backend/functions/greet.ts", "export const n: number = \"x\";\n");

        await expect(build()).rejects.toThrow("still holds the last build that compiled");
        expect(fs.existsSync(path.join(outDir, "manifest.json"))).toBe(true);
    });

    it.each(["SIGINT", "SIGTERM"] as const)("puts it back when %s ends it while it compiles", async (signal) => {
        const { outDir } = await build();
        const tsc = path.join(scratch, "node_modules/.bin/tsc");
        fs.rmSync(tsc);
        fs.writeFileSync(tsc, "#!/bin/sh\ntouch dist-bundle/half\nexec sleep 60\n", { mode: 0o755 });
        const ended = vi.spyOn(process, "kill").mockReturnValue(true);
        const others = process.rawListeners(signal);

        const running = build().catch((error: unknown) => error);
        await vi.waitFor(() => expect(fs.existsSync(path.join(outDir, "half"))).toBe(true), { timeout: 10_000 });
        // The last one added: execa has its own, for the child.
        process.rawListeners(signal).filter(listener => !others.includes(listener)).at(-1)?.(signal);
        expect(ended).toHaveBeenCalledWith(process.pid, signal);
        expect(fs.existsSync(path.join(outDir, "manifest.json"))).toBe(true);
        expect(fs.existsSync(path.join(outDir, "half"))).toBe(false);
        await running;
        expect(process.rawListeners(signal)).toEqual(others);
    });

    it("does not speak of a build there never was", async () => {
        write("backend/functions/greet.ts", "export const n: number = \"x\";\n");
        await expect(build()).rejects.toThrow("the bundle was not written.");
    });
});

describe("a JSON file a function imports", () => {
    it("is written next to the function, and the function loads under plain Node", async () => {
        const { outDir } = await build();

        const bundled = path.join(outDir, "backend/functions");
        expect(fs.readdirSync(bundled)).toContain("lines.json");

        // The runtime's loader, not tsx: Node's own ESM `import()` of the
        // emitted file, in a process of its own.
        const url = new URL(`file://${path.join(bundled, "greet.js")}`).href;
        const printed = execFileSync(process.execPath, [
            "--input-type=module",
            "-e",
            `const m = await import(${JSON.stringify(url)}); console.log(m.hello);`
        ], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
        expect(printed.trim()).toBe("hola");
    });

    it("is in the archive a deploy uploads", async () => {
        const { outDir } = await build();
        const archive = path.join(scratch, "bundle.tar.gz");

        await packBundle(outDir, archive);

        const entries = execFileSync("tar", ["-tzf", archive], { encoding: "utf8" }).split("\n");
        expect(entries).toContain("./backend/functions/lines.json");
        expect(entries).toContain("./backend/functions/greet.js");
    });

    it("is in the source a platform rebuild compiles", () => {
        expect(listSourceFiles(scratch).files).toEqual(expect.arrayContaining([
            "backend/functions/greet.ts",
            "backend/functions/lines.json"
        ]));
    });
});
