/**
 * Tests for `check-example-imports.mjs` (part of `check:examples`).
 *
 * Run: node --test tooling/scripts/test/
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { undeclaredExampleImports } from "../check-example-imports.mjs";

const GENERATED = "import { pgTable } from \"drizzle-orm/pg-core\";\nimport { sql } from \"drizzle-orm\";\n";

function examples(files) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "example-imports-"));
    for (const [name, content] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
        fs.writeFileSync(path.join(dir, name), typeof content === "string" ? content : JSON.stringify(content));
    }
    return dir;
}

test("a backend with tables needs what its generated schema imports", () => {
    const files = {
        "shop/package.json": { name: "shop" },
        "shop/backend/package.json": { name: "backend", dependencies: { "@corabase/server": "*" } },
        "shop/backend/schema/index.ts": "import { defineTable } from \"@corabase/server/schema\";\n"
    };
    assert.deepEqual(undeclaredExampleImports(examples(files), GENERATED).map(f => [f.manifest, f.dep]),
        [["shop/backend/package.json", "drizzle-orm"]]);

    files["shop/backend/package.json"].dependencies["drizzle-orm"] = "*";
    assert.deepEqual(undeclaredExampleImports(examples(files), GENERATED), []);
});

test("a written import counts against the nearest manifest; types, builtins and files do not", () => {
    const found = undeclaredExampleImports(examples({
        "app/package.json": { name: "app", devDependencies: { vite: "*" } },
        "app/vite.config.ts": "import { defineConfig } from \"vite\";\nimport path from \"node:path\";\nimport fs from \"fs\";\n",
        "app/src/main.ts": "import type { A } from \"types-only\";\nimport \"./x\";\nimport { b } from \"@scope/pkg/deep\";\n"
    }), GENERATED);
    assert.deepEqual(found, [{ manifest: "app/package.json", dep: "@scope/pkg", file: "app/src/main.ts" }]);
});
