import fs from "fs";
import path from "path";
import { UNRENDERED_SLOTS } from "../src/types/slots";

/**
 * Every declared slot is either rendered or admitted to be unrendered.
 *
 * `SlotRegistry` is the public API for putting a component in a place: each
 * key has a props interface and a row in the docs' slot reference. Seven of
 * twenty-nine slots were once declared, documented in six locales, and rendered
 * nowhere — so registering for one did nothing at all, silently. Three of the
 * part slots (then the overrides `"Shell.AppBar"`, `"HomePage.CollectionCard"`
 * and `"Auth.LoginView"`) were the same bug in the other half of the API.
 *
 * The names are read from `SlotRegistry` and `PartSlotRegistry` here, and from
 * the part slots `@corabase/cms` adds to `PartSlotRegistry`.
 *
 * This derives the truth by scanning the packages that render slots, and
 * compares it against `UNRENDERED_SLOTS`. Both directions fail:
 *
 *   * a slot that is declared and rendered nowhere, and not admitted, is the
 *     original bug arriving again;
 *   * a slot listed as unrendered that has since been implemented leaves the
 *     list describing a codebase that no longer exists — and, worse, keeps
 *     `Corabase` warning about a slot that now works.
 */
const ROOT = path.resolve(__dirname, "../../..");
const SEARCHED = ["packages/cms/src", "packages/app/src", "packages/studio/src"];
const SLOTS_FILE = path.join(ROOT, "packages/cms-types/src/types/slots.tsx");
const CMS_PART_SLOTS_FILE = path.join(ROOT, "packages/cms/src/types/slots.ts");

/** The keys of one interface declared in `source`. */
function keysOf(source: string, declaration: string): string[] {
    const start = source.indexOf(declaration);
    if (start < 0) throw new Error(`${declaration} not found`);
    const body = source.slice(start, source.indexOf("\n}", start));
    return [...body.matchAll(/^\s+"([a-z][a-z.-]+)":/gm)].map(m => m[1]);
}

/** Slot names, read from the declarations rather than restated here. */
function declaredSlots(): string[] {
    const source = fs.readFileSync(SLOTS_FILE, "utf8");
    return [
        ...keysOf(source, "export interface PartSlotRegistry"),
        ...keysOf(source, "export interface SlotRegistry"),
        ...keysOf(fs.readFileSync(CMS_PART_SLOTS_FILE, "utf8"), "interface PartSlotRegistry")
    ];
}

function sourceFiles(dir: string): string[] {
    const abs = path.join(ROOT, dir);
    if (!fs.existsSync(abs)) return [];
    const out: string[] = [];
    const walk = (d: string) => {
        for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
            const full = path.join(d, entry.name);
            if (entry.isDirectory()) walk(full);
            else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) out.push(full);
        }
    };
    walk(abs);
    return out;
}

describe("slots", () => {
    it("renders every slot it declares, or says which it does not", () => {
        // The file that declares the cms part slots names each one in quotes
        // and renders none: it is the declaration, not a render site.
        const corpus = SEARCHED.flatMap(sourceFiles)
            .filter(f => f !== CMS_PART_SLOTS_FILE)
            .map(f => fs.readFileSync(f, "utf8"))
            .join("\n");

        const unrendered = declaredSlots().filter(slot => !corpus.includes(`"${slot}"`));

        expect([...unrendered].sort()).toEqual([...UNRENDERED_SLOTS].sort());
    });

    it("finds a plausible number of slots, so a broken scan cannot pass vacuously", () => {
        // If the registry parse returned nothing, the assertion above would
        // compare two empty arrays and succeed while checking nothing.
        expect(declaredSlots().length).toBeGreaterThan(40);
    });
});
