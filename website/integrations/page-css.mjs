// @ts-check
/**
 * Each built page carries the CSS its own markup uses, and loads the shared
 * stylesheets without waiting for them.
 *
 * The site's stylesheets are shared files under /_astro/ (cached for a year,
 * see `build.inlineStylesheets` in astro.config.mjs). Linked plainly, they
 * block the first paint: Lighthouse measured mobile LCP on the home page at
 * 1.95s against 1.34s when the whole stylesheet was pasted into every page.
 * Pasting it in was worse everywhere else: 338KB of CSS on a marketing page,
 * 607KB on a docs page, in each of 1,818 pages, with no cache between them.
 *
 * So after the build, every page gets an inline <style> holding only the
 * rules that match its own HTML (21KB gzipped on the home page, out of 45KB
 * for the whole sheet), and its /_astro/ stylesheet links turn non-blocking
 * (`media="print"` swapped to `all` on load, with a <noscript> fallback). The
 * full files still load and stay cached for the next page.
 *
 * Only /_astro/ stylesheets linked without a `media` attribute are compiled.
 * A link with no compiled sheet is left exactly as it is, which keeps
 * Starlight's `print` sheet and the already non-blocking
 * `/styles/fonts-mono.css` untouched.
 *
 * Some selectors are always inlined (`ALWAYS`):
 * - markup a script changes before the full stylesheet arrives, which the scan
 *   of the built HTML cannot see: the theme (`data-theme` and `.dark`, set from
 *   the visitor's preference by an inline script before first paint), the
 *   cookie banner hidden for returning visitors, and the scroll-in reveal;
 * - any selector that opens with `:is(`, `:where(`, `:not(` or `:has(`.
 *   beasties 0.5.7 drops those even when they match: `:is(h1,h2,h3).text-xl`
 *   (the 600 heading weight), `:is(.island-dark,.ground-chroma)` (the dark
 *   panels' colour tokens) and Tailwind's `:where(.space-y-4>:not(:last-child))`
 *   all went missing. They are 8KB of global.css, so they ride along whole.
 *
 * `website/scripts/check_page_css.mjs` is the check: every page, rendered with
 * only its inlined CSS, must look as it does with the full stylesheets.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { compileSheet } from "beasties/compiler";
import { createProcessor } from "beasties/runtime";

/** Selectors inlined whatever the page holds: see "Some selectors are always inlined" above. */
const ALWAYS = [/data-theme/, /\.dark\b/, /\.in-view\b/, /banner-dismissed/, /data-scrolled/, /^\s*:(?:is|where|not|has)\(/];

/** @param {string} dir @returns {Generator<string>} */
function* htmlFiles(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const file = path.join(dir, entry.name);
        if (entry.isDirectory()) yield* htmlFiles(file);
        else if (entry.name.endsWith(".html")) yield file;
    }
}

const LINK = /<link\b[^>]*\brel=["']?stylesheet["']?[^>]*>/gi;

/**
 * The /_astro/ stylesheets that some page links render-blocking (no `media`).
 * @param {string[]} files
 */
function blockingSheets(files) {
    const hrefs = new Set();
    for (const file of files) {
        for (const tag of fs.readFileSync(file, "utf8").match(LINK) ?? []) {
            if (/\bmedia=/i.test(tag)) continue;
            const href = tag.match(/\bhref=["']?(\/_astro\/[^"' >]+\.css)/i)?.[1];
            if (href) hrefs.add(href);
        }
    }
    return [...hrefs];
}

/**
 * Inline each page's own CSS and make its /_astro/ stylesheet links non-blocking.
 * @param {string} distDir
 * @returns {{ pages: number, sheets: number, addedBytes: number }}
 */
export function inlinePageCss(distDir) {
    const files = [...htmlFiles(distDir)];
    const hrefs = blockingSheets(files);
    const plans = hrefs.map((href) => {
        const sheet = compileSheet(fs.readFileSync(path.join(distDir, href), "utf8"), {
            href,
            allowRules: ALWAYS,
            // Token presence rather than structural matching: a selector is kept
            // when its parts all occur in the page, even if not in that exact
            // arrangement. Over-inlining costs a few bytes; under-inlining
            // would paint a page unstyled until the full sheet arrives.
            exact: false
        });
        // Every @font-face is inlined. Beasties keeps a face only when the
        // critical CSS names its family, and the marketing pages name theirs
        // through variables (`font-family: var(--font-headers)`), so all nine
        // Inter and Instrument Sans faces were dropped and the home headline
        // first painted in the fallback face, a line taller. The faces are a
        // few hundred bytes each, and a browser downloads only the
        // `unicode-range` subsets the page's text uses.
        sheet.rules = sheet.rules.map((rule) => (rule.fontFace && rule.css ? { css: rule.css, wrap: rule.wrap, always: true } : rule));
        return sheet;
    });
    const { process } = createProcessor(plans, { preload: "media", noscriptFallback: true, cache: false });
    let pages = 0, addedBytes = 0;
    for (const file of files) {
        const html = fs.readFileSync(file, "utf8");
        const out = process(html);
        if (out === html) continue;
        fs.writeFileSync(file, out);
        pages++;
        addedBytes += out.length - html.length;
    }
    return { pages, sheets: hrefs.length, addedBytes };
}

/** @returns {import("astro").AstroIntegration} */
export default function pageCss() {
    return {
        name: "corabase:page-css",
        hooks: {
            "astro:build:done": ({ dir, logger }) => {
                const started = Date.now();
                const { pages, sheets, addedBytes } = inlinePageCss(fileURLToPath(dir));
                logger.info(`inlined each page's own CSS from ${sheets} stylesheets into ${pages} pages (+${(addedBytes / 1048576).toFixed(1)}MB) in ${((Date.now() - started) / 1000).toFixed(1)}s`);
            }
        }
    };
}
