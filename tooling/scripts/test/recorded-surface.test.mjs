/**
 * Tests for `recorded-surface.mjs`: the shape it writes for a body, and what
 * the three recorded baselines refuse. The recording itself is three tests in
 * the packages (`pnpm check:surfaces:recorded`); here the bodies are given.
 *
 * Run: node --test tooling/scripts/test/
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { bodyShape, checkRecorded, NOTES, RECORDED_SURFACES, recordedFile, sectionsOf } from "../recorded-surface.mjs";

// ── the shape of a body ────────────────────────────────────────────────────

test("a body is its key paths and types, and never its values", () => {
    assert.deepEqual(bodyShape({ data: [{ id: 7, name: "Ada" }], meta: { total: 1, next: null } }), [
        "(body) object", "data array", "data[] object", "data[].id number", "data[].name string",
        "meta object", "meta.total number", "meta.next null"
    ]);
    assert.deepEqual(bodyShape(3), ["(body) number"]);
    assert.deepEqual(bodyShape([]), ["(body) array"]);
});

test("the items of an array are one shape: a key some lack is marked, a type that varies is a union", () => {
    assert.deepEqual(bodyShape([{ a: 1, b: "x" }, { a: null }]), ["(body) array", "[] object", "[].a null|number", "[].b? string"]);
});

test("keys the data chooses are one key, and an opaque value is a type alone", () => {
    const body = { roles: { admin: { name: "A" }, support: { name: "B" } }, row: { anything: 1 } };
    assert.deepEqual(bodyShape(body, { maps: ["roles"], opaque: ["row"] }), [
        "(body) object", "roles object", "roles.<key> object", "roles.<key>.name string", "row object"
    ]);
});

test("a line both callers get is written once, and one only one gets names it", () => {
    const [section] = sectionsOf([
        { section: "storage", subject: "GET /list 200", caller: "below 0.43", body: { data: {}, old: "x" } },
        { section: "storage", subject: "GET /list 200", caller: "0.43 and later", body: { data: {}, meta: {} } }
    ]);
    assert.deepEqual(section.lines, [
        "GET /list 200 (body) object", "GET /list 200 data object",
        "GET /list 200 [below 0.43] old string", "GET /list 200 [0.43 and later] meta object"
    ]);
});

test("one subject recorded twice is refused, not merged", () => {
    const seen = { section: "s", subject: "GET /a 200", body: {} };
    assert.throws(() => sectionsOf([seen, seen]), /recorded twice/);
});

// ── the verdict ────────────────────────────────────────────────────────────

const USER = { section: "auth", subject: "GET /api/auth/me 200", body: { user: { uid: "u", email: "e" } } };
const COLUMN = { section: "jobs", subject: "jobs.payload jsonb not null" };

/** A checkout with the baseline `recorded` banks, and the check of `now` against it. */
function check(name, recorded, now, mode = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "recorded-surface-"));
    const quiet = { write: false, strict: false, ci: false, root };
    try {
        fs.mkdirSync(path.join(root, path.dirname(recordedFile(name))), { recursive: true });
        if (recorded) checkRecorded(name, recorded, { ...quiet, write: true });
        const before = recorded && fs.readFileSync(path.join(root, recordedFile(name)), "utf8");
        const verdict = checkRecorded(name, now, { ...quiet, ...mode });
        const file = path.join(root, recordedFile(name));
        return { ...verdict, before, after: fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null };
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
}

test("what was recorded passes", () => {
    assert.equal(check("responses", [USER], [USER]).ok, true);
});

test("a key that went fails, and the message names the key and the remedy", () => {
    const { ok, message } = check("responses", [USER], [{ ...USER, body: { user: { uid: "u" } } }]);
    assert.equal(ok, false);
    assert.match(message, /- auth: GET \/api\/auth\/me 200 user\.email string {3}\(gone\)/);
    assert.match(message, /wire-shapes\.ts/);
    assert.match(message, /pnpm write:surfaces:recorded/);
});

test("a key that changed type fails, and the message says to what", () => {
    const { ok, message } = check("responses", [USER], [{ ...USER, body: { user: { uid: 1, email: "e" } } }]);
    assert.equal(ok, false);
    assert.match(message, /user\.uid string {3}\(now: number\)/);
});

test("a key that is only new passes and is not written; --strict refuses it", () => {
    const more = [{ ...USER, body: { user: { uid: "u", email: "e", phone: "p" } } }];
    const quiet = check("responses", [USER], more);
    assert.equal(quiet.ok, true);
    assert.match(quiet.message, /user\.phone string/);
    assert.equal(quiet.after, quiet.before);
    assert.match(check("responses", [USER], more, { ci: true }).message, /::warning file=contracts\/surfaces\/responses\.txt/);
    const strict = check("responses", [USER], more, { strict: true });
    assert.equal(strict.ok, false);
    assert.doesNotMatch(strict.message, /breaking/);
});

test("a missing baseline fails, and so does a test that saw nothing", () => {
    const missing = check("responses", null, [USER]);
    assert.equal(missing.ok, false);
    assert.match(missing.message, /is missing or empty, so nothing holds this surface/);
    assert.equal(missing.after, null);
    assert.equal(check("responses", [USER], []).ok, false);
});

test("an emptied baseline fails like a missing one", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "recorded-surface-"));
    try {
        fs.mkdirSync(path.join(root, path.dirname(recordedFile("responses"))), { recursive: true });
        fs.writeFileSync(path.join(root, recordedFile("responses")), "# only a header\n");
        assert.equal(checkRecorded("responses", [USER], { write: false, strict: false, ci: false, root }).ok, false);
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test("a renamed or retyped cora column fails for the older server that reads it, not as a promise", () => {
    const renamed = check("cora-tables", [COLUMN], [{ section: "jobs", subject: "jobs.body jsonb not null" }]);
    assert.equal(renamed.ok, false);
    assert.match(renamed.message, /A running older server still reads this column/);
    assert.match(renamed.message, /jobs\.payload jsonb not null {3}\(gone\)/);
    const retyped = check("cora-tables", [COLUMN], [{ section: "jobs", subject: "jobs.payload text null" }]);
    assert.match(retyped.message, /\(now: text null\)/);
});

test("a note is a comment in the file, and compared with nothing", () => {
    const note = { section: NOTES, subject: "cora storage move — not recorded: needs two sources" };
    const { ok, before } = check("cli-json", [USER, note], [USER]);
    assert.equal(ok, true);
    assert.match(before, /^# cora storage move — not recorded/m);
});

test("every recorded surface is committed", () => {
    for (const name of Object.keys(RECORDED_SURFACES)) {
        assert.ok(fs.existsSync(path.resolve(import.meta.dirname, "../../..", recordedFile(name))), recordedFile(name));
    }
});
