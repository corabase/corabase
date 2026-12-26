/**
 * `cora doctor`'s "can it be served without its source" section, on the
 * example app's own layout: its tables' hooks and transforms, its function
 * and its crons, each named; and the one line a project with no code gets.
 */
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { stripVTControlCharacters } from "node:util";
import { describe, it, expect, afterAll } from "@jest/globals";
import { compileSchema, describeProjectCode, listProjectCode } from "@corabase/common";
import type { AnyTableDef, AnyViewDef } from "@corabase/types";

import * as appSchema from "../../../app/backend/schema";
import { backendCodeSources, formatRuntimeCode, moduleFilesIn } from "../src/schema/doctor-runtime-code";
import { TABLE_FEATURES } from "./fixtures/table-features";

const APP_SCHEMA_DIR = path.resolve(__dirname, "..", "..", "..", "app", "backend", "schema");

/** Lines without chalk's colour codes (the mock passes text through, a real chalk would not). */
const plain = (lines: string[]): string[] => lines.map(line => stripVTControlCharacters(line));

const scratch: string[] = [];
afterAll(() => {
    for (const dir of scratch) fs.rmSync(dir, { recursive: true, force: true });
});

describe("the runtime-code section", () => {
    it("names the example app's code: table hooks, transforms, its function and its crons", async () => {
        const { defaultRls, ...tables } = appSchema;
        const defs: (AnyTableDef | AnyViewDef)[] = Object.values(tables);
        const compiled = compileSchema(defs, { defaultRls });
        const entries = listProjectCode(await backendCodeSources(APP_SCHEMA_DIR, compiled));
        const addresses = entries.map(entry => entry.address);
        expect(addresses).toEqual(expect.arrayContaining([
            "users.hooks.afterRead",
            "functions/insights.ts",
            "crons/refresh-product-stats.ts",
            "crons/reset-demo.ts"
        ]));
        const lines = plain(formatRuntimeCode(describeProjectCode(entries)));
        expect(lines[1]).toBe("  This project runs code of its own, so it cannot be served without its source:");
        expect(lines).toContain("    users.hooks.afterRead (on every read)");
        expect(lines).toContain("    order_items.hooks.afterSave (inside the write's transaction)");
    });

    it("says a project with no code is declarative", async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cora-runtime-code-"));
        scratch.push(dir);
        fs.mkdirSync(path.join(dir, "schema"));
        const entries = listProjectCode(await backendCodeSources(path.join(dir, "schema"), compileSchema(TABLE_FEATURES)));
        expect(entries).toEqual([]);
        expect(plain(formatRuntimeCode(describeProjectCode(entries)))).toEqual([
            "",
            "  ✓ This project is declarative: it can be served without its source."
        ]);
    });

    it("counts the files the runtime loads, and no others", () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cora-runtime-code-"));
        scratch.push(dir);
        for (const file of ["a.ts", "b.js", "index.ts", "a.test.ts", "types.d.ts", "._a.ts", "notes.md"]) {
            fs.writeFileSync(path.join(dir, file), "");
        }
        fs.mkdirSync(path.join(dir, "nested"));
        fs.writeFileSync(path.join(dir, "nested", "c.ts"), "");
        expect(moduleFilesIn(dir)).toEqual(["a.ts", "b.js"]);
        expect(moduleFilesIn(path.join(dir, "missing"))).toEqual([]);
    });
});
