// @ts-check
/**
 * Markdown and MDX links to a site page name its slashed form.
 *
 * Every page is served as a directory, so the host answers `/docs/cli` with a
 * 301 to `/docs/cli/`, and the sitemap and the canonicals name the slashed URL.
 * The docs are mirrored from the repository, where `](/docs/cli)` is the
 * natural way to write a link, so they are fixed here at build time rather
 * than in 1,200 source files. Components get the same treatment from
 * `translatePath` (`withTrailingSlash` in src/i18n/trailing-slash.ts); `check_site.mjs`
 * reports any link either one misses as `unslashed-link`.
 */
import { withTrailingSlash } from "../src/i18n/trailing-slash.ts";

const SITE = "https://corabase.dev";

/** @param {any} node */
function walk(node) {
    if (node.type === "element" && node.tagName === "a" && typeof node.properties?.href === "string") {
        const href = node.properties.href;
        // The changelog and some docs link the site absolutely.
        node.properties.href = href.startsWith(SITE + "/")
            ? SITE + withTrailingSlash(href.slice(SITE.length))
            : withTrailingSlash(href);
    }
    if (Array.isArray(node.children)) for (const child of node.children) walk(child);
}

export default function rehypeTrailingSlash() {
    /** @param {any} tree */
    return (tree) => walk(tree);
}
