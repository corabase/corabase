#!/usr/bin/env node
/**
 * Guards the examples against importing a package they do not declare.
 *
 * `pnpm check:examples` type-checks them, which does not see this: inside the
 * monorepo a missing package often resolves, and what a backend imports is
 * partly not in the repository at all. `cora dev` writes
 * `backend/src/schema.generated.ts`, which imports `drizzle-orm`.
 * examples/hybrid did not declare it, type-checked, and never started.
 *
 * Usage: node tooling/scripts/check-example-imports.mjs
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { builtinModules } from "node:module";

import { valueImports } from "./check-undeclared-deps.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
/** What the generator writes, held to it by the driver's own golden test. */
const GENERATED_SCHEMA = "packages/server-postgres/test/fixtures/plan-golden/app/schema.generated.ts.txt";
const BUILTIN = new Set(builtinModules);

const packageOf = (specifier) => specifier.split("/").slice(0, specifier.startsWith("@") ? 2 : 1).join("/");
const isPackage = (specifier) => /^[@\w]/.test(specifier)
    && !specifier.startsWith("node:") && !BUILTIN.has(packageOf(specifier));

/** The source files of one package of an example, not those of a package inside it. */
function sources(dir, out = []) {
    for (const entry of readdirSync(dir)) {
        const full = path.join(dir, entry);
        if (statSync(full).isDirectory()) {
            if (entry === "node_modules" || entry.startsWith(".") || entry.startsWith("dist")) continue;
            if (existsSync(path.join(full, "package.json"))) continue;
            sources(full, out);
        } else if (/\.[mc]?[jt]sx?$/.test(entry) && !entry.endsWith(".d.ts")) {
            out.push(full);
        }
    }
    return out;
}

/** Every directory under `dir`, itself included, that has a `package.json`. */
function packages(dir, out = []) {
    if (existsSync(path.join(dir, "package.json"))) out.push(dir);
    for (const entry of readdirSync(dir)) {
        const full = path.join(dir, entry);
        if (entry !== "node_modules" && !entry.startsWith(".") && statSync(full).isDirectory()) packages(full, out);
    }
    return out;
}

/**
 * @param {string} examples the examples directory
 * @param {string} generated source of a generated schema, for its imports
 * @returns {{ manifest: string, dep: string, file: string }[]}
 */
export function undeclaredExampleImports(examples, generated) {
    const findings = [];
    for (const dir of packages(examples)) {
        const manifest = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8"));
        const declared = new Set([
            manifest.name,
            ...Object.keys(manifest.dependencies ?? {}),
            ...Object.keys(manifest.devDependencies ?? {}),
            ...Object.keys(manifest.peerDependencies ?? {})
        ]);
        const imports = new Map();
        const add = (file, specifiers) => {
            for (const specifier of specifiers) {
                if (isPackage(specifier) && !imports.has(packageOf(specifier))) imports.set(packageOf(specifier), file);
            }
        };
        for (const file of sources(dir)) add(path.relative(examples, file), valueImports(file));
        if (existsSync(path.join(dir, "schema", "index.ts"))) {
            const file = path.join(dir, "src", "schema.generated.ts");
            add(`${path.relative(examples, file)}, which cora dev writes`, valueImports(file, generated));
        }
        for (const [dep, file] of imports) {
            if (!declared.has(dep)) {
                findings.push({ manifest: path.relative(examples, path.join(dir, "package.json")), dep, file });
            }
        }
    }
    return findings;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const findings = undeclaredExampleImports(
        path.join(ROOT, "examples"),
        readFileSync(path.join(ROOT, GENERATED_SCHEMA), "utf8")
    );
    for (const { manifest, dep, file } of findings) {
        console.error(`✗ examples/${manifest} does not declare ${dep}, imported by ${file}`);
    }
    if (findings.length > 0) process.exit(1);
    console.log("✓ Every example declares the packages it imports.");
}
