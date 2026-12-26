/**
 * The page's root is as wide as the page from its first paint.
 *
 * The stylesheet centres the body's children, so a root without a width is as
 * wide as what is in it: 48px while the panel's first spinner turns, then the
 * whole page. On a slow connection that is a pale strip behind the spinner,
 * and a layout shift of 0.2 to 0.5 on every first load ("poor" from 0.25).
 */
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "../../..");

describe("the panel's page", () => {
    it.each([
        "app/frontend/index.html",
        "packages/cli/templates/template/frontend/index.html",
        "infra/stock-bundle/admin/index.html"
    ])("%s has a root of full width", (page) => {
        const html = fs.readFileSync(path.join(ROOT, page), "utf8");
        const classes = /<div id="root" class="([^"]*)"/.exec(html)?.[1].split(" ");
        expect(classes).toContain("w-full");
    });
});
