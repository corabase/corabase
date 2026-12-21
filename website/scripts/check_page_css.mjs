/**
 * Each page must look the same painted from its inlined CSS alone as it does
 * once the full stylesheets have loaded.
 *
 * `integrations/page-css.mjs` inlines into every built page the rules its
 * markup uses and makes the /_astro/ stylesheets non-blocking. A rule the
 * inliner misses is invisible on a fast connection and a flash of wrong styling
 * on a slow one, so nothing short of rendering finds it: the first version lost
 * every Inter and Instrument Sans face (the home headline painted a line
 * taller), the 600 heading weight and the dark panels' colours.
 *
 * For each page and theme this renders `dist/` twice in Chromium: once with
 * every /_astro/*.css request blocked, once with the stylesheets loaded, and
 * compares the computed style of every element. Run it after `astro build`:
 *
 *     node scripts/check_page_css.mjs             # the pages below
 *     node scripts/check_page_css.mjs /cli/ /sdk/  # these
 *
 * Only elements the HTML parser created are compared. What a script renders
 * later (client-only islands, Pagefind's search form) is not in the HTML, so
 * the full stylesheet styles it, and that loads in parallel.
 * It uses Playwright's Chromium, or the installed Chrome when that is missing
 * (PLAYWRIGHT_CHANNEL=chrome forces it).
 */
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { chromium } from "@playwright/test";

const DIST = path.resolve("dist");
if (!fs.existsSync(DIST)) {
    console.error("dist/ not found — run `pnpm build` first.");
    process.exit(2);
}

/** One page per layout and section, in both a Latin and a translated locale. */
const DEFAULT_PAGES = [
    "/", "/pricing/", "/developers/", "/product/", "/cloud/", "/security/", "/compare/", "/studio/",
    "/cms/", "/sdk/", "/cli/", "/ai/", "/europe/", "/blog/", "/corabase-vs-supabase/", "/manifesto/",
    "/rls-check/", "/policy/privacy_policy/", "/de/", "/de/pricing/",
    "/docs/", "/docs/getting-started/quickstart/", "/docs/collections/properties/", "/fr/docs/"
];
const pages = process.argv.slice(2).length ? process.argv.slice(2) : DEFAULT_PAGES;

/** Properties that show a missing rule; layout sizes follow from these. */
const PROPS = [
    "display", "position", "visibility", "opacity", "color", "background-color", "background-image",
    "font-family", "font-size", "font-weight", "font-style", "line-height", "letter-spacing", "text-transform",
    "text-align", "text-decoration-line", "white-space", "margin-top", "margin-right", "margin-bottom",
    "margin-left", "padding-top", "padding-right", "padding-bottom", "padding-left", "border-top-width",
    "border-top-color", "border-top-style", "border-radius", "box-shadow", "gap", "flex-direction",
    "justify-content", "align-items", "grid-template-columns", "max-width", "overflow-x", "z-index"
];

const TYPES = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript", ".svg": "image/svg+xml", ".json": "application/json", ".woff2": "font/woff2", ".png": "image/png", ".webp": "image/webp", ".avif": "image/avif", ".jpg": "image/jpeg" };

const server = http.createServer((req, res) => {
    let file = path.join(DIST, decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname));
    if (!file.startsWith(DIST)) return void res.writeHead(403).end();
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, "index.html");
    if (!fs.existsSync(file)) return void res.writeHead(404).end();
    const type = TYPES[path.extname(file)] ?? "application/octet-stream";
    const body = fs.readFileSync(file);
    if (/text|javascript|json|svg/.test(type)) return void res.writeHead(200, { "content-type": type, "content-encoding": "gzip" }).end(zlib.gzipSync(body));
    res.writeHead(200, { "content-type": type }).end(body);
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(undefined)));
const address = server.address();
const origin = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;

// Playwright's own Chromium when it is installed, else the machine's Chrome.
const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || undefined }).catch(() => chromium.launch({ channel: "chrome" }));

/**
 * Computed styles of every element the server sent, in document order.
 * @param {string} route @param {"light" | "dark"} theme @param {boolean} inlineOnly
 */
async function styles(route, theme, inlineOnly) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: theme, reducedMotion: "reduce" });
    // Same A/B arm in both renders, and no reveal animation mid-flight.
    await context.addCookies([{ name: "rb_ab", value: encodeURIComponent(JSON.stringify({ "navigation-structure": "control" })), url: origin }]);
    await context.addInitScript((t) => { try { localStorage.setItem("corabase-theme", t); localStorage.setItem("starlight-theme", t); } catch { /* storage off */ } }, theme);
    // Only elements the HTML parser made are compared: marked when the document
    // turns interactive, before any deferred or module script runs. What a script
    // builds afterwards (Pagefind's search form in the closed search dialog,
    // client-only islands) is styled by the full stylesheet, which loads in
    // parallel.
    await context.addInitScript(() => {
        document.addEventListener("readystatechange", () => {
            if (document.readyState === "interactive") for (const el of document.querySelectorAll("body *")) el.setAttribute("data-page-css-parsed", "");
        });
    });
    // Running animations would be caught at different frames in the two renders.
    await context.addInitScript(() => {
        const freeze = () => document.head?.insertAdjacentHTML("beforeend", "<style>*,*::before,*::after{animation:none!important;transition:none!important}</style>");
        if (document.head) freeze(); else document.addEventListener("DOMContentLoaded", freeze, { once: true });
    });
    if (inlineOnly) await context.route(/\/_astro\/[^?]*\.css(\?|$)/, (r) => r.abort());
    const page = await context.newPage();
    await page.goto(origin + route, { waitUntil: "load" });
    if (!inlineOnly) await page.waitForFunction(() => [...document.querySelectorAll('link[rel="stylesheet"]')].every((l) => l.getAttribute("media") !== "print" || !l.hasAttribute("onload")));
    await page.evaluate(() => document.fonts.ready);
    // A missing @font-face leaves `font-family` unchanged, so compare the faces that loaded.
    const fonts = await page.evaluate(() => [...new Set([...document.fonts].filter((f) => f.status === "loaded").map((f) => `${f.family} ${f.weight}`))].sort().join(", "));
    const elements = await page.evaluate((props) => {
        const skip = (el) => !el.hasAttribute("data-page-css-parsed") || el.closest('astro-island[client="only"], canvas, svg');
        const islands = [...document.querySelectorAll("astro-island")];
        return [...document.querySelectorAll("body *")].map((el) => {
            if (skip(el)) return null;
            const cs = getComputedStyle(el);
            const label = el.tagName.toLowerCase() + (typeof el.className === "string" && el.className.trim() ? "." + el.className.trim().split(/\s+/).slice(0, 5).join(".") : "");
            // Which hydrated island an element belongs to (-1: static markup). An
            // island can render a different number of elements on two loads.
            const island = islands.indexOf(el.parentElement?.closest("astro-island") ?? el.closest("astro-island"));
            return { label, island, classes: typeof el.className === "string" ? el.className : "", values: props.map((p) => cs.getPropertyValue(p)) };
        });
    }, PROPS);
    await context.close();
    return { fonts, elements };
}

/**
 * The differences between one full render and one inline-only render of a
 * page, each with a key that names it independently of the run.
 * @param {string} route @param {"light" | "dark"} theme
 * @returns {Promise<{ found: Map<string, string>, regrouped: number }>}
 */
async function compare(route, theme) {
    const found = new Map();
    const [full, inline] = [await styles(route, theme, false), await styles(route, theme, true)];
    if (full.fonts !== inline.fonts) {
        found.set(`fonts:${full.fonts}|${inline.fonts}`, `fonts loaded with the stylesheets: ${full.fonts}; without: ${inline.fonts || "none"}`);
    }
    /** Elements grouped by island, compared position by position within a group of equal size. */
    const group = (list) => list.reduce((m, el) => (el ? m.set(el.island, [...(m.get(el.island) ?? []), el]) : m), new Map());
    const [fullGroups, inlineGroups] = [group(full.elements), group(inline.elements)];
    let regrouped = 0;
    const pairs = [];
    for (const [island, a] of fullGroups) {
        const b = inlineGroups.get(island) ?? [];
        if (a.length === b.length) a.forEach((el, i) => pairs.push([el, b[i]]));
        else if (island === -1) found.set(`count:${a.length}|${b.length}`, `${a.length} static elements with the stylesheets, ${b.length} without`);
        else regrouped++;
    }
    pairs.forEach(([a, b]) => {
        if (!a || !b || a.classes !== b.classes) return; // island-rendered, or a script changed its classes
        const props = PROPS.filter((_, j) => a.values[j] !== b.values[j]);
        if (!props.length) return;
        const key = a.label + props.map((p) => `${p}:${a.values[PROPS.indexOf(p)]}>${b.values[PROPS.indexOf(p)]}`).join();
        if (found.has(key)) return;
        found.set(key, `    ${a.label.slice(0, 100)}\n      ${props.map((p) => `${p}: ${a.values[PROPS.indexOf(p)]} → ${b.values[PROPS.indexOf(p)]}`).join(" | ").slice(0, 400)}`);
    });
    return { found, regrouped };
}

/**
 * A page is rendered again when it differs, and only what differs on every
 * attempt fails it. A rule the inliner missed is missing on every load; what a
 * hydrated island shows depends on when it is read (the live demos inside the
 * /cms/ carousel move on their own), and on 2026-12-17 one such read failed
 * `/cms/` once in three runs with nothing missing.
 */
const ATTEMPTS = 3;

let failures = 0;
for (const route of pages) {
    for (const theme of /** @type {const} */ (["light", "dark"])) {
        let { found: persistent, regrouped } = await compare(route, theme);
        let attempts = 1;
        while (persistent.size && attempts < ATTEMPTS) {
            const again = await compare(route, theme);
            attempts++;
            persistent = new Map([...persistent].filter(([key]) => again.found.has(key)));
            regrouped = Math.max(regrouped, again.regrouped);
        }
        if (persistent.size) {
            failures++;
            console.log(`✗ ${route} (${theme}): ${persistent.size} difference(s) from the inlined CSS alone, on all ${attempts} renders`);
            console.log([...persistent.values()].slice(0, 12).join("\n"));
        } else {
            const notes = [
                regrouped ? `${regrouped} islands rendered differently on the two loads, not compared` : "",
                attempts > 1 ? `a difference on render 1 did not repeat in ${attempts - 1} more` : ""
            ].filter(Boolean);
            console.log(`✓ ${route} (${theme})${notes.length ? ` (${notes.join("; ")})` : ""}`);
        }
    }
}
await browser.close();
server.close();
console.log(failures ? `\n${failures} page renders differ without the stylesheets.` : `\nEvery page paints the same from its inlined CSS (${pages.length} pages, light and dark).`);
process.exit(failures ? 1 : 0);
