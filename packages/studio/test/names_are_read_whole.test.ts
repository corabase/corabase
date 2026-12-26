/**
 * The bars and lists of Studio at a longer language or a larger browser text.
 *
 * jsdom lays nothing out, so this reads the classes: a bar of a fixed height
 * drew "API keys" over its own border and pushed "New" out of the list at 200 %
 * text, and the Database page cut "Performances des requêtes" in the middle
 * with no way to read the rest.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

const source = (file: string) => readFileSync(join(__dirname, "../src/components", file), "utf8");

describe("a name in a Studio list", () => {
    it.each(["ApiKeys/ApiKeysView.tsx", "Branches/BranchesView.tsx", "CronJobs/CronJobsView.tsx"])(
        "has a bar that grows with it in %s", (file) => {
            expect(source(file)).toContain("flex-wrap items-center justify-between px-4 min-h-[44px]");
            expect(source(file)).not.toMatch(/ h-\[44px\]/);
        });

    it("is not cut in the Database page's sections", () => {
        const text = source("Database/DatabaseView.tsx");
        const nav = text.slice(text.indexOf("<nav "), text.indexOf("</nav>"));
        expect(nav).toContain("studio_database_section_");
        expect(nav).not.toMatch(/truncate| h-\[/);
    });

    it("has a scope's choice that stays inside a phone's dialog", () => {
        expect(source("ApiKeys/CreateApiKeyDialog.tsx")).toContain("w-52 max-w-full");
    });
});
