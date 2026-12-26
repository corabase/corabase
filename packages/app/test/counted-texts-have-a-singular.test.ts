import { de } from "../src/locales/de";
import { en } from "../src/locales/en";
import { es } from "../src/locales/es";
import { fr } from "../src/locales/fr";
import { hi } from "../src/locales/hi";
import { it as italian } from "../src/locales/it";
import { pt } from "../src/locales/pt";

/**
 * i18next takes `<key>_one` for a count of one and the plain key otherwise, and
 * says nothing when there is no `_one`: Studio's home page read "1 groups" and a
 * branch with one conflict "1 rows were changed on both sides".
 */
const NEVER_ONE = new Map([
    ["studio_sql_chart_first_rows", "shown only when the chart cuts a long result"],
    ["studio_schema_template_select_top", "the template's own LIMIT"],
    ["studio_tables_row_estimate", "Postgres's estimate, already formatted"],
    ["studio_tables_stats_rows_read", "a total since the last reset, already formatted"],
    ["studio_tables_stats_rows_fetched", "a total since the last reset, already formatted"]
]);

const COUNTED_PLURAL = /\{\{count\}\} (?:[\w/]+ )*?(?:rows|groups|scopes|conflicts|tables|changes)\b/;

const texts = (bundle: object) => new Map<string, unknown>(Object.entries(bundle));

test("a text that counts things in the plural has a singular, in every language", () => {
    const english = texts(en);
    const counted = [...english].filter(([key, value]) =>
        typeof value === "string" && COUNTED_PLURAL.test(value) && !/_(one|many)$/.test(key) && !NEVER_ONE.has(key));
    expect(counted.length).toBeGreaterThan(10);

    const missing = Object.entries({ en, de, es, fr, hi, it: italian, pt }).flatMap(([language, bundle]) => {
        const known = texts(bundle);
        return counted.filter(([key]) => !known.has(`${key}_one`)).map(([key]) => `${language} ${key}`);
    });
    expect(missing).toEqual([]);
});
