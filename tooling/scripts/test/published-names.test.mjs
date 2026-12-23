/**
 * Tests for `published-names.mjs`: an own package imports only names that the
 * other one's published declarations have.
 *
 * On 2026-12-23 `isReservedUserId` was exported by `@corabase/types` under
 * `@internal`. Typecheck and every test were green, and the build of
 * `@corabase/server` stopped: the `.d.ts` it reads did not have the name.
 *
 * The fixture is two packages, and the compiler is asked too: what it says of
 * its own output is what the reader has to say from the source.
 *
 * Run: node --test tooling/scripts/test/published-names.test.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import ts from "typescript";

import { importsOfMissingNames, publishedNames } from "../published-names.mjs";

const work = fs.mkdtempSync(path.join(os.tmpdir(), "published-names-"));
after(() => fs.rmSync(work, { recursive: true, force: true }));

let count = 0;
/** Packages `@own/<name>`, from `{ name: { strip, files } }`. */
function workspace(packages) {
    const root = path.join(work, String(++count));
    return Object.entries(packages).map(([name, { strip = false, entries = ["index"], files }]) => {
        const dir = path.join(root, name);
        const write = (file, text) => {
            fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
            fs.writeFileSync(path.join(dir, file), text);
        };
        write("package.json", JSON.stringify({
            name: `@own/${name}`,
            exports: {
                ...Object.fromEntries(entries.map(entry => [entry === "index" ? "." : `./${entry}`, { types: `./dist/${entry}.d.ts` }])),
                "./index.css": "./dist/index.css"
            }
        }));
        write("tsconfig.json", JSON.stringify({ compilerOptions: { stripInternal: strip } }));
        write("tsconfig.prod.json", JSON.stringify({ extends: "./tsconfig.json" }));
        for (const [file, text] of Object.entries(files)) write(file, text);
        return { name: `@own/${name}`, dir };
    });
}

const LIB = {
    "src/index.ts": `
        /** @internal */
        export { onTheStatement } from "./values";
        export { onTheDeclaration, plain as renamed, over } from "./values";
        export * from "./star";
        export type { Holder, Child, Inner, Bodied } from "./types";
        /** Not for apps. */
        export { shared } from "./values";
        export function answers(): Holder { return { hidden: { a: 1 } }; }
        export default function main(): void {}
        import type { Holder } from "./types";
    `,
    "src/values.ts": `
        export const onTheStatement = 1;
        /** @internal */
        export const onTheDeclaration = 2;
        export const plain = 3;
        export const shared = 4;
        export function over(a: string): void;
        /** @internal */
        export function over(a: number): void;
        export function over(_a: string | number): void {}
    `,
    "src/star.ts": `
        export const byStar = 5;
        /** @internal */
        export const byStarInternal = 6;
    `,
    "src/types.ts": `
        /** @internal */
        export interface Hidden { a: number }
        export interface Holder { hidden: Hidden }
        export interface Child extends Holder { b: string }
        export interface Inner<Hidden> {
            value: Hidden;
            /** @internal */
            kept?: Holder;
        }
        export class Bodied { private own?: Hidden; run(): void { const at: Hidden = { a: 1 }; void at; void this.own; } }
    `
};

test("a name is missing by its export statement or its declaration, and broken by a member's type", () => {
    const missing = publishedNames(workspace({ lib: { strip: true, files: LIB } })).missing("@own/lib");
    assert.deepEqual([...missing].map(([name, { type }]) => type ? `${name} by ${type}` : name).sort(), [
        "Child by Hidden", "Holder by Hidden", "answers by Hidden", "byStarInternal", "onTheDeclaration", "onTheStatement"
    ]);
    const { file, line } = missing.get("onTheDeclaration");
    assert.match(file, /src\/values\.ts$/);
    assert.equal(line, 4);
});

test("the compiler leaves out the same names and reads the same ones as broken", () => {
    const [lib] = workspace({ lib: { strip: true, files: LIB } });
    const options = {
        declaration: true, emitDeclarationOnly: true, stripInternal: true, strict: true, types: [],
        outDir: path.join(lib.dir, "dist"), rootDir: path.join(lib.dir, "src"),
        module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, target: ts.ScriptTarget.ES2022
    };
    const emitted = ts.createProgram([path.join(lib.dir, "src/index.ts")], options);
    emitted.emit();
    const names = ["onTheStatement", "onTheDeclaration", "renamed", "over", "byStar", "byStarInternal", "shared", "answers", "default", "Inner", "Bodied"];
    const reader = path.join(lib.dir, "reader.ts");
    fs.writeFileSync(reader, names.map(name => `import { ${name} as _${name} } from "./dist/index";`).join("\n"));
    const program = ts.createProgram([reader], { ...options, rootDir: lib.dir, noEmit: true, emitDeclarationOnly: false, declaration: false });
    const errors = program.getSemanticDiagnostics();
    // In the reader, or, for one that the entry point passes on, in the entry point: the reader then has an `any`.
    const unread = errors.filter(({ file }) => file?.fileName === reader || file?.fileName.endsWith("/dist/index.d.ts"))
        .map(({ file, start, length }) => file.text.slice(start, start + length));
    const broken = errors.filter(({ file }) => file?.fileName.includes("/dist/types.d.ts")).length;

    const missing = publishedNames([lib]).missing("@own/lib");
    assert.deepEqual(names.filter(name => missing.has(name) && !missing.get(name).type).sort(), unread.sort());
    assert.ok(broken > 0, "the type that Holder names is in the declarations after all");
});

test("every way to import a missing name is found, and a test's import is not", () => {
    const packages = workspace({
        lib: { strip: true, entries: ["index", "more"], files: { ...LIB, "src/more.ts": "/** @internal */ export const deep = 1; export const fine = 2;" } },
        app: {
            files: {
                "src/a.ts": `import { onTheStatement, renamed, type Holder } from "@own/lib";\nimport { deep, fine } from "@own/lib/more";`,
                "src/b.tsx": `export { onTheDeclaration as other } from "@own/lib";`,
                "src/c.ts": `import * as lib from "@own/lib";\nlib.onTheStatement; lib.shared; type A = lib.Holder;`,
                "src/d.ts": `const { onTheStatement } = await import("@own/lib");\ntype B = import("@own/lib").Holder;`,
                "src/clean.ts": `import { shared, renamed } from "@own/lib"; import "@own/lib/index.css"; const onTheStatement = 1;`,
                "src/a.test.ts": `import { onTheStatement } from "@own/lib";`,
                "test/b.ts": `import { onTheStatement } from "@own/lib";`
            }
        }
    });
    const { findings, read } = importsOfMissingNames(packages);
    assert.deepEqual(findings.map(({ file, line, name }) => `${path.basename(file)}:${line} ${name}`).sort(), [
        "a.ts:1 Holder", "a.ts:1 onTheStatement", "a.ts:2 deep", "b.tsx:1 onTheDeclaration",
        "c.ts:2 Holder", "c.ts:2 onTheStatement", "d.ts:1 onTheStatement", "d.ts:2 Holder"
    ]);
    assert.equal(read, 5);
});

test("a package built without stripInternal publishes what it marks", () => {
    const packages = workspace({ lib: { files: LIB }, app: { files: { "src/a.ts": `import { onTheStatement } from "@own/lib";` } } });
    assert.deepEqual(importsOfMissingNames(packages).findings, []);
});

test("an entry point whose source is not found is an error, not a pass", () => {
    const packages = workspace({ lib: { strip: true, entries: ["index", "gone"], files: LIB } });
    assert.throws(() => publishedNames(packages).missing("@own/lib/gone"), /no source file/);
});
