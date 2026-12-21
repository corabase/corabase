/**
 * A site path in the form the host serves it: every page is a directory
 * (`/pricing/index.html`), so Firebase answers `/pricing` with a 301 to
 * `/pricing/`, and the sitemap and every canonical name the slash form. A link
 * to the bare form costs a redirect hop and showed Google two URLs for one page
 * (2026-12-20 Search Console: `/corabase-vs-supabase` at position 3.9,
 * `/corabase-vs-supabase/` at 42.5). Files (`/llms.txt`, `/x.md`), external
 * URLs and pure anchors are returned unchanged; a query or hash is kept.
 */
export function withTrailingSlash(href: string): string {
  if (!href.startsWith("/") || href.startsWith("//")) return href;
  const cut = href.search(/[?#]/);
  const path = cut === -1 ? href : href.slice(0, cut);
  const rest = cut === -1 ? "" : href.slice(cut);
  const last = path.slice(path.lastIndexOf("/") + 1);
  if (path.endsWith("/") || last.includes(".")) return href;
  return `${path}/${rest}`;
}
