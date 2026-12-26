/**
 * A project that aliases its own folders (`paths` in `backend/tsconfig.json`)
 * builds, and what is built runs.
 *
 * `tsc` resolves an alias and emits it as it was written, and Node knows no
 * alias. So a build that only compiles is a crash loop on the runtime: each case
 * here loads the emitted function in a plain Node process.
 */
import fs from "fs";
import os from "os";
import path from "path";
import { execFileSync } from "child_process";
import { createRequire } from "module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildBundle } from "./bundle";

const require = createRequire(import.meta.url);

let scratch: string;

function write(relative: string, content: string): void {
    const file = path.join(scratch, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
}

/** The template's own compiler options, with the project's on top. */
function writeTsconfig(relative: string, compilerOptions: Record<string, unknown>, rest: Record<string, unknown> = {}): void {
    write(relative, JSON.stringify({
        ...rest,
        compilerOptions: {
            target: "ES2022",
            module: "ESNext",
            moduleResolution: "bundler",
            lib: ["ES2022"],
            strict: true,
            skipLibCheck: true,
            types: [],
            ...compilerOptions
        }
    }));
}

const build = () => buildBundle({
    projectRoot: scratch,
    appName: "backend",
    app: { type: "backend", runtime: "managed" },
    runtimeRange: "^1",
    vendor: false
});

/** What the built function says, loaded by Node itself. */
async function buildAndRun(): Promise<string> {
    const { outDir } = await build();
    const url = new URL(`file://${path.join(outDir, "backend/functions/greet.js")}`).href;
    return execFileSync(process.execPath, [
        "--input-type=module",
        "-e",
        `const m = await import(${JSON.stringify(url)}); console.log(await m.hello());`
    ], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function greet(specifier: string): void {
    write("backend/functions/greet.ts",
        `import { hi } from "${specifier}";\n` +
        "export const hello = async (): Promise<string> => hi;\n" +
        "export default { fetch: () => undefined, routes: [] };\n");
}

beforeEach(() => {
    scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "corabase-bundle-paths-")));
    write("backend/lib/hi.ts", "export const hi: string = \"hola\";\n");
    fs.mkdirSync(path.join(scratch, "node_modules/.bin"), { recursive: true });
    fs.symlinkSync(require.resolve("typescript/bin/tsc"), path.join(scratch, "node_modules/.bin/tsc"));
    vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
    fs.rmSync(scratch, { recursive: true, force: true });
    vi.restoreAllMocks();
});

describe("a bundle of a project with path aliases runs", () => {
    it("for a wildcard", async () => {
        writeTsconfig("backend/tsconfig.json", { paths: { "@lib/*": ["./lib/*"] } });
        greet("@lib/hi");
        expect(await buildAndRun()).toBe("hola");
    });

    it("for an exact name, and one that names a folder's index", async () => {
        writeTsconfig("backend/tsconfig.json", { paths: { "@hi": ["./lib/hi.ts"], "@lib": ["./lib"] } });
        write("backend/lib/index.ts", "export * from \"@hi\";\n");
        greet("@lib");
        expect(await buildAndRun()).toBe("hola");
    });

    it("for several targets, in their order", async () => {
        writeTsconfig("backend/tsconfig.json", { paths: { "@lib/*": ["./missing/*", "./lib/*"] } });
        greet("@lib/hi");
        expect(await buildAndRun()).toBe("hola");
    });

    it("for aliases an extended config declares, relative to that config", async () => {
        writeTsconfig("tsconfig.base.json", { paths: { "@lib/*": ["./backend/lib/*"] } });
        write("backend/tsconfig.json", JSON.stringify({ extends: "../tsconfig.base.json" }));
        greet("@lib/hi");
        expect(await buildAndRun()).toBe("hola");
    });

    it("for a baseUrl the project still has", async () => {
        writeTsconfig("backend/tsconfig.json", {
            baseUrl: ".",
            ignoreDeprecations: "6.0",
            paths: { "@lib/*": ["lib/*"] }
        });
        write("backend/lib/hi.ts", "import { word } from \"lib/word\";\nexport const hi: string = word;\n");
        write("backend/lib/word.ts", "export const word = \"hola\";\n");
        greet("@lib/hi");
        expect(await buildAndRun()).toBe("hola");
    });

    it("for a dynamic import and a JSON file", async () => {
        writeTsconfig("backend/tsconfig.json", { resolveJsonModule: true, paths: { "@lib/*": ["./lib/*"] } });
        write("backend/lib/lines.json", "{ \"hi\": \"hola\" }\n");
        write("backend/lib/hi.ts", "import lines from \"@lib/lines.json\";\nexport const hi: string = lines.hi;\n");
        write("backend/functions/greet.ts",
            "// written as `import { hi } from \"@lib/nothing\"` once\n" +
            "export const hello = async (): Promise<string> => (await import(\"@lib/hi\")).hi;\n" +
            "export default { fetch: () => undefined, routes: [] };\n");
        expect(await buildAndRun()).toBe("hola");
    });

    it("when only a table uses the alias", async () => {
        writeTsconfig("backend/tsconfig.json", { paths: { "@lib/*": ["./lib/*"] } });
        write("backend/schema/index.ts", "import \"@lib/hi\";\nexport {};\n");
        greet("../lib/hi");
        // The table loader resolved it: what is left to say is that there are no tables.
        await expect(build()).rejects.toThrow("exports no tables");
    });
});

describe("an alias that leaves the project", () => {
    it("still gives way to the installed package", async () => {
        writeTsconfig("backend/tsconfig.json", { paths: { "acme": ["../../elsewhere/acme.ts"], "@lib/*": ["./lib/*"] } });
        write("node_modules/acme/package.json", "{ \"name\": \"acme\", \"type\": \"module\", \"exports\": { \".\": { \"types\": \"./index.d.ts\", \"default\": \"./index.js\" } } }");
        write("node_modules/acme/index.js", "export const word = \"hola\";\n");
        write("node_modules/acme/index.d.ts", "export declare const word: string;\n");
        write("backend/lib/hi.ts", "import { word } from \"acme\";\nexport const hi: string = word;\n");
        greet("@lib/hi");
        const { outDir } = await build();
        expect(fs.readFileSync(path.join(outDir, "backend/lib/hi.js"), "utf8")).toContain("from \"acme\"");
        expect(fs.readFileSync(path.join(outDir, "backend/functions/greet.js"), "utf8")).toContain("from \"../lib/hi.js\"");
    });
});
