/**
 * Retired product vocabulary must not survive in user-facing text.
 *
 * This exists because of a specific mistake. When the product stopped calling
 * the admin panel a "CMS", I audited the code, found the exported symbols, and
 * reported that no user-visible string said it — having grepped only for console
 * output. Seven locale files said it: `"CMS Users"`, `"CMS View"`, and full
 * translated sentences in Spanish, Portuguese, German, French, Italian and
 * Hindi. Those are the surface that matters most, and they were the one surface
 * nothing checked.
 *
 * Translations are the easiest place for a rename to rot: they are edited rarely,
 * read by nobody who is working on the code, and a stale one is invisible until
 * a user in that language sees it.
 *
 * Keys are checked too, not just values — `cms_users` is part of the public
 * `CorabaseTranslations` type, so a consumer supplying their own translations has
 * to spell it.
 */
import fs from "fs";
import path from "path";
import { de } from "../src/locales/de";
import { en } from "../src/locales/en";
import { es } from "../src/locales/es";
import { fr } from "../src/locales/fr";
import { hi } from "../src/locales/hi";
import { it as italian } from "../src/locales/it";
import { pt } from "../src/locales/pt";

const bundles: Record<string, object> = {
    "de.ts": de, "en.ts": en, "es.ts": es, "fr.ts": fr, "hi.ts": hi, "it.ts": italian, "pt.ts": pt
};

const localesDir = path.resolve(__dirname, "../src/locales");

/**
 * Words the product has retired, and what they became.
 *
 * Add to this when a rename lands. The point is that the *next* rename cannot
 * quietly skip the translations.
 */
const RETIRED: { word: RegExp; became: string }[] = [
    { word: /\bCMS\b/, became: "admin / admin panel" },
    { word: /\bBaaS mode\b/i, became: "derived collections (there is no mode)" }
];

const localeFiles = fs.existsSync(localesDir)
    ? fs.readdirSync(localesDir).filter(f => f.endsWith(".ts") && !f.endsWith(".test.ts"))
    : [];

describe("locale files", () => {
    it("there are locale files to check", () => {
        // Guards the guard: a moved directory would otherwise make every test
        // below vacuously pass.
        expect(localeFiles.length).toBeGreaterThan(0);
    });

    describe.each(localeFiles)("%s", (file) => {
        const source = fs.readFileSync(path.join(localesDir, file), "utf8");

        it.each(RETIRED)("does not say $word", ({ word, became }) => {
            const offenders = source
                .split("\n")
                .map((line, i) => ({ line: line.trim(),
n: i + 1 }))
                .filter(({ line }) => word.test(line));

            // The replacement rides along in the expected value, so a failure
            // reads as "here is the line, here is the word to use instead".
            expect({
                use: became,
                offenders: offenders.map(o => `${file}:${o.n}  ${o.line}`)
            }).toEqual({ use: became,
offenders: [] });
        });
    });
});

/**
 * One language, one way to say it. Two thirds of the German panel said "Sie"
 * and the rest "du", the Spanish API-keys screen said "usted" where every other
 * says "tú", and the Italian Studio called the same RLS policy "criterio" on
 * one tab and "policy" on the next.
 */
const ONE_WAY: { file: string; word: RegExp; instead: string }[] = [
    { file: "de.ts", word: /\b(du|dich|dir|dein|deine|deinen|deinem|deiner|deines|Schalte|Gib|Wähle|Klicke)\b/i, instead: "Sie / Ihr" },
    { file: "de.ts", word: /\bPolic(y|ies)\b/, instead: "Richtlinie" },
    { file: "es.ts", word: /\b(usted|copie|cópiela|seleccione|introduzca|elija|pulse|inténtelo)\b/i, instead: "tú" },
    { file: "it.ts", word: /\bcriteri?o?\b/i, instead: "policy" },
    { file: "hi.ts", word: /पॉलिसी|पॉलिसि|स्तंभ|तालिका/, instead: "नीति, कॉलम, टेबल" },
    { file: "hi.ts", word: /रो[- ]लेवल सिक्योरिटी|पंक्ति-स्तर की सुरक्षा|बाध्यता|बाधा|व्यवस्थापक|निष्क्रिय/, instead: "पंक्ति-स्तरीय सुरक्षा, कंस्ट्रेंट, एडमिन, अक्षम" },
    // "की" is also the word for "of", so "फ़ॉरेन की पंक्तियाँ" reads as "the foreign's rows".
    { file: "hi.ts", word: /(प्राइमरी|फ़ॉरेन) की/, instead: "प्राथमिक कुंजी, फ़ॉरेन कुंजी" },
    { file: "hi.ts", word: /\((Discard|Cancel|User|Users|Property|Import|Export|Pages|Path|overwritten)\)/, instead: "the translation alone" }
];

describe("a language says a thing one way", () => {
    it.each(ONE_WAY)("$file does not say $word", ({ file, word, instead }) => {
        const offenders = Object.entries(bundles[file])
            .filter(([, value]) => typeof value === "string" && word.test(value))
            .map(([key, value]) => `${key}: ${value}`);
        expect({ instead, offenders }).toEqual({ instead, offenders: [] });
    });

    // A text that sends someone to a control has to call it what the control says.
    it.each(Object.keys(bundles))("%s names a control as it is labelled", (file) => {
        const text = new Map<string, unknown>(Object.entries(bundles[file]));
        expect(text.get("studio_logs_only_noise")).toContain(text.get("studio_logs_hide_noise"));
        expect(text.get("studio_backups_schedule_paused")).toContain(text.get("studio_tool_cron"));
    });

    it("\"Cancel\" and \"Discard\", side by side in one dialog, are two words", () => {
        for (const [file, bundle] of Object.entries(bundles)) {
            const text = new Map<string, unknown>(Object.entries(bundle));
            expect(`${file} ${text.get("discard")}`).not.toBe(`${file} ${text.get("cancel")}`);
        }
    });
});
