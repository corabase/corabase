import React from "react";
import { Img, OffthreadVideo, Sequence, staticFile, useCurrentFrame } from "remotion";
import { ENTER, ramp, SHIFT } from "../../components/motion";
import { CHROMA, FONT, GROUND, INK, RADIUS, SURFACE, TONE } from "../../theme";
import { Body, checkFilm, Editor, Headline, lines, Prompt, Swap, tint, TYPE_FLOOR, useBodyFor, useCue, Window, type FilmSpec, type Format } from "../kit";

/**
 * 00 — CORABASE PRODUCT INTRODUCTION.
 *
 * The series opener. Every beat lands on the word that names it:
 *   1. problem — `npx @corabase/rls-check` on an agent-built database: one
 *      finding per word, then the summary and the exit code (report.ts).
 *   2. schema — one `defineTable` file, the policy it compiles to (the
 *      compiler's exact text, line-broken), and the scan going clean.
 *   3. panel — the five surfaces one definition gives, item by item; then the
 *      admin panel: CMS footage on "CMS", Studio footage on "Studio", the
 *      row-level-security mark on "obeys".
 *   4. agents — a scoped key, the review queue, the admin table inside Claude
 *      and the plan that saves only on confirm.
 *   5. cloud — self-host first, then Cloud's three promises, then the catch:
 *      private beta, request access.
 * The close is the kit's end card (corabase.dev).
 *
 * Baked footage carries the old name in places; it is cropped out here:
 * the Claude screenshots' title bar ("Rebase") and Studio's toolbar
 * ("rebase_demo") and schema tree (a "rebase" schema).
 */

const CYAN = CHROMA.cyan;
const CORAL = CHROMA.coral;
const GREEN = "#34D399";
const AMBER = "#F59E0B";
const CORAL_SOFT = "rgba(251,80,102,0.45)";
const GREEN_SOFT = "rgba(52,211,153,0.45)";

const SCRIPT = lines([
    ["hook", "A coding agent builds your backend in twenty minutes, and it ships with every table wide open."],
    ["problem", "That happens all the time now. Writing the code got fast; trusting it in production stayed hard."],
    ["schema", "Corabase is an open source backend for Postgres, with security inside the database: every table has to say who can read it."],
    ["panel", "One definition gives you a typed REST API, realtime, auth, storage, and functions. The admin panel is there on day one: Corabase CMS for your team, Studio for developers, and every click obeys row-level security."],
    ["agents", "Agents are first-class callers. They get scoped keys, their writes are staged for human approval, and the real admin table even opens inside Claude, where nothing saves until you confirm."],
    ["cloud", "MIT licensed, it self-hosts on any Postgres you already have. Or we run the same image on Corabase Cloud: a dedicated database per project, no per-seat pricing, a clean exit. Here's the catch: Cloud is in private beta, so you request access."],
    ["close", "Fast is solved. Trust is the product. Start free, or join the Cloud beta, at corabase dot dev."],
]);

/** Type sizes: what the viewer reads, and what frames it. */
const content = (f: Format) => (f === "tall" ? TYPE_FLOOR.tall.content : 20);
const chrome = (f: Format) => TYPE_FLOOR[f].chrome;

/** Arrives: rises a few pixels and fades in, on ENTER. */
const arrive = (t: number, d = 10): React.CSSProperties => ({ opacity: t, transform: t < 1 ? `translateY(${(1 - t) * d}px)` : undefined });

/* ── icons (inline SVG, zero emojis) ───────────────────────────────── */

const ShieldIcon: React.FC<{ color: string; size?: number }> = ({ color, size = 18 }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
        <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
        <path d="M9 12l2 2 4-4" />
    </svg>
);

const AlertIcon: React.FC<{ color: string; size?: number }> = ({ color, size = 18 }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
        <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
        <line x1="12" y1="9" x2="12" y2="13" />
        <line x1="12" y1="17" x2="12.01" y2="17" />
    </svg>
);

/* ── Scene 1: problem — a real rls-check run ───────────────────────── */

const H_PROBLEM = "Fast code. Wide-open tables.";

/* rls-check's own finding line: `[critical] rls-disabled  <schema.table>`. */
const OPEN_TABLES = ["public.orders", "public.customers", "public.authors", "public.order_items"];

const Problem: React.FC = () => {
    const frame = useCurrentFrame();
    const { x, y, w, format } = useBodyFor(H_PROBLEM);
    const tall = format === "tall";
    const size = content(format);

    /* One finding per word of "That happens all the time now." */
    const rowAt = [
        useCue({ line: "problem", word: "happens", plus: -4 }) ?? 9999,
        useCue({ line: "problem", word: "all", plus: -4 }) ?? 9999,
        useCue({ line: "problem", word: "time", plus: -4 }) ?? 9999,
        useCue({ line: "problem", word: "now.", plus: -4 }) ?? 9999,
    ];
    const atSummary = useCue({ line: "problem", word: "writing", plus: -4 }) ?? 9999;
    const atDisabled = useCue({ line: "problem", word: "trusting", plus: -4 }) ?? 9999;
    const atExit = useCue({ line: "problem", word: "production", plus: -4 }) ?? 9999;

    const summaryT = ramp(frame, atSummary, 16, ENTER);
    const disabledT = ramp(frame, atDisabled, 14, ENTER);
    const exitT = ramp(frame, atExit, 14, ENTER);

    const row = (text: React.ReactNode, at: number, color: string = INK.copy) => {
        const t = ramp(frame, at, 8, ENTER);
        if (frame < at) return null;
        return <div style={{ color, opacity: t, whiteSpace: "pre" }}>{text}</div>;
    };

    return (
        <>
            <Headline text={H_PROBLEM} at={2} accent={CYAN} mark={["Wide-open", "tables"]} />
            <Body x={x} y={y} w={w}>
                <Window title="zsh · rls-check" at={-4} accent={CORAL} pad={tall ? "16px 22px" : "20px 28px"}>
                    <Prompt command="npx @corabase/rls-check" at={0} size={size} rate={0.4} />
                    <div style={{ fontFamily: FONT.mono, fontSize: size, lineHeight: 1.6, marginTop: 6 }}>
                        {row(<><span style={{ color: INK.muted }}>{"Database  "}</span>localhost:5432/acme</>, 12)}
                        {row(<><span style={{ color: INK.muted }}>{"Scanned   "}</span>2 schemas · 9 tables · 0 policies · 15 checks</>, 16)}
                    </div>

                    {/* Findings, one per word */}
                    <div style={{ fontFamily: FONT.mono, fontSize: size, lineHeight: 1.75, marginTop: tall ? 12 : 16 }}>
                        {OPEN_TABLES.map((t, i) => {
                            const o = ramp(frame, rowAt[i], 14, ENTER);
                            return (
                                <div key={t} style={{ ...arrive(o, 8), whiteSpace: "pre" }}>
                                    <span style={{ color: CORAL }}>[critical]</span>
                                    <span style={{ color: INK.high }}> rls-disabled  </span>
                                    <span style={{ color: CYAN }}>{t}</span>
                                </div>
                            );
                        })}
                    </div>

                    {/* Summary */}
                    <div
                        style={{
                            marginTop: tall ? 14 : 18,
                            padding: tall ? "12px 16px" : "14px 20px",
                            borderRadius: RADIUS.lg,
                            border: `1.5px solid ${CORAL_SOFT}`,
                            background: "rgba(251,80,102,0.10)",
                            fontFamily: FONT.mono,
                            fontSize: size,
                            lineHeight: 1.6,
                            ...arrive(summaryT, 8),
                        }}
                    >
                        <div style={{ display: "flex", alignItems: "center", gap: 12, whiteSpace: "pre" }}>
                            <AlertIcon color={CORAL} size={size} />
                            <span style={{ color: CORAL, fontWeight: 600 }}>critical 9</span>
                            <span style={{ color: INK.muted }}>{tall ? "  high 0   medium 0" : "  high 0   medium 0   low 0   info 0"}</span>
                        </div>
                        <div style={{ color: INK.copy, ...arrive(disabledT, 6) }}>9 of 9 tables have row-level security disabled</div>
                        <div style={{ color: INK.high, fontWeight: 600, ...arrive(exitT, 6) }}>Exit code 1</div>
                    </div>
                </Window>
            </Body>
        </>
    );
};

/* ── Scene 2: schema — defineTable -> the policy it compiles to ────── */

const H_SCHEMA = "Security lives in Postgres.";

/* `col.*` as packages/types/src/schema spells it; `rls` is required (table.ts). */
const TABLE_CODE_WIDE = `export const orders = defineTable("orders", {
  columns: {
    id: col.uuid().primaryKey().defaultRandom(),
    customer_id: col.text().notNull(),
    status: col.enum(["open", "paid", "shipped"]),
    total: col.numeric({ precision: 10, scale: 2 }),
  },
  rls: [
    { name: "own_orders", operation: "select",
      ownerField: "customer_id" },
  ],
});`;

const TABLE_CODE_TALL = `export const orders = defineTable("orders", {
  columns: {
    id: col.uuid().primaryKey().defaultRandom(),
    customer_id: col.text().notNull(),
  },
  rls: [{ name: "own_orders", operation: "select",
          ownerField: "customer_id" }],
});`;

/* The compiler's text for that rule (policyToPostgres.ts + the DDL's
   ENABLE line), broken across lines. */
const POLICY_WIDE = `ALTER TABLE "public"."orders" ENABLE ROW LEVEL SECURITY;

CREATE POLICY "own_orders" ON "public"."orders"
  AS PERMISSIVE FOR SELECT TO "public"
  USING ((customer_id)::text = (SELECT cora.uid()));`;

const POLICY_TALL = `CREATE POLICY "own_orders" ON "public"."orders"
  AS PERMISSIVE FOR SELECT TO "public"
  USING ((customer_id)::text = (SELECT cora.uid()));`;

const Schema: React.FC = () => {
    const frame = useCurrentFrame();
    const { x, y, w, format } = useBodyFor(H_SCHEMA);
    const tall = format === "tall";
    const size = tall ? 22 : 18;
    const code = tall ? TABLE_CODE_TALL : TABLE_CODE_WIDE;
    const nLines = code.split("\n").length;
    /* The rls block: the last lines but the closing one. */
    const rlsFirst = tall ? 5 : 7;
    const rlsCount = tall ? 2 : 4;

    const atSecurity = useCue({ line: "schema", word: "security", plus: -4 }) ?? 9999;
    const atEvery = useCue({ line: "schema", word: "every", plus: -4 }) ?? 9999;
    const atRead = useCue({ line: "schema", word: "read", plus: -4 }) ?? 9999;

    /* The file types in across "Corabase is an open source backend for Postgres". */
    const step = Math.round(66 / nLines);
    const sqlT = ramp(frame, atSecurity, 16, ENTER);
    const markT = ramp(frame, atEvery, 14, ENTER);
    const cardT = ramp(frame, atEvery + 6, 16, ENTER);
    const cleanT = ramp(frame, atRead, 12, SHIFT);

    return (
        <>
            <Headline text={H_SCHEMA} at={-6} accent={CYAN} mark={["Postgres"]} />
            <Body x={x} y={y} w={w}>
                <div style={{ display: "flex", flexDirection: tall ? "column" : "row", gap: tall ? 8 : 24, alignItems: "stretch" }}>
                    <div style={{ flex: tall ? undefined : 1.05 }}>
                        <Editor file="backend/schema/orders.ts" code={code} size={size} at={-8} step={step} accent={CYAN}>
                            {/* "every table has to say who can read it": the rls block */}
                            <div
                                style={{
                                    position: "absolute",
                                    left: -8,
                                    right: 12,
                                    top: rlsFirst * size * 1.65,
                                    height: rlsCount * size * 1.65,
                                    borderRadius: RADIUS.md,
                                    borderLeft: `3px solid ${CYAN}`,
                                    background: "rgba(54,204,214,0.10)",
                                    opacity: markT,
                                }}
                            />
                        </Editor>
                    </div>

                    <div style={{ flex: tall ? undefined : 1, display: "flex", flexDirection: "column", gap: tall ? 8 : 18 }}>
                        <div style={arrive(sqlT, 10)}>
                            <Editor file="compiled · Postgres policy" code={tall ? POLICY_TALL : POLICY_WIDE} size={size} at={atSecurity + 2} step={4} accent={GREEN} sql />
                        </div>

                        <div
                            style={{
                                borderRadius: RADIUS.xl,
                                border: `1.5px solid ${tint(cleanT, CORAL_SOFT, GREEN)}`,
                                background: "rgba(8,9,10,0.86)",
                                padding: tall ? "10px 18px" : "18px 24px",
                                display: "flex",
                                alignItems: "center",
                                justifyContent: "space-between",
                                ...arrive(cardT, 10),
                            }}
                        >
                            <div>
                                <div style={{ fontFamily: FONT.mono, fontSize: chrome(format), letterSpacing: "0.08em", color: INK.muted }}>
                                    cora db push → rls-check
                                </div>
                                <div style={{ marginTop: 8, fontFamily: FONT.mono, fontWeight: 600, fontSize: 24 }}>
                                    <Swap
                                        at={atRead}
                                        from={<span style={{ color: CORAL }}>critical 9 · Exit code 1</span>}
                                        to={<span style={{ color: GREEN }}>critical 0 · Exit code 0</span>}
                                    />
                                </div>
                            </div>
                            <div style={{ opacity: cleanT, transform: `scale(${0.9 + 0.1 * cleanT})` }}>
                                <ShieldIcon color={GREEN} size={tall ? 34 : 36} />
                            </div>
                        </div>
                    </div>
                </div>
            </Body>
        </>
    );
};

/* ── Scene 3: panel — five surfaces, then the admin panel ──────────── */

const H_PANEL = "API and panel from one file.";

const SURFACES: [label: string, word: string][] = [
    ["Typed REST API", "typed"],
    ["Realtime", "realtime,"],
    ["Auth", "auth,"],
    ["Storage", "storage,"],
    ["Functions", "functions."],
];

/* studio.mp4 (2560×1600): the frame shows its editor and results only, from
   x 640 and below the toolbar — the toolbar names the old demo database and
   the schema tree an old schema. It starts at 12.5 s (the query half typed),
   its results land 3.5 s in, and it ends before the record view opens at 18 s.
   The results' columns start every 300px from x 736 and their rows end at
   y 1485; the tall frame holds the first four columns and those rows, so the
   type is read (at the footage's whole width it is a third the size). */
const STUDIO = { srcW: 2560, srcH: 1600, cropX: 640, cropTop: 96, cropBottom: 1565, from: 375, resultsAt: 105, tall: { w: 1270, bottom: 1485 } };

const Panel: React.FC = () => {
    const frame = useCurrentFrame();
    const { x, y, w, format } = useBodyFor(H_PANEL);
    const tall = format === "tall";
    const size = content(format);

    const pillAt = SURFACES.map(([, word]) => useCue({ line: "panel", word, plus: -4 }) ?? 9999);
    const atAdmin = useCue({ line: "panel", word: "admin", plus: -4 }) ?? 9999;
    const atCms = useCue({ line: "panel", word: "CMS", plus: -4 }) ?? 9999;
    const atStudio = useCue({ line: "panel", word: "Studio", plus: -6 }) ?? 9999;
    const atRls = useCue({ line: "panel", word: "obeys", plus: -4 }) ?? 9999;

    const windowT = ramp(frame, atAdmin, 18, ENTER);
    const cmsTab = ramp(frame, atCms, 14, ENTER);
    const studioTab = ramp(frame, atStudio, 14, ENTER);
    const studioBlend = ramp(frame, atStudio, 14, SHIFT);
    const rlsT = ramp(frame, atRls, 14, ENTER);

    const frameH = tall ? 410 : 470;
    const barH = tall ? 54 : 48;
    const boxW = w - 3;
    const videoH = frameH - barH - 3;
    const s = boxW / (tall ? STUDIO.tall.w : STUDIO.srcW - STUDIO.cropX);
    const studioStart = Math.max(0, atStudio - 4);
    const pan = ramp(frame, studioStart + STUDIO.resultsAt, 14, SHIFT);
    const panEnd = (tall ? STUDIO.tall.bottom : STUDIO.cropBottom) - videoH / s;
    const top = STUDIO.cropTop + pan * (panEnd - STUDIO.cropTop);

    const tab = (label: string, t: number, active: number) => (
        <span
            style={{
                fontFamily: FONT.mono,
                fontWeight: 600,
                fontSize: size,
                padding: "4px 12px",
                borderRadius: 6,
                background: tint(active, "rgba(54,204,214,0)", "rgba(54,204,214,0.16)"),
                color: tint(active, INK.muted, CYAN),
                ...arrive(t, 6),
            }}
        >
            {label}
        </span>
    );

    return (
        <>
            <Headline text={H_PANEL} at={-6} accent={CYAN} mark={["one", "file"]} />
            <Body x={x} y={y} w={w}>
                {/* One definition → the surfaces it gives, item by item */}
                <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: tall ? 10 : 12, marginBottom: tall ? 16 : 20 }}>
                    <div
                        style={{
                            padding: tall ? "8px 14px" : "8px 16px",
                            borderRadius: RADIUS.lg,
                            border: `1px solid ${SURFACE.hairlineStrong}`,
                            background: SURFACE.well,
                            fontFamily: FONT.mono,
                            fontSize: size,
                            color: INK.high,
                            borderBottom: `2px solid ${CYAN}`,
                        }}
                    >
                        backend/schema/orders.ts
                    </div>
                    <span style={{ fontFamily: FONT.mono, fontSize: size, color: INK.muted, opacity: ramp(frame, pillAt[0], 10, ENTER) }}>→</span>
                    {SURFACES.map(([label], i) => (
                        <div
                            key={label}
                            style={{
                                padding: tall ? "7px 14px" : "8px 16px",
                                borderRadius: 99,
                                border: `1px solid ${SURFACE.hairlineStrong}`,
                                background: SURFACE.sheet,
                                fontFamily: FONT.mono,
                                fontSize: size,
                                color: INK.high,
                                ...arrive(ramp(frame, pillAt[i], 14, ENTER), 8),
                            }}
                        >
                            <span style={{ color: CYAN, marginRight: 8 }}>•</span>
                            {label}
                        </div>
                    ))}
                </div>

                {/* The admin panel: real footage, CMS then Studio */}
                <div
                    style={{
                        position: "relative",
                        width: "100%",
                        height: frameH,
                        borderRadius: RADIUS.xl,
                        overflow: "hidden",
                        border: `1.5px solid ${SURFACE.hairlineStrong}`,
                        background: SURFACE.well,
                        ...arrive(windowT, 14),
                    }}
                >
                    <div
                        style={{
                            position: "relative",
                            zIndex: 3,
                            height: barH,
                            boxSizing: "border-box",
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            padding: "0 16px",
                            background: SURFACE.sheet,
                            borderBottom: `1px solid ${SURFACE.hairline}`,
                        }}
                    >
                        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                            {tab(tall ? "CMS" : "Corabase CMS", cmsTab, 1 - studioBlend)}
                            {tab(tall ? "Studio" : "Corabase Studio", studioTab, studioBlend)}
                        </div>
                        <div
                            style={{
                                display: "flex",
                                alignItems: "center",
                                gap: 8,
                                padding: "4px 12px",
                                borderRadius: 99,
                                background: "rgba(52,211,153,0.14)",
                                border: `1px solid ${GREEN}`,
                                ...arrive(rlsT, 6),
                            }}
                        >
                            <ShieldIcon color={GREEN} size={size - 2} />
                            <span style={{ fontFamily: FONT.mono, fontSize: size, color: GREEN }}>row-level security</span>
                        </div>
                    </div>

                    <div style={{ position: "relative", width: "100%", height: videoH, overflow: "hidden" }}>
                        {frame >= atAdmin && (
                            <div style={{ position: "absolute", inset: 0, opacity: 1 - studioBlend }}>
                                <Sequence from={atAdmin} layout="none">
                                    <OffthreadVideo
                                        src={staticFile("demo/panel.mp4")}
                                        muted
                                        style={{ width: "100%", height: "100%", objectFit: "cover", objectPosition: "top left" }}
                                    />
                                </Sequence>
                            </div>
                        )}
                        {frame >= studioStart && (
                            <div style={{ position: "absolute", inset: 0, opacity: studioBlend }}>
                                <Sequence from={studioStart} layout="none">
                                    <OffthreadVideo
                                        src={staticFile("demo/studio.mp4")}
                                        startFrom={STUDIO.from}
                                        muted
                                        style={{
                                            position: "absolute",
                                            left: -STUDIO.cropX * s,
                                            top: -top * s,
                                            width: STUDIO.srcW * s,
                                            height: STUDIO.srcH * s,
                                            maxWidth: "none",
                                        }}
                                    />
                                </Sequence>
                            </div>
                        )}
                    </div>
                </div>
            </Body>
        </>
    );
};

/* ── Scene 4: agents — scoped keys, the review queue, Claude ───────── */

const H_AGENTS = "Agents play by your rules.";

/* The Claude screenshots are 1568×680; their top 56px is the app's title
   bar, which still reads the old name, so the frame starts under it. The
   plan's Save button sits at (1484, 115) and is 53×32. The frame holds
   `view` of its width, so the table is read rather than seen: its first six
   columns, then, once the plan is up, it slides along the plan bar to that
   Save. 896 puts both ends on a column's edge; `end` is the row line the
   frame stops on. */
const SHOT = { w: 1568, h: 680, cropTop: 56, save: { x: 1484, y: 115, w: 53, h: 32 }, view: 896, end: { wide: 490, tall: 435 } };

const Agents: React.FC = () => {
    const frame = useCurrentFrame();
    const { x, y, w, format } = useBodyFor(H_AGENTS);
    const tall = format === "tall";
    const size = content(format);
    const eyebrow = chrome(format);

    const atScoped = useCue({ line: "agents", word: "scoped", plus: -4 }) ?? 9999;
    const atKeys = useCue({ line: "agents", word: "keys,", plus: -4 }) ?? 9999;
    const atWrites = useCue({ line: "agents", word: "writes", plus: -4 }) ?? 9999;
    const atStaged = useCue({ line: "agents", word: "staged", plus: -4 }) ?? 9999;
    const atHuman = useCue({ line: "agents", word: "human", plus: -4 }) ?? 9999;
    const atReal = useCue({ line: "agents", word: "real", plus: -4 }) ?? 9999;
    const atClaude = useCue({ line: "agents", word: "Claude,", plus: -4 }) ?? 9999;
    const atNothing = useCue({ line: "agents", word: "nothing", plus: -4 }) ?? 9999;
    const atConfirm = useCue({ line: "agents", word: "confirm.", plus: -4 }) ?? 9999;

    const leftW = tall ? w : 470;
    const shotW = tall ? w - 3 : w - leftW - 22 - 3;
    const s = shotW / SHOT.view;
    const shotH = (SHOT.end[format] - SHOT.cropTop) * s;
    const planBlend = ramp(frame, atNothing, 14, SHIFT);
    const slide = ramp(frame, atNothing + 12, 20, SHIFT) * (SHOT.w - SHOT.view);
    const ringT = ramp(frame, atConfirm, 14, ENTER);

    const card = (children: React.ReactNode, t: number): React.ReactNode => (
        <div
            style={{
                flex: 1,
                borderRadius: RADIUS.xl,
                border: `1px solid ${SURFACE.hairlineStrong}`,
                background: SURFACE.sheet,
                padding: tall ? "16px 18px" : "20px 22px",
                display: "flex",
                flexDirection: "column",
                gap: 12,
                ...arrive(t, 10),
            }}
        >
            {children}
        </div>
    );
    const label = (text: string, color: string) => (
        <div style={{ display: "flex", alignItems: "center", gap: 10, fontFamily: FONT.mono, fontSize: eyebrow, letterSpacing: "0.14em", color: TONE.base.eyebrow }}>
            <span style={{ width: 6, height: 6, borderRadius: 99, background: color }} />
            {text}
        </div>
    );

    return (
        <>
            <Headline text={H_AGENTS} at={-6} accent={AMBER} mark={["your", "rules"]} />
            <Body x={x} y={y} w={w}>
                <div style={{ display: "flex", flexDirection: tall ? "column" : "row", gap: tall ? 14 : 22, alignItems: "stretch" }}>
                    <div style={{ width: leftW, display: "flex", flexDirection: tall ? "row" : "column", gap: tall ? 12 : 16 }}>
                        {card(
                            <>
                                {label("AGENT KEY", CYAN)}
                                <div style={{ fontFamily: FONT.mono, fontSize: size, color: INK.high, ...arrive(ramp(frame, atScoped, 14, ENTER), 6) }}>
                                    data:read:articles
                                </div>
                                <div
                                    style={{
                                        padding: "8px 12px",
                                        borderRadius: RADIUS.md,
                                        background: "rgba(251,80,102,0.12)",
                                        border: `1px solid rgba(251,80,102,0.35)`,
                                        fontFamily: FONT.mono,
                                        fontSize: size,
                                        color: CORAL,
                                        ...arrive(ramp(frame, atKeys, 14, ENTER), 6),
                                    }}
                                >
                                    write → 403 SCOPE_MISSING
                                </div>
                            </>,
                            1,
                        )}
                        {card(
                            <>
                                {label("REVIEW QUEUE", AMBER)}
                                <div style={{ fontFamily: FONT.mono, fontSize: size, color: INK.high }}>
                                    status: <span style={{ color: INK.copy, textDecoration: "line-through" }}>paid</span>{" "}
                                    <span style={{ color: INK.muted }}>→</span> <span style={{ color: AMBER }}>refunded</span>
                                </div>
                                <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center" }}>
                                    <span
                                        style={{
                                            padding: "4px 10px",
                                            borderRadius: 6,
                                            background: "rgba(245,158,11,0.16)",
                                            color: AMBER,
                                            fontFamily: FONT.mono,
                                            fontSize: size,
                                            ...arrive(ramp(frame, atStaged, 14, ENTER), 6),
                                        }}
                                    >
                                        cora.staged_changes
                                    </span>
                                    <span style={{ fontFamily: FONT.mono, fontSize: size, color: GREEN, ...arrive(ramp(frame, atHuman, 14, ENTER), 6) }}>
                                        → a person approves
                                    </span>
                                </div>
                            </>,
                            ramp(frame, atWrites, 16, ENTER),
                        )}
                    </div>

                    {/* The admin table inside Claude */}
                    <div
                        style={{
                            flex: tall ? undefined : 1,
                            borderRadius: RADIUS.xl,
                            border: `1.5px solid ${tint(planBlend, SURFACE.hairlineStrong, GREEN_SOFT)}`,
                            background: SURFACE.well,
                            overflow: "hidden",
                            ...arrive(ramp(frame, atReal, 18, ENTER), 14),
                        }}
                    >
                        <div
                            style={{
                                display: "flex",
                                alignItems: "center",
                                justifyContent: "space-between",
                                gap: 12,
                                padding: "10px 16px",
                                background: SURFACE.sheet,
                                borderBottom: `1px solid ${SURFACE.hairline}`,
                            }}
                        >
                            <span style={{ fontFamily: FONT.mono, fontSize: eyebrow, color: INK.copy, ...arrive(ramp(frame, atClaude, 14, ENTER), 4) }}>
                                claude.ai · <span style={{ color: CYAN }}>app.corabase.dev/mcp</span>
                            </span>
                            <span
                                style={{
                                    fontFamily: FONT.mono,
                                    fontWeight: 600,
                                    fontSize: size,
                                    padding: "3px 12px",
                                    borderRadius: 99,
                                    background: tint(planBlend, "rgba(54,204,214,0.14)", "rgba(52,211,153,0.16)"),
                                    color: tint(planBlend, CYAN, GREEN),
                                }}
                            >
                                <Swap at={atNothing} from="show_table" to="saves on confirm" align="end" />
                            </span>
                        </div>
                        <div style={{ position: "relative", width: shotW, height: shotH, background: "#0D0F12", overflow: "hidden" }}>
                            {[
                                { src: "claude/1-table.png", o: 1 - planBlend },
                                { src: "claude/2-edit-plan.png", o: planBlend },
                            ].map((shot) => (
                                <Img
                                    key={shot.src}
                                    src={staticFile(shot.src)}
                                    style={{ position: "absolute", left: -slide * s, top: -SHOT.cropTop * s, width: SHOT.w * s, height: SHOT.h * s, maxWidth: "none", opacity: shot.o }}
                                />
                            ))}
                            {/* "until you confirm": the Save the plan waits on */}
                            <div
                                style={{
                                    position: "absolute",
                                    left: (SHOT.save.x - slide) * s - 6,
                                    top: (SHOT.save.y - SHOT.cropTop) * s - 6,
                                    width: SHOT.save.w * s + 12,
                                    height: SHOT.save.h * s + 12,
                                    borderRadius: 10,
                                    border: `2px solid ${GREEN}`,
                                    opacity: ringT,
                                    transform: `scale(${1.15 - 0.15 * ringT})`,
                                }}
                            />
                        </div>
                    </div>
                </div>
            </Body>
        </>
    );
};

/* ── Scene 5: cloud — self-host first, then Cloud, then the catch ──── */

const H_CLOUD = "Self-host MIT, or Cloud.";

const Cloud: React.FC = () => {
    const frame = useCurrentFrame();
    const { x, y, w, format } = useBodyFor(H_CLOUD);
    const tall = format === "tall";
    const size = content(format);
    const eyebrow = chrome(format);

    const atLicensed = useCue({ line: "cloud", word: "licensed,", plus: -4 }) ?? 9999;
    const atPostgres = useCue({ line: "cloud", word: "Postgres", plus: -4 }) ?? 9999;
    const atSame = useCue({ line: "cloud", word: "same", plus: -4 }) ?? 9999;
    const atDedicated = useCue({ line: "cloud", word: "dedicated", plus: -4 }) ?? 9999;
    const atSeat = useCue({ line: "cloud", word: "per-seat", plus: -4 }) ?? 9999;
    const atClean = useCue({ line: "cloud", word: "clean", plus: -4 }) ?? 9999;
    const atCatch = useCue({ line: "cloud", word: "catch:", plus: -4 }) ?? 9999;
    const atPrivate = useCue({ line: "cloud", word: "private", plus: -4 }) ?? 9999;
    const atRequest = useCue({ line: "cloud", word: "request", plus: -4 }) ?? 9999;

    const catchT = ramp(frame, atCatch, 14, SHIFT);

    const bullet = (text: React.ReactNode, color: string, at: number, sub?: string) => (
        <div style={{ ...arrive(ramp(frame, at, 14, ENTER), 8) }}>
            <div style={{ display: "flex", alignItems: "baseline", gap: 12, fontFamily: FONT.body, fontSize: tall ? 24 : 22, color: INK.high }}>
                <span style={{ fontFamily: FONT.mono, color, fontWeight: 600 }}>✓</span>
                <span>{text}</span>
            </div>
            {sub && <div style={{ marginTop: 4, marginLeft: tall ? 30 : 28, fontFamily: FONT.mono, fontSize: size, color: INK.copy }}>{sub}</div>}
        </div>
    );
    const head = (dot: string, title: string, right: React.ReactNode) => (
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, paddingBottom: 14, borderBottom: `1px solid ${SURFACE.hairline}` }}>
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                <span style={{ width: 7, height: 7, borderRadius: 99, background: dot }} />
                <span style={{ fontFamily: FONT.mono, fontWeight: 600, fontSize: eyebrow + 2, letterSpacing: "0.14em", color: INK.high }}>{title}</span>
            </div>
            {right}
        </div>
    );
    const cardStyle: React.CSSProperties = {
        flex: 1,
        borderRadius: RADIUS.xl,
        background: "rgba(17,19,22,0.92)",
        padding: tall ? "20px 22px" : "26px 30px",
        display: "flex",
        flexDirection: "column",
    };

    return (
        <>
            <Headline text={H_CLOUD} at={-6} accent={GREEN} mark={["Cloud"]} />
            <Body x={x} y={y} w={w}>
                <div style={{ display: "flex", flexDirection: tall ? "column" : "row", gap: tall ? 16 : 24, alignItems: "stretch" }}>
                    {/* Self-host, MIT */}
                    <div style={{ ...cardStyle, border: `1px solid ${SURFACE.hairlineStrong}` }}>
                        {head(CYAN, "SELF-HOST · MIT", <span style={{ fontFamily: FONT.mono, fontSize: size, color: INK.copy }}>github.com/corabase/corabase</span>)}
                        <div style={{ marginTop: 18, display: "flex", flexDirection: "column", gap: tall ? 12 : 16 }}>
                            {bullet("Backend, CMS and Studio, all MIT", CYAN, atLicensed)}
                            {bullet("Any Postgres you already have", CYAN, atPostgres, "DATABASE_URL=postgres://…")}
                        </div>
                    </div>

                    {/* Corabase Cloud */}
                    <div
                        style={{
                            ...cardStyle,
                            border: `1px solid ${tint(catchT, GREEN_SOFT, AMBER)}`,
                            ...arrive(ramp(frame, atSame, 18, ENTER), 12),
                        }}
                    >
                        {head(
                            GREEN,
                            "CORABASE CLOUD",
                            <span
                                style={{
                                    fontFamily: FONT.mono,
                                    fontWeight: 600,
                                    fontSize: size,
                                    padding: "3px 12px",
                                    borderRadius: 99,
                                    background: "rgba(245,158,11,0.16)",
                                    color: AMBER,
                                    ...arrive(ramp(frame, atPrivate, 14, ENTER), 6),
                                }}
                            >
                                PRIVATE BETA
                            </span>,
                        )}
                        <div style={{ marginTop: 12, fontFamily: FONT.mono, fontSize: size, color: INK.copy }}>
                            the same image, <span style={{ color: INK.high }}>run for you</span>
                        </div>
                        <div style={{ marginTop: 16, display: "flex", flexDirection: "column", gap: tall ? 12 : 14 }}>
                            {bullet("A dedicated database per project", GREEN, atDedicated)}
                            {bullet("No per-seat pricing", GREEN, atSeat)}
                            {bullet("A clean exit", GREEN, atClean, "cora cloud db backup download")}
                        </div>
                        <div style={{ marginTop: tall ? 16 : 20, display: "flex" }}>
                            <div
                                style={{
                                    padding: tall ? "10px 20px" : "10px 22px",
                                    borderRadius: RADIUS.lg,
                                    background: INK.high,
                                    color: GROUND.base,
                                    fontFamily: FONT.body,
                                    fontWeight: 600,
                                    fontSize: tall ? 24 : 22,
                                    ...arrive(ramp(frame, atRequest, 14, ENTER), 8),
                                }}
                            >
                                Request access
                            </div>
                        </div>
                    </div>
                </div>
            </Body>
        </>
    );
};

const Close: React.FC = () => null;

export const INTRO_FILM: FilmSpec = checkFilm({
    id: "intro",
    number: 0,
    title: "Corabase — Product Introduction",
    accent: CYAN,
    backdrop: "neat",
    palette: "dawn",
    endCommand: "pnpm dlx @corabase/cli init",
    script: SCRIPT,
    toCorner: { line: "hook", end: true, plus: 2 },
    close: { line: "close", plus: -2 },
    scenes: [
        { id: "problem", at: { line: "problem", plus: -26 }, render: Problem, roll: 0.24 },
        { id: "schema", at: { line: "schema", plus: 0 }, render: Schema, roll: 0.52, ground: GROUND.claim, reveal: 0.65 },
        { id: "panel", at: { line: "panel", plus: 0 }, render: Panel, roll: 0.72 },
        { id: "agents", at: { line: "agents", plus: 0 }, render: Agents, roll: 0.36 },
        { id: "cloud", at: { line: "cloud", plus: 0 }, render: Cloud, roll: 0.16, bright: true },
        { id: "close", at: { line: "close", plus: 24 }, render: Close, roll: 0.48 },
    ],
});
