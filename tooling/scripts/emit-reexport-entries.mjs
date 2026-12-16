#!/usr/bin/env node
/**
 * Writes the JavaScript of a package's thin re-export entries.
 *
 * Some subpaths of `@corabase/server` (`/driver`, `/testing`) only re-export
 * names the root bundle already holds. Bundling them separately would give
 * each its own copy of the server's module state (the singleton, the logger,
 * the process slots), so they are not bundled: for `src/<name>.ts` this
 * writes `dist/<name>.js`, which re-exports the same values from
 * `./index.es.js`. Type-only exports are dropped (tsc writes the .d.ts), and
 * the build fails when a value is not exported by the root bundle.
 *
 * Usage (from the package directory): node emit-reexport-entries.mjs src/driver.ts src/testing.ts
 */
import fs from "node:fs";
import path from "node:path";

const root = fs.readFileSync("dist/index.es.js", "utf8");
// What the root bundle exports: rollup ends it with `export { a, b as c, … };`.
const rootExports = new Set();
for (const m of root.matchAll(/export\s*\{([^}]*)\}\s*;?/g)) {
    for (const spec of m[1].split(",")) {
        const name = spec.trim().split(/\s+as\s+/).pop();
        if (name) rootExports.add(name);
    }
}

let failed = false;
for (const src of process.argv.slice(2)) {
    const text = fs.readFileSync(src, "utf8");
    const values = [];
    for (const m of text.matchAll(/export\s+(type\s+)?\{([^}]*)\}\s*from\s*"[^"]+"\s*;/g)) {
        if (m[1]) continue;
        for (const spec of m[2].split(",")) {
            const name = spec.replace(/\/\*[\s\S]*?\*\//g, "").trim();
            if (!name || name.startsWith("type ")) continue;
            values.push(name);
        }
    }
    const missing = values.filter(n => !rootExports.has(n));
    if (missing.length) {
        console.error(`✗ ${src}: the root bundle does not export ${missing.join(", ")}`);
        failed = true;
        continue;
    }
    const out = path.join("dist", path.basename(src).replace(/\.ts$/, ".js"));
    fs.writeFileSync(out, `// Generated from ${src} by tooling/scripts/emit-reexport-entries.mjs.\nexport { ${values.join(", ")} } from "./index.es.js";\n`);
    console.log(`✓ ${out}: ${values.length} value(s) re-exported from the root bundle`);
}
if (failed) process.exit(1);
