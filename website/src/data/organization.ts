/**
 * The Organization node of the site's JSON-LD, the one thing that tells a search
 * engine which "Corabase" a page is about. Marketing pages carry it in
 * `Layout.astro`'s graph and docs pages in `components/starlight/Head.astro`;
 * before 2026-12-21 the docs, most of the site's indexed pages, carried none.
 *
 * The name needs the help. On 2026-12-21 Google read "corabase mcp" as CoreBase's
 * CoreMCP and put three MCP directories listing `@corabase/mcp` above any page of
 * ours. `sameAs` is how the brand, the GitHub organization and the npm scope
 * become one entity.
 *
 * Only profiles that are actually ours, each opened before it was added.
 * `x.com/rebaseco` 404s, `@corabase` on X belongs to an unrelated account, and
 * the LinkedIn company page once named here was a different company called
 * Corabase.
 */
export const ORGANIZATION_ID = "https://corabase.dev/#organization";

export const organizationSchema = {
    "@type": "Organization",
    "@id": ORGANIZATION_ID,
    name: "Corabase",
    url: "https://corabase.dev",
    logo: {
        "@type": "ImageObject",
        url: "https://corabase.dev/img/logo_small.png",
        width: 512,
        height: 512,
    },
    sameAs: [
        "https://github.com/corabase",
        "https://github.com/corabase/corabase",
        "https://www.npmjs.com/org/corabase",
    ],
};
