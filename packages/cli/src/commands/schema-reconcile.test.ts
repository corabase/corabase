import { stripVTControlCharacters } from "node:util";
import { describe, expect, it } from "vitest";
import type { SchemaReconcilePlan } from "@corabase/types";
import { UsageError } from "../utils/args";
import { describeReconcilePlan, parseReconcileArgs } from "./schema-reconcile";

describe("cora schema reconcile", () => {
    // The argv the CLI really passes: `bin/cora.js` hands `process.argv` down
    // whole, so the node binary, the script and the command words lead it.
    const argv = (...rest: string[]) => ["node", "cora", "schema", "reconcile", ...rest];

    it("reads every --drop, and --yes", () => {
        expect(parseReconcileArgs(argv("--drop", "a.b", "--drop", "a.c", "-y")))
            .toMatchObject({ drop: ["a.b", "a.c"], yes: true });
        expect(parseReconcileArgs(argv())).toMatchObject({ drop: [], yes: false });
    });

    it("reads a flag written before the command words", () => {
        expect(parseReconcileArgs(["node", "cora", "--debug", "schema", "reconcile", "--drop", "a.b"]))
            .toMatchObject({ drop: ["a.b"], yes: false });
    });

    it("takes the target flags every project command takes", () => {
        expect(parseReconcileArgs(argv("--url", "https://api.example.com")).target["--url"]).toBe("https://api.example.com");
        expect(parseReconcileArgs(argv("--project", "acme")).target["--project"]).toBe("acme");
    });

    it("refuses a stray argument rather than reading it as a column", () => {
        expect(() => parseReconcileArgs(argv("voice_cache.wav"))).toThrow(UsageError);
        expect(() => parseReconcileArgs(argv("voice_cache.wav"))).toThrow(/voice_cache\.wav/);
    });

    it("refuses an undeclared flag as a usage mistake", () => {
        expect(() => parseReconcileArgs(argv("--dorp", "a.b"))).toThrow(UsageError);
    });

    it("shows what is relaxed, what is dropped with the data at stake, and what is kept", () => {
        const plan: SchemaReconcilePlan = {
            relaxed: [{ collection: "voice_cache", table: "public.voice_cache", column: "wav" }],
            undeclared: [
                { collection: "voice_cache", table: "public.voice_cache", column: "legacy", blocksInserts: true },
                { collection: "voice_cache", table: "public.voice_cache", column: "note", blocksInserts: false }
            ],
            dropped: [{ collection: "voice_cache", table: "public.voice_cache", column: "legacy", blocksInserts: true, rowsWithValue: 12408 }],
            statements: ["…"],
            problems: [],
            digest: "d"
        };
        const lines = describeReconcilePlan(plan).map(stripVTControlCharacters);
        expect(lines[0]).toMatch(/^ {2}relax {2}public\.voice_cache\.wav/);
        expect(lines[1]).toMatch(/drop {3}public\.voice_cache\.legacy {2}12,408 row\(s\) hold a value/);
        expect(lines[2]).toMatch(/keep {3}public\.voice_cache\.note {2}no table declares it/);
        expect(lines).toHaveLength(3);
    });

    it("shows an undeclared column it relaxes once, as kept with its data, not also as blocking", () => {
        const plan: SchemaReconcilePlan = {
            relaxed: [{ collection: "voice_cache", table: "public.voice_cache", column: "wav", undeclared: true }],
            undeclared: [{ collection: "voice_cache", table: "public.voice_cache", column: "wav", blocksInserts: true }],
            dropped: [],
            statements: ["…"],
            problems: [],
            digest: "d"
        };
        const lines = describeReconcilePlan(plan).map(stripVTControlCharacters);
        expect(lines).toEqual([
            `  relax  public.voice_cache.wav  "voice_cache" does not declare it, and every insert fails on it; its data stays`
        ]);
    });
});
