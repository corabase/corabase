/**
 * `check:generated` compares every page the docs site mirrors from a
 * repository document. The generator writes the page either way, so one left
 * out of the command goes stale unnoticed: `compatibility-contracts.md` was.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DOCUMENTS } from "../../../website/scripts/copy_repo_docs.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const LOCALES = ["de", "es", "fr", "it", "pt"];

/** The pages a run of the generator writes, relative to the repository root. */
function mirroredPages(documents) {
    return documents
        .flatMap(({ dest, englishOnlyLocales }) =>
            [dest, ...(englishOnlyLocales ? LOCALES.map(locale => englishOnlyLocales.replace("{locale}", locale)) : [])])
        .map(page => path.relative(ROOT, path.resolve(ROOT, "website/scripts", page)).split(path.sep).join("/"));
}

/** The paths `check:generated` hands to `git diff`. */
function comparedPaths() {
    const { scripts } = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
    const [, paths] = scripts["check:generated"].split(" --exit-code -- ");
    assert.ok(paths, "check:generated no longer ends in `git diff --exit-code -- <paths>`");
    return paths.trim().split(/\s+/);
}

test("check:generated compares every mirrored page", () => {
    const compared = new Set(comparedPaths());
    const missing = mirroredPages(DOCUMENTS).filter(page => !compared.has(page));
    assert.deepEqual(missing, [], "add these to `check:generated` in package.json");
});

test("every path check:generated compares exists", () => {
    // `git diff` says nothing about a path that is not there.
    assert.deepEqual(comparedPaths().filter(page => !fs.existsSync(path.join(ROOT, page))), []);
});
