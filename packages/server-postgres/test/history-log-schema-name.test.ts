/**
 * The history boot's log lines name the schema the history table is in.
 *
 * Two lines said `corabase.idx_history_entity` — a schema from unreleased
 * builds — so an operator who copied the name into `\d` or `DROP INDEX` got
 * "schema corabase does not exist". The framework's objects live in `cora`.
 */
import { describe, expect, it } from "@jest/globals";
import { readFileSync } from "node:fs";
import path from "node:path";

const source = readFileSync(path.join(__dirname, "../src/history/ensure-history-table.ts"), "utf8");

describe("ensure-history-table", () => {
    it("names no object in a `corabase` schema", () => {
        expect(source.match(/\bcorabase\.(?:\$\{|[a-z_"])/g) ?? []).toEqual([]);
    });
});
