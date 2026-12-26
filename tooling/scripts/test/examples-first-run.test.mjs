/**
 * What the examples show someone who has just cloned the repository.
 *
 * Two of them read a Firebase project from `.env`, and without one failed deep
 * inside the SDK; the SDK demo's fonts never loaded and one wide row pushed its
 * buttons off the screen. None of it fails a build.
 *
 * Run: node --test tooling/scripts/test/
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const EXAMPLES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "examples");
const read = file => readFileSync(path.join(EXAMPLES, file), "utf8");
const rule = (css, selector) => css.slice(css.indexOf(`\n${selector} {`)).split("}")[0];

test("the firebase example says it has no project instead of starting without one", () => {
    assert.match(read("firebase/src/App.tsx"), /if \(!firebaseConfigured\)/);
});

test("the firebase example has one template of its .env, the one its README names", () => {
    assert.ok(existsSync(path.join(EXAMPLES, "firebase/.env.example")));
    assert.ok(!existsSync(path.join(EXAMPLES, "firebase/.env.template")));
});

test("the sdk demo imports its fonts before any rule, where CSS allows it", () => {
    const css = read("sdk-demo/src/index.css").replace(/\/\*[\s\S]*?\*\//g, "").trim();
    assert.ok(css.startsWith("@import"), "an @import after a rule is ignored");
    assert.equal(css.split("@import").length, 2);
});

test("a wide row in the sdk demo scrolls in its table", () => {
    const css = read("sdk-demo/src/index.css");
    assert.match(rule(css, ".main-content"), /min-width: 0/);
    assert.match(rule(css, ".table-container"), /overflow-x: auto/);
});

test("the sdk demo's README names the button as the page does", () => {
    const page = read("sdk-demo/src/App.tsx");
    const [, button] = /switch to \*\*(.+?)\*\*/.exec(read("sdk-demo/README.md")) ?? [];
    assert.ok(button && page.includes(button), `no "${button}" on the page`);
});
