/**
 * `readSql` against the lexer it copies. Random SQL built from quotes,
 * backslashes, dollars, comments, line breaks and names past ASCII is run on
 * a real Postgres (PGlite): `hit()` leaves a mark when it runs, so whether the
 * database read it as code is observed, not argued. Seeded, so a failure
 * repeats.
 */
import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import { PGlite } from "@electric-sql/pglite";
import { assertCallerSql, maskSqlLiterals } from "../src/security/caller-sql";
import { readSql } from "../src/utils/sql-lexer";

const STATEMENTS = 30_000;

/** Weighted by repetition: what opens and closes literals comes up most. */
const PIECES = [
    "'", "'", "'", "''", "\\", "\\'", "E'", "e'", "N'", "U&'", "B'", "x'",
    "\"", "\"\"", "U&\"",
    "$$", "$$", "$a$", "$é$", "é$$", "é$a$", "a$$", "$", "$1$", "_$$",
    "--", "--", "/*", "/*", "*/", "*/", "+", "-", "*", "/",
    "\n", "\n", "\r", "\r", " ", " ", "\t", "\f",
    "a", "é", "E", "1", "\u00a0", "1$$", "1e'",
    // Whole shapes a run of single pieces almost never makes.
    "'\n'", "'\n'", "' --a\r\t'", "'\r--'\n'", "' \t'", "\\''", "\\'", ", hit(), '", "/*/*", "*/ /*", "*/, hit() */", "*/*/", "éa$$", "$é1$",
    ", hit()", ", hit()", ", hit()", ", hit() AS ", ", 'x", ", E'x", ", $$", " AS ", ", 1", ", 1 AS a", ", 2 AS é"
];

/** Every piece together, then the ones that only mean something next to each other. */
const ALPHABETS = {
    "every piece": PIECES,
    strings: ["'", "'", "'\n'", "'\r'", "' --a\n\t'", ", E'", ", 'a", "\\'", "\\'", "''", "\\\\", ", hit()", ", hit()", " ", "--", "a"],
    dollars: [", $$", ", $é$", "$é$", "$$", "$a$", ", 1 AS é$$", ", 1 AS é$é$", ", 1 AS a$$", ", hit()", ", hit()", "é", "$", "'", " "],
    comments: ["--", "--a", "\r", "\n", "\r\n", "/*", "/*/", "*/", "*/", "**/", "/", "+1", "-1", ", hit()", ", hit()", "'", ", 'a"]
};

/** mulberry32: a small seeded generator, so every run reads the same texts. */
function randomFrom(seed: number): () => number {
    let state = seed;
    return () => {
        state = (state + 0x6D2B79F5) | 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/** What ends a text left open in each kind of span. */
const CLOSERS = new Map([["string", "'"], ["quoted-identifier", "\""], ["block-comment", "*/"], ["dollar-quoted", "$$"]]);

function randomSql(random: () => number, pieces: readonly string[]): string {
    let text = "SELECT 1";
    const count = 2 + Math.floor(random() * 9);
    for (let i = 0; i < count; i++) text += pieces[Math.floor(random() * pieces.length)];
    // Half the texts are closed by what they opened, or few would parse.
    if (random() < 0.5) text += CLOSERS.get(readSql(text).spans.at(-1)?.kind ?? "") ?? "";
    return text;
}

let db: PGlite;

/**
 * Whether Postgres ran `hit()` in each text; `null` when it refused the text.
 * Tried in the database, where a refusal costs no exception on this side.
 */
async function ranHit(texts: string[]): Promise<(boolean | null)[]> {
    const { rows } = await db.query<{ ran: boolean | null }>(
        "SELECT try_sql(sql) AS ran FROM unnest($1::text[]) WITH ORDINALITY AS t(sql, n) ORDER BY n",
        [texts]
    );
    return rows.map(row => row.ran);
}

beforeAll(async () => {
    db = new PGlite();
    await db.waitReady;
    await db.exec(`
        CREATE FUNCTION hit() RETURNS text LANGUAGE sql VOLATILE AS $$ SELECT set_config('fuzz.hit', 'yes', false) $$;
        CREATE FUNCTION try_sql(sql text) RETURNS boolean LANGUAGE plpgsql AS $$
        BEGIN
            PERFORM set_config('fuzz.hit', 'no', false);
            EXECUTE sql;
            RETURN current_setting('fuzz.hit') = 'yes';
        EXCEPTION WHEN OTHERS THEN
            RETURN NULL;
        END $$;
    `);
}, 60_000);
afterAll(() => db.close());

describe("readSql", () => {
    it("covers the text, span after span", () => {
        const random = randomFrom(7);
        for (let i = 0; i < 2_000; i++) {
            const text = randomSql(random, PIECES);
            expect(readSql(text).spans.map(span => text.slice(span.start, span.end)).join("")).toBe(text);
        }
    });

    it.each(Object.entries(ALPHABETS))("calls code exactly what Postgres runs: %s", async (_name, pieces) => {
        const random = randomFrom(20261222);
        const texts = Array.from({ length: STATEMENTS }, () => randomSql(random, pieces)).filter(text => text.includes("hit()"));
        const wrong: { text: string; ran: boolean; code: string; doubt?: string }[] = [];
        let ran = 0;
        let hidden = 0;
        (await ranHit(texts)).forEach((outcome, i) => {
            if (outcome === null) return;
            if (outcome) ran++;
            else hidden++;
            const { doubt } = readSql(texts[i]);
            // Quoted identifiers stay in the masked text; a name holding `hit()` is no call.
            const code = maskSqlLiterals(texts[i]).replace(/"[^"]*"/g, "\"\"");
            // What Postgres accepts is never in doubt, and reads the same.
            if (doubt || code.includes("hit()") !== outcome) wrong.push({ text: texts[i], ran: outcome, code, doubt });
        });
        expect(wrong.slice(0, 5)).toEqual([]);
        // The comparison means nothing if Postgres refused nearly every text.
        expect(ran).toBeGreaterThan(200);
        expect(hidden).toBeGreaterThan(200);
    }, 60_000);
});

describe("assertCallerSql", () => {
    const callerAfter = async (text: string) => {
        await db.exec("SELECT set_config('app.uid', 'alice', false)");
        await db.exec(text);
        return (await db.query<{ uid: string }>("SELECT current_setting('app.uid') AS uid")).rows[0].uid;
    };
    const attacks = [
        "SELECT 1 AS a --\r, set_config('app.uid','bob',false) AS b",
        "SELECT set_config --\r('app.uid','bob',false)",
        "SELECT E'a'\n'b\\'', set_config('app.uid','bob',false) AS b, '' AS z --'",
        "SELECT E'a' -- c\n'b\\'', set_config('app.uid','bob',false) AS b, '' AS z --'",
        "SELECT 1 AS é$$, set_config('app.uid','bob',false) AS b, 2 AS é$$",
        "SELECT 1 AS \u00a0$$, set_config('app.uid','bob',false) AS b, 2 AS \u00a0$$"
    ];

    it.each(attacks)("refuses %j, which changes the caller on Postgres", async text => {
        expect(await callerAfter(text)).toBe("bob");
        expect(() => assertCallerSql(text)).toThrow(expect.objectContaining({ code: "SQL_NOT_ALLOWED" }));
    });

    it("refuses what changes the caller where standard_conforming_strings is off", async () => {
        const text = "SELECT 'a\\' , ', set_config($$app.uid$$,$$bob$$,false) --'";
        await db.exec("SET standard_conforming_strings = off");
        try {
            expect(await callerAfter(text)).toBe("bob");
        } finally {
            await db.exec("SET standard_conforming_strings = on");
        }
        expect(() => assertCallerSql(text)).toThrow(expect.objectContaining({ code: "SQL_NOT_ALLOWED" }));
    });
});
