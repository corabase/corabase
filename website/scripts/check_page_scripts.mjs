/**
 * Source gate: a component's script works on every visit to its page.
 *
 * The marketing site navigates with Astro's ClientRouter: a link swaps the page
 * into the same document, and a bundled <script> runs once per session. A script
 * that looks its elements up at the top level therefore binds the first page's
 * and nothing after it. On 2026-12-24 that was live in two places nobody saw,
 * because each works on a fresh load:
 *
 * - the "Request access" form in the footer, after any click on the site,
 *   reloaded the page with the address in the URL and signed nobody up;
 * - the price calculator, on a second visit to /pricing, kept the default price
 *   whatever was chosen.
 *
 * So a bundled script that reads the document must also listen for
 * `astro:page-load` (or `astro:after-swap`), or be a custom element (the browser
 * upgrades each new one).
 *
 * Run: `node scripts/check_page_scripts.mjs` (pnpm check:page-scripts). No build
 * needed.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

/* `/pitch` is one page with a shell of its own, and Starlight's docs have no ClientRouter. */
const EXEMPT = /\/(?:pitch|starlight)\//;

const readsDocument = /\bdocument\.(?:getElementById|querySelector(?:All)?)\(/;
const survivesNavigation = /astro:(?:page-load|after-swap)|customElements\.define/;

/** The bundled scripts of an .astro file: no `is:inline`, no `src`, not JSON. */
const bundledScripts = (source) =>
    [...source.replace(/<script\s[^>]*\/>/g, "").matchAll(/<script(\s[^>]*)?>([\s\S]*?)<\/script>/g)]
        .filter(([, attrs = ""]) => !/is:inline|src=|application\/|set:html/.test(attrs))
        .map(([, , body]) => body);

const broken = (source) => bundledScripts(source).some((body) => readsDocument.test(body) && !survivesNavigation.test(body));

/* Self-test: the two shapes above, so a gate that stopped matching says so. */
{
    const cases = [
        [`<script>const f = document.getElementById("x");</script>`, true],
        [`<script>document.addEventListener("astro:page-load", () => document.getElementById("x"));</script>`, false],
        [`<script is:inline>document.getElementById("x")</script>`, false],
        [`<script type="application/json" id="x" set:html={json} /><p/><script>document.querySelector("x")</script>`, true]
    ];
    for (const [source, want] of cases) {
        if (broken(source) !== want) {
            console.error(`check_page_scripts self-test failed: ${source}`);
            process.exit(2);
        }
    }
}

const failures = [];
let read = 0;
(function walk(dir) {
    for (const entry of readdirSync(dir)) {
        const path = join(dir, entry);
        if (statSync(path).isDirectory()) walk(path);
        else if (path.endsWith(".astro") && !EXEMPT.test(path)) {
            read++;
            if (broken(readFileSync(path, "utf8"))) failures.push(path);
        }
    }
})("src");

for (const path of failures) {
    console.error(`${path}: a bundled <script> reads the document once and never again; listen for astro:page-load`);
}
if (failures.length) process.exit(1);
console.log(`check_page_scripts: ${read} components, every script survives a client-side navigation`);
