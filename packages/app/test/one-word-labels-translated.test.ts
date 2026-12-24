import { de } from "../src/locales/de";
import { en } from "../src/locales/en";
import { es } from "../src/locales/es";
import { fr } from "../src/locales/fr";
import { hi } from "../src/locales/hi";
import { it as italian } from "../src/locales/it";
import { pt } from "../src/locales/pt";

/**
 * `pnpm check:locale-parity` lets a one-word value be the same as the English
 * one, because so many are ("Total", "Webhooks"). Thirty Studio labels were
 * English in every language that way: Run, Save, Cancel, Retry, History.
 *
 * A word that no language translates is a name, and is listed here.
 */
const NAMES = new Set([
    "Studio", "PostgreSQL", "PGlite",
    // SQL's own words, and a toggle other texts quote by its name.
    "Explain", "Explain analyze", "Permissive", "Restrictive", "Limit 1000"
]);

test("a label that is English in every language is a name", () => {
    const others = [de, es, fr, hi, italian, pt].map(bundle => new Map<string, unknown>(Object.entries(bundle)));
    const untranslated = Object.entries(en).filter(([key, value]) =>
        typeof value === "string" && /[a-z]{3}/.test(value.replace(/\{\{.*?\}\}/g, "")) && !NAMES.has(value)
        && others.every(bundle => bundle.get(key) === value));
    expect(untranslated).toEqual([]);
});
