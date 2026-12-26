/**
 * A scaffolded project's page starts from a few files.
 *
 * The packages ship one file per module, and a `manualChunks` function cannot
 * say "only what the entry reaches without an `import()`". So every module the
 * first screen shared with a lazy one became a file of its own: 67 scripts on
 * a scaffold's sign-in page, 41 more of one icon each on its home.
 * `corabaseBackendGuard()`, which every project's config has, turns
 * `manualChunks: corabaseManualChunks` into groups that can say it.
 */
import { execFileSync } from "child_process";
import path from "path";
import { corabaseManualChunks, withCorabaseChunkGroups } from "../src/chunk_groups";

interface Chunk {
    name: string;
    atStart: boolean;
    modules: string[];
}

function isReport(value: unknown): value is { scaffold: Chunk[]; own: Chunk[] } {
    return typeof value === "object" && value !== null && "scaffold" in value && "own" in value;
}

describe("the scaffold's chunks, in a real build", () => {
    let scaffold: Chunk[];
    let own: Chunk[];
    const holding = (chunks: Chunk[], module: string) => chunks.filter(chunk => chunk.modules.includes(module));

    beforeAll(() => {
        const out: unknown = JSON.parse(execFileSync(
            process.execPath,
            ["--experimental-strip-types", "--no-warnings", path.join(__dirname, "chunk-groups", "build.mjs")],
            { cwd: path.join(__dirname, ".."), encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }
        ));
        if (!isReport(out)) throw new Error("build.mjs printed no report");
        ({ scaffold, own } = out);
    }, 120_000);

    it("loads one file per package at start, whatever its modules share with a lazy view", () => {
        const kit = scaffold.filter(chunk => chunk.atStart && chunk.modules.some(name => ["Button", "Label", "Tabs"].includes(name)));
        expect(kit.map(chunk => chunk.name)).toEqual(["corabase-ui"]);
        expect(kit[0].modules.sort()).toEqual(["Button", "Label", "Tabs"]);
    });

    it("leaves what only a lazy view uses out of the start", () => {
        for (const name of ["Table", "Sheet", "Board", "Play", "Trash"]) {
            expect({ name, atStart: holding(scaffold, name).map(chunk => chunk.atStart) }).toEqual({ name, atStart: [false] });
        }
    });

    it("puts the icons two lazy parts share in one file, apart from the ones only the map has", () => {
        const shared = holding(scaffold, "Play");
        expect(shared.map(chunk => chunk.name)).toEqual(["vendor-lucide-shared"]);
        expect(shared[0].modules.sort()).toEqual(["Pause", "Play", "Plus", "Square"]);
        expect(holding(scaffold, "Trash")[0].name).toBe("icon_map");
    });

    it("leaves a project's own `manualChunks` alone", () => {
        expect(own.filter(chunk => chunk.name === "mine").map(chunk => chunk.modules.sort())).toEqual([["Board", "Button", "Label", "Sheet", "Table", "Tabs"]]);
        expect(own.some(chunk => chunk.name.startsWith("corabase-"))).toBe(false);
    });
});

describe("withCorabaseChunkGroups", () => {
    const options = { manualChunks: corabaseManualChunks, dir: "dist" };

    it("replaces the shared function and keeps the other options", () => {
        const replaced = withCorabaseChunkGroups(options, corabaseManualChunks, "1.4.0");
        expect(replaced).toMatchObject({ dir: "dist", codeSplitting: { groups: expect.any(Array) } });
        expect(replaced).not.toHaveProperty("manualChunks");
    });

    it.each([undefined, "1.0.0-rc.9", "1.0.3", "1.2.15"])("does nothing on a bundler that refuses the groups (%s)", (version) => {
        expect(withCorabaseChunkGroups(options, corabaseManualChunks, version)).toBeUndefined();
    });

    it.each(["1.2.16", "1.3.0", "2.0.0"])("applies from rolldown 1.2.16 on (%s)", (version) => {
        expect(withCorabaseChunkGroups(options, corabaseManualChunks, version)).toBeDefined();
    });

    it("does nothing for a build that is one file, or splits its chunks itself", () => {
        expect(withCorabaseChunkGroups({ ...options, codeSplitting: false }, corabaseManualChunks, "1.4.0")).toBeUndefined();
        expect(withCorabaseChunkGroups({ manualChunks: () => undefined }, corabaseManualChunks, "1.4.0")).toBeUndefined();
        expect(withCorabaseChunkGroups({}, corabaseManualChunks, "1.4.0")).toBeUndefined();
    });
});
