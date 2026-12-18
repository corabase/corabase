/**
 * The CLI's machine-readable contract (`cli-contract.ts`): one rule for JSON,
 * named exit codes, one list of refusal codes, and short flags that mean one
 * thing everywhere.
 */
import fs from "fs";
import path from "path";
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CLI_ERROR_CODES, CLI_SHORT_FLAGS, ExitCode, isCliErrorCode, jsonOutputChosen, jsonOutputRequested, type CliJsonError } from "./cli-contract";
import { deprecatedShortFlagsUsed, parseCommandArgs } from "./utils/args";
import { failAsJson } from "./utils/project";

const SRC = path.dirname(new URL(import.meta.url).pathname);

function sourceFiles(dir: string): string[] {
    const out: string[] = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            if (entry.name === "__fixtures__" || entry.name === "node_modules") continue;
            out.push(...sourceFiles(full));
        } else if (/\.ts$/.test(entry.name) && !/\.test\.ts$/.test(entry.name)) {
            out.push(full);
        }
    }
    return out;
}

describe("when the CLI answers in JSON", () => {
    it("is --json, then CORABASE_JSON, and never a pipe", () => {
        expect(jsonOutputRequested(["--json"], {})).toBe(true);
        expect(jsonOutputRequested(["--json=1"], {})).toBe(true);
        expect(jsonOutputRequested([], {})).toBe(false);
        expect(jsonOutputRequested([], { CORABASE_JSON: "1" })).toBe(true);
        expect(jsonOutputRequested([], { CORABASE_JSON: "true" })).toBe(true);
        expect(jsonOutputRequested([], { CORABASE_JSON: "0" })).toBe(false);
    });

    it("lets the flag win over the environment, both ways", () => {
        expect(jsonOutputRequested(["--json=false"], { CORABASE_JSON: "1" })).toBe(false);
        expect(jsonOutputRequested(["--json"], { CORABASE_JSON: "0" })).toBe(true);
    });

    it("reads nothing past --", () => {
        expect(jsonOutputRequested(["data", "--", "--json"], {})).toBe(false);
    });

    it("knows when the run said nothing either way, the case a pipe is told how to ask", () => {
        expect(jsonOutputChosen([], {})).toBe(false);
        expect(jsonOutputChosen([], { CORABASE_JSON: "" })).toBe(false);
        expect(jsonOutputChosen([], { CORABASE_JSON: "0" })).toBe(true);
        expect(jsonOutputChosen(["--json=false"], {})).toBe(true);
        expect(jsonOutputChosen(["--", "--json"], {})).toBe(false);
    });
});

describe("the exit codes", () => {
    it("are 0, 1 and 130", () => {
        expect(ExitCode).toEqual({ Success: 0, Failure: 1, Interrupted: 130 });
    });

    it("are named at every exit in the source, never written as a number", () => {
        const literal: string[] = [];
        for (const file of sourceFiles(SRC)) {
            const text = fs.readFileSync(file, "utf8");
            const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
            const visit = (node: ts.Node): void => {
                const exitCall = ts.isCallExpression(node) && node.expression.getText(source) === "process.exit"
                    && node.arguments.some(argument => ts.isNumericLiteral(argument));
                const exitCode = ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken
                    && node.left.getText(source) === "process.exitCode" && ts.isNumericLiteral(node.right);
                if (exitCall || exitCode) {
                    literal.push(`${path.relative(SRC, file)}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`);
                }
                ts.forEachChild(node, visit);
            };
            visit(source);
        }
        expect(literal).toEqual([]);
    });
});

describe("the refusal codes", () => {
    afterEach(() => vi.restoreAllMocks());

    it("are one sorted list of distinct snake_case words", () => {
        expect([...CLI_ERROR_CODES]).toEqual([...new Set(CLI_ERROR_CODES)].sort());
        for (const code of CLI_ERROR_CODES) expect(code).toMatch(/^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/);
        expect(isCliErrorCode("usage")).toBe(true);
        expect(isCliErrorCode("NOT_FOUND")).toBe(false);
    });

    it("go out in the one envelope, on stdout, with exit 1", () => {
        const printed: string[] = [];
        vi.spyOn(console, "log").mockImplementation((line: string) => { printed.push(line); });
        const exit = vi.spyOn(process, "exit").mockImplementation((code?: string | number | null) => {
            throw new Error(`exit ${code}`);
        });
        expect(() => failAsJson("No project here.", "no_project_root", "Run it inside a project.", [{ path: "corabase.json", message: "missing" }]))
            .toThrow("exit 1");
        expect(exit).toHaveBeenCalledWith(ExitCode.Failure);
        const envelope: CliJsonError = JSON.parse(printed.join("\n"));
        expect(envelope).toEqual({
            error: { message: "No project here.", code: "no_project_root", hint: "Run it inside a project.", issues: [{ path: "corabase.json", message: "missing" }] }
        });
    });
});

describe("the short flags", () => {
    afterEach(() => vi.restoreAllMocks());

    it("that mean one flag everywhere", () => {
        expect(CLI_SHORT_FLAGS).toEqual({ "-h": "--help", "-n": "--limit", "-p": "--project", "-v": "--version", "-w": "--where", "-y": "--yes" });
    });

    it("still read a command's other meaning of the letter, and warn once", () => {
        const spec = { "--name": String, "-n": "--name" };
        expect(deprecatedShortFlagsUsed(spec, ["-n", "a", "-n", "b"])).toEqual([{ short: "-n", long: "--name", meaning: "--limit" }]);
        expect(deprecatedShortFlagsUsed(spec, ["--name", "a"])).toEqual([]);
        expect(deprecatedShortFlagsUsed({ "--limit": Number, "-n": "--limit" }, ["-n", "5"])).toEqual([]);

        const warned: string[] = [];
        vi.spyOn(process.stderr, "write").mockImplementation((chunk: string | Uint8Array) => { warned.push(String(chunk)); return true; });
        const { flags } = parseCommandArgs({ spec, rawArgs: ["node", "cora", "api-keys", "create", "-n", "ci"], commandWords: 2, command: "api-keys create" });
        expect(flags["--name"]).toBe("ci");
        expect(warned.join("")).toContain("`cora api-keys create -n` means --name here, and -n is --limit everywhere else");
    });

    it("are taken by no other meaning than the ones kept until 2.0", () => {
        const baseline = fs.readFileSync(path.join(SRC, "../../../contracts/surfaces/cli.txt"), "utf8");
        const deprecated = baseline.split("\n").filter(line => line.endsWith("(deprecated)") && / -[a-zA-Z] --/.test(line));
        expect(deprecated).toEqual([
            "cora api-keys create -n --name (deprecated)",
            "cora api-keys update -n --name (deprecated)",
            "cora auth keys -n --name (deprecated)",
            "cora auth reset-password -p --password (deprecated)",
            "cora cloud init -n --name (deprecated)",
            "cora cloud orgs -n --name (deprecated)",
            "cora cloud projects create -n --name (deprecated)"
        ]);
    });
});
