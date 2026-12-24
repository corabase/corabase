/**
 * Which routes exist in every language: the ones under `src/pages/[...lang]/`,
 * and the docs, which Starlight builds in each locale. `/blog`, `/policy/*`,
 * `/brand` and the 404 are English only, and a link to `/de/blog/` is a 404, in
 * an hreflang and in the language picker alike.
 */
const LOCALISED_ROOTS = new Set(
    Object.keys(import.meta.glob("../pages/**/*.astro"))
        .filter((file) => file.includes("/pages/[...lang]/"))
        .map((file) => file.split("/pages/[...lang]/")[1].split("/")[0].replace(/\.astro$/, ""))
);

/** @param path A path without its language segment, as `getUnlocalizedPath` returns it. */
export function existsInEveryLanguage(path: string): boolean {
    const root = path.split("/")[1] ?? "";
    return root === "" || root === "docs" || LOCALISED_ROOTS.has(root);
}
