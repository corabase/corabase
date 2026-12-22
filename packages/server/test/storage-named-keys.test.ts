/**
 * The orphan sweep reads every string of every row for the names of the
 * stored files, on the event loop the requests share. What it misses is
 * deleted, so the fast reading may leave nothing out that the plain one finds.
 */
import { describe, expect, it } from "@jest/globals";
import { col, defineTable } from "@corabase/types";
import { compileSchema } from "@corabase/common";
import { removeReferencedKeys } from "../src/storage/maintenance";
import { namedKeyRemover } from "../src/storage/named-keys";
import { fakeDataDriver } from "./helpers/server-b-fakes";
import { plainNamedKeyRemover } from "./helpers/plain-named-keys";

/** A repeatable random source (mulberry32). */
function random(seed: number) {
    let state = seed;
    const next = () => {
        state = (state + 0x6D2B79F5) | 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const below = (n: number) => Math.floor(next() * n);
    return { below, pick: <T>(from: readonly T[]): T => from[below(from.length)] };
}

const PIECES = ["a", "b", "ab", "n", "u", "1", "20", "2F", "é", "日本", " ", "+", "&", "\"", "'", "%", "\\", ".", ".png", ".pn", "g", "-", "_", "/", "uploads/", "photo", "cover.png"];
const AROUND = [...PIECES, "\n", "\\n", "\\\\n", "\\/", "\\u00e9", "\\u005c", "%2F", "%252F", "%20", "%E6%97%A5", "%C3", "%25", "&amp;", "&quot;", "&#39;", "&#x27;", "&amp", ";", "://", "?x=", "(", ")", ",", "<", ">", "default/"];

const WRITINGS: readonly ((key: string) => string)[] = [
    key => key,
    key => JSON.stringify(key),
    key => JSON.stringify(JSON.stringify({ key })),
    key => encodeURIComponent(key),
    key => encodeURIComponent(encodeURIComponent(key)),
    key => encodeURIComponent(key).replace(/%20/g, "+"),
    key => key.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/'/g, "&#39;"),
    key => JSON.stringify(encodeURI(key)).replace(/\//g, "\\/"),
    // Not the key: a name that only begins or ends as it does.
    key => `x${key}`,
    key => `${key}x`,
    key => key.slice(1),
    key => key.slice(0, -1)
];

describe("the reading of a text for the names of stored files", () => {
    it("removes exactly the keys the plain one does", () => {
        const { below, pick } = random(20261222);
        const some = (from: readonly string[], most: number) => Array.from({ length: below(most + 1) }, () => pick(from)).join("");
        let removed = 0;
        for (let round = 0; round < 6_000; round++) {
            const keys = Array.from({ length: 1 + below(8) }, () => pick(PIECES) + some(PIECES, round % 3 === 0 ? 1 : 6));
            // The readings are chosen by what the keys hold, so some rounds hold none of it.
            const chosen = round % 2 === 0 ? keys : keys.map(key => key.replace(/[ &"']/g, "") || "a");
            const plain = new Set(chosen);
            const fast = new Set(chosen);
            const [readPlainly, read] = [plainNamedKeyRemover(plain), namedKeyRemover(fast)];
            for (let text = 0; text < 3; text++) {
                const written = Array.from({ length: below(4) }, () => some(AROUND, 3) + pick(WRITINGS)(pick(chosen))).join("") + some(AROUND, 4);
                readPlainly(written);
                read(written);
                if (fast.size !== plain.size) {
                    expect({ chosen, written, left: [...fast] }).toEqual({ chosen, written, left: [...plain] });
                }
            }
            expect([...fast]).toEqual([...plain]);
            removed += new Set(chosen).size - plain.size;
        }
        // The rounds are about names that are there as well as names that are not.
        expect(removed).toBeGreaterThan(3_000);
    });

    it("lets the server answer while it reads a page of long texts", async () => {
        const posts = defineTable("posts", { columns: { id: col.serial().primaryKey(), body: col.text() }, rls: "admin-only" });
        const paragraph = "<p>Reading some interesting paragraphs &amp; <a href=\"https://acme.com/a%20b?c=1\">a link</a>, " +
            "<img src=\"https://cdn.acme.com/uploads/none/cover.png\"></p>\n";
        const rows = Array.from({ length: 500 }, (_, id) => ({ id, body: `${id}${paragraph.repeat(150)}` }));
        const keys = new Set([...Array.from({ length: 5_000 }, (_, i) => `uploads/${i}/cover.png`)]);

        let turns = 0;
        let reading = true;
        const turn = () => {
            turns++;
            if (reading) setImmediate(turn);
        };
        setImmediate(turn);
        const started = performance.now();
        await removeReferencedKeys(keys, compileSchema([posts]), {
            driverFor: () => fakeDataDriver({ fetchCollection: async ({ startAfter }) => startAfter ? [] : rows })
        });
        const took = performance.now() - started;
        reading = false;

        expect(keys.size).toBe(5_000);
        // One turn of the event loop for every slice of about 10 ms, so no
        // request waits for the page. Counted, not timed: a busy machine
        // stretches a slice and the whole alike.
        expect(turns).toBeGreaterThan(Math.min(5, took / 50));
    });
});
