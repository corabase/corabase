/**
 * Tests for the release-bump gate.
 *
 * The failure it exists for has no compile error and no red test anywhere: a
 * release removes an export, ships as 0.13.1 because `patch` is the workflow's
 * default, and every consumer on `^0.13.0` installs it. So the assertions are on
 * the exit code for each combination of (what the diff did) × (what the bump
 * claims), driven through the injected readers rather than a repository shaped
 * like a release.
 *
 * Run: node --test tooling/scripts/test/release-bump.test.mjs
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import {
    checkReleaseBump, bumpLevel, unreleasedSection, contractConstants,
    enginesNode, mentionsEngines,
    SURFACE, DERIVED_NAMES, MANIFEST, CHANGELOG, CLI_SURFACE, EXPORTS_SURFACE, removedCliLines,
    OTHER_SURFACES
} from "../check-release-bump.mjs";

const SURFACE_BEFORE = [
    "## @corabase/server",
    "const rebase { auth, dataAsAdmin, email }",
    "function defineFunction"
].join("\n");

const CLI_BEFORE = [
    "# CLI surface",
    "",
    "## commands",
    "cora db push",
    "",
    "## flags",
    "cora db push --yes boolean",
    "",
    "## exit codes",
    "1 failure"
].join("\n");

const MANIFEST_TEXT = "export const BUNDLE_FORMAT_VERSION = 2;\nexport const RUNTIME_CONTRACT_VERSION = 1;\n";

/**
 * A release whose only change is `<what>`, run through the gate quietly.
 *
 * `before` overrides the previous tag's artifacts, for the cases where the
 * baseline itself is what the test is about rather than the change to it.
 */
function run({ version, now, before: baseline, pins = 0, manifests = () => [] }) {
    const before = {
        [SURFACE]: SURFACE_BEFORE,
        [DERIVED_NAMES]: "posts_pkey\nposts_author_id_fkey\n",
        [CLI_SURFACE]: CLI_BEFORE,
        ...Object.fromEntries(OTHER_SURFACES.map(([file]) => [file, "## names\nkept\nold\n"])),
        [MANIFEST]: MANIFEST_TEXT,
        [CHANGELOG]: "# Changelog\n\n## [Unreleased]\n\n### Added\n\n- something\n",
        ...baseline
    };
    const silence = () => {};
    const { log, error } = console;
    console.log = console.error = silence;
    try {
        return checkReleaseBump({
            version,
            from: "v0.13.0",
            readAtTag: file => before[file] ?? null,
            readNow: file => ({ ...before, ...now })[file] ?? null,
            // The template-pin axis has its own suite and its own repository
            // shape; here it is held at "consistent" so these cases stay about
            // the bump level.
            templatePins: () => pins,
            // Empty unless a case is about the Node floor, so the other cases do
            // not read the real workspace to answer a question they are not
            // asking.
            manifests
        });
    } finally {
        console.log = log;
        console.error = error;
    }
}

test("bumpLevel reads the position that moved", () => {
    assert.equal(bumpLevel("0.13.0", "0.13.1"), "patch");
    assert.equal(bumpLevel("0.13.0", "0.14.0"), "minor");
    assert.equal(bumpLevel("0.13.0", "1.0.0"), "major");
});

test("an unchanged release passes as a patch", () => {
    assert.equal(run({ version: "0.13.1", now: {} }), 0);
});

test("an added export is not breaking", () => {
    assert.equal(run({
        version: "0.13.1",
        now: { [SURFACE]: `${SURFACE_BEFORE}\nfunction defineCron` }
    }), 0);
});

test("a baseline of the packages' old scope is compared under the new one", () => {
    const old = SURFACE_BEFORE.replace("@corabase/server", "@rebasepro/server");
    assert.equal(run({ version: "0.13.1", before: { [SURFACE]: old }, now: { [SURFACE]: SURFACE_BEFORE } }), 0);
});

test("an export that names the old scope is not lost by staying as it is", () => {
    const naming = `${SURFACE_BEFORE}\nconst MODULE_ALIASES { @rebasepro/app, @rebasepro/ui }`;
    assert.equal(run({ version: "0.13.1", before: { [SURFACE]: naming }, now: { [SURFACE]: naming } }), 0);
    assert.equal(run({
        version: "0.13.1",
        before: { [SURFACE]: naming },
        now: { [SURFACE]: naming.replace("@rebasepro/app, ", "") }
    }), 1);
});

test("a removed export cannot ship as a patch", () => {
    assert.equal(run({
        version: "0.13.1",
        now: { [SURFACE]: SURFACE_BEFORE.replace("\nfunction defineFunction", "") }
    }), 1);
});

test("a member lost from the singleton cannot ship as a patch either", () => {
    // The case the surface gate itself could not see until it resolved types:
    // `const rebase` is still exported, and `rebase.email` is gone.
    assert.equal(run({
        version: "0.13.1",
        now: { [SURFACE]: SURFACE_BEFORE.replace(", email", "") }
    }), 1);
});

test("a minor still needs the break declared in the changelog", () => {
    const removed = { [SURFACE]: SURFACE_BEFORE.replace("\nfunction defineFunction", "") };
    assert.equal(run({ version: "0.14.0", now: removed }), 1,
        "a minor with no ### Breaking heading is a break users read about nowhere");

    assert.equal(run({
        version: "0.14.0",
        now: {
            ...removed,
            [CHANGELOG]: "# Changelog\n\n## [Unreleased]\n\n### Breaking\n\n- `defineFunction` is gone.\n"
        }
    }), 0);
});

test("a ### Breaking heading in an older section does not count", () => {
    assert.equal(run({
        version: "0.14.0",
        now: {
            [SURFACE]: SURFACE_BEFORE.replace("\nfunction defineFunction", ""),
            [CHANGELOG]: "# Changelog\n\n## [Unreleased]\n\n### Added\n\n- x\n\n## [0.13.0]\n\n### Breaking\n\n- old news\n"
        }
    }), 1);
});

test("a derived identifier re-derived under a new spelling is breaking", () => {
    // The case the axis exists for, and it reaches the check as a REMOVAL: the
    // old name is gone from the file, and every database in the field still
    // carries it.
    assert.equal(run({
        version: "0.13.1",
        now: { [DERIVED_NAMES]: "posts_pkey\nposts_authorId_fkey\n" }
    }), 1);
});

test("a derived identifier disappearing is breaking", () => {
    assert.equal(run({
        version: "0.13.1",
        now: { [DERIVED_NAMES]: "posts_pkey\n" }
    }), 1);
});

test("a NEW derived identifier is not breaking", () => {
    // A name no release has emitted cannot be carried by any database, so it
    // disagrees with nothing. This axis used to compare the file byte-for-byte
    // and fail here, which forced a purely additive release to be cut as a minor
    // AND to carry a `### Breaking` section describing a break that did not
    // exist — 0.17.2 hit exactly that, on one added line for `extension vector`.
    assert.equal(run({
        version: "0.13.1",
        now: { [DERIVED_NAMES]: "posts_pkey\nposts_author_id_fkey\nposts_slug_key\n" }
    }), 0);
});

test("a derived identifier that changes producers is breaking", () => {
    // Same name, emitted by a different path: a database provisioned by boot no
    // longer matches one provisioned by push.
    assert.equal(run({
        version: "0.13.1",
        before: { [DERIVED_NAMES]: "posts_pkey [boot,push]\n" },
        now: { [DERIVED_NAMES]: "posts_pkey [push]\n" }
    }), 1);
});

test("either contract constant moving is breaking", () => {
    assert.equal(run({
        version: "0.13.1",
        now: { [MANIFEST]: MANIFEST_TEXT.replace("BUNDLE_FORMAT_VERSION = 2", "BUNDLE_FORMAT_VERSION = 3") }
    }), 1);
});

test("a missing artifact at the previous tag stops the release", () => {
    const messages = [];
    const { log, error } = console;
    console.log = console.error = (...args) => messages.push(args.join(" "));
    let code;
    try {
        code = checkReleaseBump({
            version: "0.13.1",
            from: "v0.13.0",
            readAtTag: () => null,
            readNow: () => "whatever",
            // Not this test's subject, and the real templates would be read.
            templatePins: () => 0
        });
    } finally {
        console.log = log;
        console.error = error;
    }
    // Reported AND fatal. It used to be reported and pass, which reads in a log
    // as "· unguarded" followed by "✓ Nothing breaking" — a blind axis and a
    // clean one, indistinguishable. For 0.17.0 `server.api.txt` had moved
    // `api-surface/` → `contracts/`, so that axis compared nothing while the
    // release removed two members of `CorabaseBackendConfig`.
    assert.equal(code, 1);
    for (const file of [SURFACE, DERIVED_NAMES, MANIFEST]) {
        assert.match(messages.join("\n"), new RegExp(`${file.replace(/[.\/]/g, "\\$&")}.*unguarded`));
    }
});

test("--allow-unguarded is how someone says they checked it another way", () => {
    const { log, error } = console;
    console.log = console.error = () => {};
    try {
        assert.equal(checkReleaseBump({
            version: "0.13.1",
            from: "v0.13.0",
            allowUnguarded: true,
            readAtTag: () => null,
            readNow: () => "whatever",
            // Not this test's subject, and the real templates would be read.
            templatePins: () => 0
        }), 0);
    } finally {
        console.log = log;
        console.error = error;
    }
});

test("a template naming something the release does not publish stops it", () => {
    // Not a `break`: a break can ship deliberately as a minor with a note, and
    // there is no deliberate version of publishing a scaffold that cannot boot.
    // So neither the level nor the changelog can talk it round.
    assert.equal(run({ version: "0.13.1", now: {}, pins: 1 }), 1);
    assert.equal(run({
        version: "0.14.0",
        now: {},
        before: { [CHANGELOG]: "# Changelog\n\n## [Unreleased]\n\n### Breaking\n\n- a break\n" },
        pins: 1
    }), 1);
});

const PKG = "packages/client/package.json";
const NEW_PKG = "packages/brand-new/package.json";
const manifest = floor => JSON.stringify({ name: "@corabase/x", engines: { node: floor } });
const BREAKING_NOTE = "# Changelog\n\n## [Unreleased]\n\n### Breaking\n\n- a break\n";
const FLOOR_NOTE =
    "# Changelog\n\n## [Unreleased]\n\n### Breaking\n\n"
    + "- **The Node floor is `>=22.22.0`.** From `.nvmrc`, on every published package.\n";

test("a Node floor that moved is a break, so a patch cannot carry it", () => {
    // `engines` has no committed contract behind it — nothing generates it and
    // nothing diffed it — which is how 21 packages went `>=20` → `>=22.22.0` in
    // one commit with no release note. pnpm answers a mismatch with a warning,
    // so nothing downstream fails at install either.
    assert.equal(run({
        version: "0.13.1",
        before: { [PKG]: manifest(">=20") },
        now: { [PKG]: manifest(">=22.22.0"), [CHANGELOG]: FLOOR_NOTE },
        manifests: () => [PKG]
    }), 1);
});

test("a moved floor needs a release note that names it", () => {
    const asMinor = changelog => run({
        version: "0.14.0",
        before: { [PKG]: manifest(">=20"), [CHANGELOG]: BREAKING_NOTE },
        now: { [PKG]: manifest(">=22.22.0"), [CHANGELOG]: changelog },
        manifests: () => [PKG]
    });
    // A `### Breaking` heading about something else is not a note about this.
    assert.equal(asMinor(BREAKING_NOTE), 1);
    assert.equal(asMinor(FLOOR_NOTE), 0);
});

test("a package that did not exist at the tag has no floor to have moved", () => {
    assert.equal(run({
        version: "0.13.1",
        now: { [NEW_PKG]: manifest(">=22.22.0") },
        manifests: () => [NEW_PKG]
    }), 0);
});

test("an unchanged floor is not a break", () => {
    assert.equal(run({
        version: "0.13.1",
        before: { [PKG]: manifest(">=20") },
        now: { [PKG]: manifest(">=20") },
        manifests: () => [PKG]
    }), 0);
});

test("the engines readers read what a manifest and a note actually look like", () => {
    assert.equal(enginesNode(manifest(">=22.22.0")), ">=22.22.0");
    assert.equal(enginesNode(JSON.stringify({ name: "x" })), null);   // cli@0.17.3 declared none
    assert.equal(enginesNode("not json"), null);
    assert.equal(enginesNode(null), null);

    assert.equal(mentionsEngines("- the `engines` field moved"), true);
    assert.equal(mentionsEngines("- needs Node 22.22.0"), true);
    assert.equal(mentionsEngines("- the floor is >=22.22.0", ">=22.22.0"), true);
    assert.equal(mentionsEngines("- a bundle vendored its own node_modules"), false);
    assert.equal(mentionsEngines(null), false);
});

test("the check refuses to run without a version or a tag", () => {
    const { error } = console;
    console.error = () => {};
    try {
        assert.equal(checkReleaseBump({ version: "not-a-version", from: "v0.13.0" }), 2);
        assert.equal(checkReleaseBump({ version: "0.13.1", from: null }), 2);
    } finally {
        console.error = error;
    }
});

test("the changelog and manifest parsers read the real files' shapes", () => {
    assert.equal(unreleasedSection("# C\n\n## [Unreleased]\n\n### Added\n\n- x\n\n## [0.13.0] - 2026-01-01\n\n- y\n").includes("0.13.0"), false);
    assert.equal(unreleasedSection("# C\n\n## [0.13.0]\n\n- y\n"), null);
    assert.deepEqual(contractConstants(MANIFEST_TEXT), { BUNDLE_FORMAT_VERSION: "2", RUNTIME_CONTRACT_VERSION: "1" });
    assert.equal(contractConstants(null), null);
});

test("a CLI flag that went away cannot ship as a patch", () => {
    assert.equal(run({
        version: "0.13.1",
        now: { [CLI_SURFACE]: CLI_BEFORE.replace("cora db push --yes boolean", "") }
    }), 1);
});

test("a flag whose type changed reads as the old line going missing", () => {
    assert.deepEqual(
        removedCliLines(CLI_BEFORE, CLI_BEFORE.replace("--yes boolean", "--yes string")),
        ["flags: cora db push --yes boolean"]
    );
});

test("an added command or exit code is not breaking", () => {
    assert.equal(run({
        version: "0.13.1",
        now: { [CLI_SURFACE]: `${CLI_BEFORE}\n2 usage` }
    }), 0);
});

test("the same line under another section is a different line", () => {
    const moved = CLI_BEFORE.replace("## exit codes\n1 failure", "## exit codes\n\n## json error codes\n1 failure");
    assert.deepEqual(removedCliLines(CLI_BEFORE, moved), ["exit codes: 1 failure"]);
});

test("a surface first recorded for 0.44.0 is new to an older release, and unguarded from there on", () => {
    const responses = "contracts/surfaces/responses.txt";
    const messages = [];
    const { log, error } = console;
    console.log = console.error = message => messages.push(message);
    const release = (from, version) => checkReleaseBump({
        version,
        from,
        // Every baseline is at the tag but this one, as at v0.43.0.
        readAtTag: file => file === responses ? null : file === MANIFEST ? MANIFEST_TEXT : "",
        readNow: file => file === MANIFEST ? MANIFEST_TEXT : "",
        templatePins: () => 0,
        manifests: () => []
    });
    try {
        assert.equal(release("v0.43.0", "0.43.1"), 0);
        assert.match(messages.join("\n"), /responses\.txt is first recorded for 0\.44\.0/);
        messages.length = 0;
        // A tag that should have it and does not is a baseline that was lost.
        for (const [from, version] of [["v0.44.0", "0.44.1"], ["v1.0.0", "1.0.1"]]) assert.equal(release(from, version), 1, from);
        assert.match(messages.join("\n"), /responses\.txt did not exist at v0\.44\.0/);
    } finally {
        console.log = log;
        console.error = error;
    }
});

test("a name that left any other generated surface cannot ship as a patch", () => {
    for (const [file] of OTHER_SURFACES) {
        assert.equal(run({ version: "0.13.1", now: { [file]: "## names\nkept\n" } }), 1, file);
        assert.equal(run({ version: "0.13.1", now: { [file]: "## names\nkept\nold\nnew\n" } }), 0, file);
    }
});

test("a member gained on an admin export is not the export lost, and one that goes is a break", () => {
    const exports = members => ({ [EXPORTS_SURFACE]: `## @corabase/app\ninterface Translations { ${members} }\n` });
    const release = members => run({ version: "0.13.1", before: exports("save, undo"), now: exports(members) });
    assert.equal(release("save, saved_app_left, undo"), 0);
    assert.equal(release("save"), 1);
});

test("a baseline from 0.39 on is compared as written, old scope names included", () => {
    const { log, error } = console;
    console.log = console.error = () => {};
    const surface = "## @corabase/types\nconst MODULE_ALIASES { @rebasepro/app }\n";
    const release = (from, before, now) => checkReleaseBump({
        version: "0.44.0",
        from,
        readAtTag: file => file === SURFACE ? before : file === MANIFEST ? MANIFEST_TEXT : "## names\nkept\n",
        readNow: file => file === SURFACE ? now : file === MANIFEST ? MANIFEST_TEXT : "## names\nkept\n",
        templatePins: () => 0,
        manifests: () => []
    });
    try {
        assert.equal(release("v0.43.0", surface, surface), 0);
        assert.equal(release("v0.43.0", surface, "## @corabase/types\n"), 1);
        // Before the rename the packages themselves had the old scope.
        assert.equal(release("v0.38.0", "## @rebasepro/types\nconst KEPT\n", "## @corabase/types\nconst KEPT\n"), 0);
    } finally {
        console.log = log;
        console.error = error;
    }
});
