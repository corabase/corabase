import React from "react";
import { useCurrentFrame } from "remotion";
import { ENTER, ramp, SHIFT } from "../../components/motion";
import { CHROMA, FONT, INK, RADIUS, SURFACE } from "../../theme";
import { Body, checkFilm, Headline, lines, Swap, tint, TYPE_FLOOR, useBodyFor, useCue, type Format, type FilmSpec } from "../kit";

/**
 * 07 — ONE-COMMAND SUPABASE ESCAPE.
 *
 * Moving off Supabase by hand fails on the first statement because schema
 * dumps depend on `auth.uid()`, `auth.users`, and Supabase's roles. One
 * `cora schema introspect --from supabase` command translates every table
 * and policy into Corabase TypeScript, and writes what it does not carry
 * over to `backend/sql/_introspected-left-behind.sql`.
 *
 * Real: the commands, the translation rows and the file name are
 * website/src/content/docs/docs/recipes/migrate-from-supabase.md; the
 * introspect output lines are packages/server-postgres/src/schema/
 * introspect-db.ts; the left-behind file's `-- kind: name` lines are
 * renderLeftBehindSql in introspect-foreign.ts, which also names
 * `cora cloud db query --file` as the way to apply it on Corabase Cloud
 * (website/src/content/docs/docs/cli/cloud.md, "Databases"); the result lines
 * of `db query` are node-postgres's command tag (cloud/db-query.ts).
 */

const ACCENT = "#34D399";
const CORAL = CHROMA.coral;
const CYAN = CHROMA.cyan;
const AMBER = "#F59E0B";
const CLEAR = "rgba(0,0,0,0)";

const SCRIPT = lines([
    ["hook", "Move off Supabase by hand, and the first migration fails on proprietary auth functions before a single table loads."],
    ["why", "Your schema is tangled up with custom Postgres roles, UUID user links, and service-role shortcuts."],
    ["cmd", "Point the Corabase schema introspector at your Supabase connection string. It takes one flag."],
    ["translate", "It moves user defaults onto the server, turns authenticated and anon rules into clean policies, and drops the service-role backdoors."],
    ["honest", "Here's the catch: triggers, custom SQL functions, and check constraints aren't translated. They're saved as a draft file: fix the auth references, then run it on Corabase Cloud."],
    ["close", "Every user ID carries over, the stack is yours, and lock-in stays behind."],
]);

/* ── shared pieces ──────────────────────────────────────────────────── */

const AlertGlyph: React.FC<{ color: string; size?: number }> = ({ color, size = 20 }) => (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" style={{ flexShrink: 0 }}>
        <path d="M10 2.5 L18 16.5 H2 Z" stroke={color} strokeWidth="1.8" strokeLinejoin="round" />
        <path d="M10 8 V11.8" stroke={color} strokeWidth="1.8" strokeLinecap="round" />
        <circle cx="10" cy="14.2" r="1" fill={color} />
    </svg>
);

const LinkGlyph: React.FC<{ color: string; size?: number }> = ({ color, size = 18 }) => (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" style={{ flexShrink: 0 }}>
        <path d="M8.5 11.5 L11.5 8.5" stroke={color} strokeWidth="1.8" strokeLinecap="round" />
        <path d="M11 6 L13 4 C14.6 2.4 17.2 5 15.6 6.6 L13.8 8.4" stroke={color} strokeWidth="1.8" strokeLinecap="round" />
        <path d="M9 14 L7 16 C5.4 17.6 2.8 15 4.4 13.4 L6.2 11.6" stroke={color} strokeWidth="1.8" strokeLinecap="round" />
    </svg>
);

const FileGlyph: React.FC<{ color: string; size?: number }> = ({ color, size = 18 }) => (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" style={{ flexShrink: 0 }}>
        <path d="M5 2.5 H12 L16 6.5 V17.5 H5 Z" stroke={color} strokeWidth="1.6" strokeLinejoin="round" />
        <path d="M12 2.5 V6.5 H16" stroke={color} strokeWidth="1.6" strokeLinejoin="round" />
    </svg>
);

/** An arrival: rises 10px into place as it fades in. */
const rise = (o: number, distance = 10): React.CSSProperties => ({
    opacity: o,
    transform: o < 1 ? `translateY(${(1 - o) * distance}px)` : undefined,
});

/** A window's title bar: the kit's frame head (one dot, tracked mono title). */
const TerminalBar: React.FC<{ format: Format; dot?: string; children: React.ReactNode }> = ({ format, dot = ACCENT, children }) => (
    <div
        style={{
            display: "flex",
            alignItems: "center",
            gap: 10,
            padding: "11px 18px",
            borderBottom: `1px solid ${SURFACE.hairline}`,
            background: SURFACE.sheet,
            fontFamily: FONT.mono,
            fontSize: TYPE_FLOOR[format].chrome,
            letterSpacing: "0.06em",
            color: INK.copy,
        }}
    >
        <span style={{ width: 6, height: 6, borderRadius: 99, background: dot, flexShrink: 0 }} />
        {children}
    </div>
);

/**
 * A command typed a character at a time. `mark` is a part of it that lights
 * up on its word (`markT` 0..1); the cursor shows only while typing (no blink).
 */
const Typed: React.FC<{ command: string; at: number; size: number; rate?: number; mark?: string; markT?: number }> = ({
    command,
    at,
    size,
    rate = 0.4,
    mark,
    markT = 0,
}) => {
    const frame = useCurrentFrame();
    if (frame < at) return null;
    const n = Math.round(ramp(frame, at, command.length * rate, (t) => t) * command.length);
    const m = mark ? command.indexOf(mark) : -1;
    const before = m < 0 ? command : command.slice(0, m);
    const marked = m < 0 || !mark ? "" : mark;
    const after = m < 0 || !mark ? "" : command.slice(m + mark.length);
    const cut = (s: string, offset: number) => s.slice(0, Math.max(0, n - offset));
    return (
        <div style={{ fontFamily: FONT.mono, fontSize: size, lineHeight: 1.6, color: INK.high, whiteSpace: "pre-wrap" }}>
            <span style={{ color: INK.muted, marginRight: size * 0.5 }}>$</span>
            {cut(before, 0)}
            {marked && n > before.length && (
                <span
                    style={{
                        color: tint(markT, INK.high, ACCENT),
                        background: tint(markT, "rgba(52,211,153,0)", "rgba(52,211,153,0.16)"),
                        boxShadow: `inset 0 -2px 0 ${tint(markT, "rgba(52,211,153,0)", ACCENT)}`,
                        borderRadius: 4,
                    }}
                >
                    {cut(marked, before.length)}
                </span>
            )}
            {cut(after, before.length + marked.length)}
            {n < command.length && <span style={{ color: "#4E9BFF" }}>▌</span>}
        </div>
    );
};

/* ── scene 1: why a raw dump fails ──────────────────────────────────── */

const H_WHY = "Tangled in proprietary SQL.";

const TANGLED = [
    { code: "TO authenticated / anon", label: "custom Postgres roles", word: "custom" },
    { code: "references auth.users(id)", label: "UUID user links", word: "UUID" },
    { code: "TO service_role", label: "service-role shortcuts", word: "service-role" },
] as const;

const Why: React.FC = () => {
    const frame = useCurrentFrame();
    const { x, y, w, format } = useBodyFor(H_WHY);
    const tall = format === "tall";
    const floor = TYPE_FLOOR[format];
    const cTangled = useCue({ line: "why", word: "tangled", plus: -4 }) ?? 9999;
    const cCustom = useCue({ line: "why", word: "custom", plus: -4 }) ?? 9999;
    const cUuid = useCue({ line: "why", word: "UUID", plus: -4 }) ?? 9999;
    const cShort = useCue({ line: "why", word: "service-role", plus: -4 }) ?? 9999;
    const chipAts = [cCustom, cUuid, cShort];

    /* The scene opens just after the hook's "the first migration fails": the
       dump and its error are that sentence. "tangled" marks the call it died on. */
    const errO = ramp(frame, 8, 16, ENTER);
    const tangle = ramp(frame, cTangled, 14, ENTER);
    const monoSz = tall ? floor.content : 23;

    return (
        <>
            <Headline text={H_WHY} at={0} accent={ACCENT} mark={["proprietary"]} />
            <Body x={x} y={y} w={w}>
                <div
                    style={{
                        borderRadius: RADIUS.xl,
                        border: `1px solid rgba(251,80,102,0.34)`,
                        background: SURFACE.well,
                        overflow: "hidden",
                    }}
                >
                    <TerminalBar format={format} dot={CORAL}>
                        psql &quot;$DATABASE_URL&quot; -f dump.sql
                    </TerminalBar>
                    <div style={{ padding: tall ? "18px 20px" : "22px 26px", fontFamily: FONT.mono, fontSize: monoSz, lineHeight: 1.55 }}>
                        <div style={{ color: INK.muted }}>
                            <span style={{ color: INK.high }}>CREATE TABLE</span> public.projects (
                        </div>
                        <div style={{ color: INK.copy, paddingLeft: tall ? 14 : 24 }}>id uuid primary key,</div>
                        <div style={{ color: INK.high, paddingLeft: tall ? 14 : 24 }}>
                            owner_id uuid{" "}
                            <span
                                style={{
                                    color: tint(tangle, INK.high, CORAL),
                                    background: tint(tangle, "rgba(251,80,102,0)", "rgba(251,80,102,0.16)"),
                                    boxShadow: `inset 0 -2px 0 ${tint(tangle, "rgba(251,80,102,0)", CORAL)}`,
                                    padding: "1px 6px",
                                    borderRadius: 4,
                                }}
                            >
                                default auth.uid()
                            </span>
                        </div>
                        <div style={{ color: INK.muted }}>);</div>

                        <div
                            style={{
                                marginTop: tall ? 14 : 18,
                                padding: tall ? "12px 14px" : "14px 18px",
                                borderRadius: RADIUS.lg,
                                background: "rgba(251,80,102,0.12)",
                                border: `1px solid rgba(251,80,102,0.45)`,
                                display: "flex",
                                alignItems: "flex-start",
                                gap: 12,
                                ...rise(errO, 8),
                            }}
                        >
                            <div style={{ marginTop: 4 }}>
                                <AlertGlyph color={CORAL} size={tall ? 22 : 22} />
                            </div>
                            <div style={{ flex: 1 }}>
                                <div style={{ color: CORAL, fontWeight: 600, fontSize: tall ? floor.content : 23 }}>
                                    ERROR: schema &quot;auth&quot; does not exist
                                </div>
                                <div style={{ color: "rgba(251,80,102,0.82)", fontSize: tall ? floor.content : 20, marginTop: 3 }}>
                                    LINE 3: owner_id uuid default auth.uid()
                                </div>
                            </div>
                        </div>
                    </div>
                </div>

                <div
                    style={{
                        display: "grid",
                        gridTemplateColumns: tall ? "1fr" : "repeat(3, 1fr)",
                        gap: tall ? 12 : 16,
                        marginTop: tall ? 18 : 22,
                    }}
                >
                    {TANGLED.map((item, i) => {
                        const o = ramp(frame, chipAts[i], 16, ENTER);
                        return (
                            <div
                                key={item.code}
                                style={{
                                    padding: tall ? "13px 18px" : "16px 20px",
                                    borderRadius: RADIUS.lg,
                                    background: SURFACE.sheet,
                                    border: "1px solid rgba(251,80,102,0.42)",
                                    display: "flex",
                                    flexDirection: tall ? "row" : "column",
                                    alignItems: tall ? "center" : "flex-start",
                                    justifyContent: tall ? "space-between" : "flex-start",
                                    gap: tall ? 12 : 8,
                                    ...rise(o),
                                }}
                            >
                                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                                    <LinkGlyph color={CORAL} size={20} />
                                    <span style={{ fontFamily: FONT.mono, fontSize: tall ? floor.content : 21, color: INK.high, fontWeight: 600 }}>
                                        {item.code}
                                    </span>
                                </div>
                                <span style={{ fontFamily: FONT.body, fontSize: tall ? floor.content : 20, color: INK.copy }}>{item.label}</span>
                            </div>
                        );
                    })}
                </div>
            </Body>
        </>
    );
};

/* ── scene 2: one introspect command ────────────────────────────────── */

const H_CMD = "One flag reads Supabase.";

const GENERATED_FILES = ["profiles.ts", "projects.ts", "tasks.ts", "members.ts", "invoices.ts", "+3 tables"];

const Cmd: React.FC = () => {
    const frame = useCurrentFrame();
    const { x, y, w, format } = useBodyFor(H_CMD);
    const tall = format === "tall";
    const floor = TYPE_FLOOR[format];

    const cConn = useCue({ line: "cmd", word: "connection", plus: -4 }) ?? 9999;
    const cTakes = useCue({ line: "cmd", word: "takes", plus: -4 }) ?? 9999;
    const cOne = useCue({ line: "cmd", word: "one", plus: -4 }) ?? 9999;
    const cFlag = useCue({ line: "cmd", word: "flag", plus: -4 }) ?? 9999;

    /* The command is typed as "schema introspector" is said; the run answers
       "connection string" with its connection, and the flag lights on "flag". */
    const introspectAt = cConn + 9;
    const foundAt = cTakes;
    const doneAt = cOne;
    const flagT = ramp(frame, cFlag, 12, ENTER);

    const command = tall
        ? 'cora schema introspect \\\n  --database-url "$SUPABASE_DB_URL" \\\n  --from supabase'
        : 'cora schema introspect --database-url "$SUPABASE_DB_URL" --from supabase';

    const logSz = tall ? floor.content : 22;

    return (
        <>
            <Headline text={H_CMD} at={0} accent={ACCENT} mark={["One", "flag"]} />
            <Body x={x} y={y} w={w}>
                <div
                    style={{
                        borderRadius: RADIUS.xl,
                        border: `1px solid ${SURFACE.hairlineStrong}`,
                        background: SURFACE.well,
                        overflow: "hidden",
                    }}
                >
                    <TerminalBar format={format}>zsh · ~/app</TerminalBar>
                    <div style={{ padding: tall ? "20px 22px" : "24px 28px" }}>
                        <Typed command={command} at={-10} size={tall ? floor.content : 24} rate={0.32} mark="--from supabase" markT={flagT} />

                        {/* The driver's own lines (server-postgres schema/introspect-db.ts), in its order. */}
                        <div style={{ marginTop: tall ? 18 : 22, display: "flex", flexDirection: "column", gap: 10, fontFamily: FONT.mono, fontSize: logSz }}>
                            <div style={{ color: INK.copy, ...rise(ramp(frame, cConn, 14, ENTER), 6) }}>
                                Connected to database: db.acme.supabase.co:5432/postgres
                            </div>
                            <div style={{ color: INK.copy, ...rise(ramp(frame, introspectAt, 14, ENTER), 6) }}>
                                Introspecting schema &apos;public&apos;...
                            </div>
                            <div style={{ color: CYAN, ...rise(ramp(frame, foundAt, 14, ENTER), 6) }}>Found 8 tables.</div>
                            <div style={{ color: ACCENT, fontWeight: 600, ...rise(ramp(frame, doneAt, 14, ENTER), 6) }}>
                                ✓ Introspected 8 tables — generated 8 table(s).
                            </div>
                        </div>
                    </div>
                </div>

                {/* The files it wrote, as the run's last line counts them. */}
                <div
                    style={{
                        display: tall ? "grid" : "flex",
                        gridTemplateColumns: tall ? "repeat(3, 1fr)" : undefined,
                        flexWrap: "wrap",
                        gap: tall ? 10 : 12,
                        marginTop: tall ? 18 : 22,
                    }}
                >
                    {GENERATED_FILES.map((file, i) => {
                        const o = ramp(frame, doneAt + 4 + i * 3, 16, ENTER);
                        const isMore = file.startsWith("+");
                        return (
                            <div
                                key={file}
                                style={{
                                    display: "flex",
                                    alignItems: "center",
                                    gap: 8,
                                    padding: tall ? "9px 14px" : "10px 16px",
                                    borderRadius: RADIUS.lg,
                                    background: isMore ? "rgba(52,211,153,0.12)" : SURFACE.sheet,
                                    border: `1px solid ${isMore ? `${ACCENT}66` : SURFACE.hairline}`,
                                    fontFamily: FONT.mono,
                                    fontSize: tall ? floor.content : 20,
                                    color: isMore ? ACCENT : INK.high,
                                    ...rise(o, 8),
                                }}
                            >
                                {!isMore && <span style={{ color: ACCENT }}>✓</span>}
                                <span>{file}</span>
                            </div>
                        );
                    })}
                </div>
            </Body>
        </>
    );
};

/* ── scene 3: the translation board ─────────────────────────────────── */

const H_TRANSLATE = "Supabase SQL, translated.";

interface TranslationRow {
    from: string;
    to: string;
    /** The right side is a sentence, not code. */
    prose?: boolean;
    dropped?: boolean;
    /** The word the row arrives on, and the word its translation lands on. */
    enter: string;
    land: string;
}

/* Every row is a row of the recipe's table (migrate-from-supabase.md, step 1). */
const TRANSLATIONS: readonly TranslationRow[] = [
    { from: "default auth.uid()", to: "col.text().onCreateUser().userId()", enter: "user", land: "server" },
    { from: "TO authenticated / TO anon", to: "requires a signed-in / signed-out caller", prose: true, enter: "authenticated", land: "rules" },
    { from: "auth.uid() in a policy", to: "cora.uid()", enter: "clean", land: "policies" },
    { from: "policy only TO service_role", to: "dropped: server code runs in the server's own context", prose: true, dropped: true, enter: "drops", land: "backdoors" },
];

const TranslateRow: React.FC<{ row: TranslationRow; tall: boolean; floor: (typeof TYPE_FLOOR)[Format] }> = ({ row, tall, floor }) => {
    const frame = useCurrentFrame();
    const enterAt = useCue({ line: "translate", word: row.enter, plus: -4 }) ?? 9999;
    const landAt = useCue({ line: "translate", word: row.land, plus: -4 }) ?? 9999;
    const enterO = ramp(frame, enterAt, 16, ENTER);
    const sweep = ramp(frame, landAt, 16, ENTER);
    const rightColor = row.dropped ? AMBER : ACCENT;
    const codeSz = tall ? floor.content : 23;
    const proseSz = tall ? floor.content : 22;

    const left = (
        <span
            style={{
                fontFamily: FONT.mono,
                fontSize: codeSz,
                color: row.dropped ? tint(sweep, INK.copy, INK.muted) : INK.copy,
                textDecoration: row.dropped ? "line-through" : "none",
                textDecorationColor: row.dropped ? tint(sweep, CLEAR, CORAL) : undefined,
                textDecorationThickness: 2,
                position: "relative",
            }}
        >
            {row.from}
        </span>
    );
    const arrow = (
        <span
            style={{
                textAlign: "center",
                fontFamily: FONT.mono,
                fontSize: tall ? floor.content : 24,
                color: rightColor,
                opacity: sweep,
                transform: sweep < 1 ? `translateX(${(1 - sweep) * -10}px)` : undefined,
                position: "relative",
                display: "inline-block",
            }}
        >
            {tall ? "↳" : "→"}
        </span>
    );
    const right = (
        <span
            style={{
                fontFamily: row.prose ? FONT.body : FONT.mono,
                fontSize: row.prose ? proseSz : codeSz,
                fontWeight: 600,
                color: rightColor,
                opacity: sweep,
                transform: sweep < 1 ? `translateX(${(1 - sweep) * 14}px)` : undefined,
                position: "relative",
                display: "inline-block",
            }}
        >
            {row.to}
        </span>
    );

    return (
        <div
            style={{
                position: "relative",
                display: tall ? "flex" : "grid",
                flexDirection: tall ? "column" : undefined,
                gap: tall ? 6 : undefined,
                gridTemplateColumns: tall ? undefined : "1fr 56px 1.35fr",
                alignItems: tall ? "flex-start" : "center",
                padding: tall ? "14px 16px" : "18px 20px",
                borderRadius: RADIUS.lg,
                background: tint(sweep, SURFACE.card, row.dropped ? "rgba(245,158,11,0.06)" : "rgba(52,211,153,0.06)"),
                border: `1px solid ${tint(sweep, SURFACE.hairline, row.dropped ? "rgba(245,158,11,0.33)" : "rgba(52,211,153,0.33)")}`,
                overflow: "hidden",
                ...rise(enterO, 8),
            }}
        >
            {/* The translation crossing the row, left to right, as it lands. */}
            <div
                style={{
                    position: "absolute",
                    inset: 0,
                    width: `${Math.round(sweep * 100)}%`,
                    background: `linear-gradient(90deg, transparent 70%, ${rightColor}18 100%)`,
                    pointerEvents: "none",
                }}
            />
            {left}
            {tall ? (
                <div style={{ display: "flex", alignItems: "baseline", gap: 12 }}>
                    {arrow}
                    {right}
                </div>
            ) : (
                <>
                    {arrow}
                    {right}
                </>
            )}
        </div>
    );
};

const Translate: React.FC = () => {
    const frame = useCurrentFrame();
    const { x, y, w, format } = useBodyFor(H_TRANSLATE);
    const tall = format === "tall";
    const floor = TYPE_FLOOR[format];

    return (
        <>
            <Headline text={H_TRANSLATE} at={0} accent={ACCENT} mark={["translated."]} />
            <Body x={x} y={y} w={w}>
                <div
                    style={{
                        borderRadius: RADIUS.xl,
                        border: `1px solid ${SURFACE.hairlineStrong}`,
                        background: "rgba(11,13,16,0.88)",
                        overflow: "hidden",
                    }}
                >
                    <div
                        style={{
                            display: tall ? "flex" : "grid",
                            justifyContent: tall ? "space-between" : undefined,
                            gridTemplateColumns: tall ? undefined : "1fr 56px 1.35fr",
                            alignItems: "center",
                            padding: tall ? "12px 34px" : "14px 46px",
                            borderBottom: `1px solid ${SURFACE.hairline}`,
                            background: SURFACE.sheet,
                            fontFamily: FONT.mono,
                            fontSize: floor.chrome,
                            letterSpacing: "0.14em",
                            textTransform: "uppercase",
                        }}
                    >
                        <span style={{ color: INK.copy }}>In Supabase</span>
                        {!tall && <span style={{ textAlign: "center", color: ACCENT }}>→</span>}
                        <span style={{ color: ACCENT }}>Written as</span>
                    </div>

                    <div style={{ padding: tall ? "12px 18px 16px" : "14px 26px 18px", display: "flex", flexDirection: "column", gap: tall ? 10 : 12 }}>
                        {TRANSLATIONS.map((row) => (
                            <TranslateRow key={row.from} row={row} tall={tall} floor={floor} />
                        ))}
                    </div>
                </div>
            </Body>
        </>
    );
};

/* ── scene 4: what is left behind, and where it goes ────────────────── */

const H_HONEST = "Nothing silently skipped.";

/* The file's own lines: renderLeftBehindSql writes `-- <kind>: <table>.<name>`
   over each statement; the statements are pg_get_triggerdef,
   pg_get_functiondef and the ALTER TABLE introspect-tables.ts builds. */
const LEFT_BEHIND = [
    { comment: "-- trigger: projects.on_project_insert", sql: "CREATE TRIGGER on_project_insert …", word: "triggers", auth: false },
    { comment: "-- function: get_public_proposal", sql: "CREATE OR REPLACE FUNCTION … ", word: "functions", auth: true },
    { comment: "-- check: invoices.positive_total", sql: "ALTER TABLE … ADD CONSTRAINT positive_total …", word: "check", auth: false },
] as const;

const LEFT_BEHIND_FILE = "backend/sql/_introspected-left-behind.sql";

const Honest: React.FC = () => {
    const frame = useCurrentFrame();
    const { x, y, w, format } = useBodyFor(H_HONEST);
    const tall = format === "tall";
    const floor = TYPE_FLOOR[format];

    const cTrig = useCue({ line: "honest", word: "triggers", plus: -4 }) ?? 9999;
    const cFunc = useCue({ line: "honest", word: "functions", plus: -4 }) ?? 9999;
    const cCheck = useCue({ line: "honest", word: "check", plus: -4 }) ?? 9999;
    const cFile = useCue({ line: "honest", word: "file", plus: -4 }) ?? 9999;
    /* "fix the auth references": the recipe's step 3, done where it happens. */
    const cAuth = useCue({ line: "honest", word: "auth", plus: -4 }) ?? 9999;
    const cRun = useCue({ line: "honest", word: "run", plus: -4 }) ?? 9999;
    const cCloud = useCue({ line: "honest", word: "Cloud", plus: -4 }) ?? 9999;
    const cUser = useCue({ line: "close", word: "user", plus: -4 }) ?? 9999;
    const cOver = useCue({ line: "close", word: "over", plus: -4 }) ?? 9999;
    const itemAts = [cTrig, cFunc, cCheck];

    const fileSaved = ramp(frame, cFile, 14, ENTER);
    const termO = ramp(frame, cRun, 16, ENTER);
    const resultO = ramp(frame, cCloud, 14, ENTER);
    const usersNoteO = ramp(frame, cOver, 14, ENTER);

    const codeSz = tall ? floor.content : 20;
    const cmdSz = tall ? floor.content : 20;
    const queryCmd = `cora cloud db query \\\n  --file ${LEFT_BEHIND_FILE}`;
    const usersCmd = "cora users import users.csv";

    return (
        <>
            <Headline text={H_HONEST} at={0} accent={ACCENT} mark={["silently"]} />
            <Body x={x} y={y} w={w}>
                <div
                    style={{
                        display: "grid",
                        gridTemplateColumns: tall ? "1fr" : "1fr 1.15fr",
                        gap: tall ? 14 : 22,
                        alignItems: "stretch",
                    }}
                >
                    {/* The report's heading, then the file it is saved to. */}
                    <div
                        style={{
                            borderRadius: RADIUS.xl,
                            border: `1px solid ${tint(fileSaved, SURFACE.hairlineStrong, "rgba(245,158,11,0.40)")}`,
                            background: SURFACE.well,
                            overflow: "hidden",
                            display: "flex",
                            flexDirection: "column",
                        }}
                    >
                        <div
                            style={{
                                display: "flex",
                                alignItems: "center",
                                gap: 10,
                                padding: "11px 18px",
                                borderBottom: `1px solid ${SURFACE.hairline}`,
                                background: SURFACE.sheet,
                                fontFamily: FONT.mono,
                                fontSize: floor.content,
                                color: AMBER,
                                fontWeight: 600,
                            }}
                        >
                            <FileGlyph color={AMBER} size={20} />
                            <Swap at={cFile} from="Not carried over" to={LEFT_BEHIND_FILE} />
                        </div>

                        <div style={{ padding: tall ? "14px 18px" : "18px 20px", display: "flex", flexDirection: "column", gap: tall ? 12 : 16 }}>
                            {LEFT_BEHIND.map((item, i) => {
                                const o = ramp(frame, itemAts[i], 16, ENTER);
                                return (
                                    <div key={item.comment} style={{ fontFamily: FONT.mono, fontSize: codeSz, lineHeight: 1.45, ...rise(o, 8) }}>
                                        <div style={{ color: AMBER }}>{item.comment}</div>
                                        <div style={{ color: INK.high }}>
                                            {item.sql}
                                            {item.auth && (
                                                <>
                                                    <Swap at={cAuth} from="auth.uid()" to="cora.uid()" style={{ color: tint(ramp(frame, cAuth, 12, SHIFT), INK.high, ACCENT) }} />
                                                    {" …"}
                                                </>
                                            )}
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    </div>

                    {/* Running it on Corabase Cloud; then the users, under their ids. */}
                    <div
                        style={{
                            borderRadius: RADIUS.xl,
                            border: `1px solid ${SURFACE.hairlineStrong}`,
                            background: SURFACE.well,
                            overflow: "hidden",
                            display: "flex",
                            flexDirection: "column",
                            ...rise(termO),
                        }}
                    >
                        <TerminalBar format={format}>zsh · ~/app</TerminalBar>
                        <div style={{ padding: tall ? "14px 20px" : "18px 22px", display: "flex", flexDirection: "column", gap: tall ? 8 : 10 }}>
                            <Typed command={queryCmd} at={cRun + 2} size={cmdSz} rate={0.3} />
                            <div
                                style={{
                                    fontFamily: FONT.mono,
                                    fontSize: codeSz,
                                    lineHeight: 1.4,
                                    color: ACCENT,
                                    paddingLeft: cmdSz * 1.1,
                                    ...rise(resultO, 6),
                                }}
                            >
                                <div>CREATE</div>
                                <div>CREATE</div>
                                <div>ALTER</div>
                            </div>
                            <div style={{ marginTop: tall ? 6 : 10 }}>
                                <Typed command={usersCmd} at={cUser} size={cmdSz} rate={0.35} />
                            </div>
                            <div
                                style={{
                                    fontFamily: FONT.body,
                                    fontSize: floor.content,
                                    color: INK.copy,
                                    paddingLeft: cmdSz * 1.1,
                                    ...rise(usersNoteO, 6),
                                }}
                            >
                                Same user ids as on Supabase. No email is sent.
                            </div>
                        </div>
                    </div>
                </div>
            </Body>
        </>
    );
};

const Close: React.FC = () => null;

export const LEAVE_SUPABASE: FilmSpec = checkFilm({
    id: "leave-supabase",
    number: 7,
    title: "One-command Supabase escape",
    accent: ACCENT,
    backdrop: "neat",
    palette: "graphite",
    endCommand: "cora schema introspect --from supabase",
    script: SCRIPT,
    toCorner: { line: "hook", end: true, plus: 2 },
    /* The close waits for "the stack is yours": "Every user ID carries over"
       is shown first, as `cora users import`, in the last scene. */
    close: { line: "close", word: "the", plus: -2 },
    scenes: [
        { id: "why", at: { line: "why", plus: -26 }, render: Why, roll: 0.22 },
        { id: "cmd", at: { line: "cmd", plus: 0 }, render: Cmd, roll: 0.46 },
        { id: "translate", at: { line: "translate", plus: 0 }, render: Translate, roll: 0.68, bright: true },
        { id: "honest", at: { line: "honest", plus: 0 }, render: Honest, roll: 0.34 },
        { id: "close", at: { line: "close", word: "the", plus: 24 }, render: Close, roll: 0.5 },
    ],
});
