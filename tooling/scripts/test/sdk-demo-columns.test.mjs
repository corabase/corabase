/**
 * The SDK demo can create the first row of an empty table.
 *
 * It took a form's fields from the first row it had loaded, so with no rows the
 * form had no fields, and every create failed on a required column. It names
 * them now, and the names have to be columns of `app/backend/schema`, the
 * backend its README starts, with every column that has to be given among them.
 *
 * Run: node --test tooling/scripts/test/
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { TABLES } from "../../../examples/sdk-demo/src/tables.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

/** The columns of one of the app's tables, and whether a create has to give each. */
function declaredColumns(slug) {
    const source = readFileSync(path.join(ROOT, "app/backend/schema", `${slug}.ts`), "utf8");
    const block = source.slice(source.indexOf("columns: {"), source.indexOf("\n    },"));
    return new Map(block.split(/\n {8}(?=\w+: col\.)/).slice(1).map(entry => {
        const required = /\.notNull\(\)|\.primaryKey\(\)/.test(entry) && !/\.(default|defaultRandom|serverDefault|onCreateNow)\(/.test(entry);
        return [entry.slice(0, entry.indexOf(":")), required];
    }));
}

for (const { slug, fields } of TABLES) {
    test(`the form of ${slug} asks for what its table needs, and for nothing it lacks`, () => {
        const columns = declaredColumns(slug);
        assert.ok(columns.size > 1);
        assert.deepEqual(fields.filter(field => !columns.has(field)), []);
        assert.deepEqual([...columns].filter(([name, required]) => required && !fields.includes(name)), []);
    });
}
