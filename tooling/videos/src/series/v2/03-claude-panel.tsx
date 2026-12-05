import React from "react";
import { Img, staticFile, useCurrentFrame } from "remotion";
import { ENTER, ramp, SHIFT } from "../../components/motion";
import { Dot } from "../../components/Type";
import { CHROMA, FONT, FRAME, GROUND, INK, PRIMARY, RADIUS, SURFACE, TRACKING } from "../../theme";
import { Body, checkFilm, Headline, lines, Swap, tint, TYPE_FLOOR, useBodyFor, useCue, type FilmSpec } from "../kit";

/**
 * 03 — YOUR ADMIN PANEL INSIDE CLAUDE.
 *
 * Stop vibe-coding disposable internal dashboards and stop letting an
 * assistant change production rows blind, in plain text. Add Corabase's
 * hosted connector (`https://app.corabase.dev/mcp`) to Claude, open your live
 * admin table right inside the chat (`show_table`), let Claude build an
 * interactive app over live rows (`show_app`), and see the plan of every
 * write (`write`, `deploy`, `cron`) before it runs — as your own Corabase
 * account, with only the access it has.
 *
 * Proof: docs/hosted-mcp-connector.md, docs/claude-directory/SUBMISSION.md,
 * website/src/content/docs/docs/ai/corabase-connector.md (`cora cloud connect`).
 *
 * Real product assets: `public/claude/1-table.png`, `2-edit-plan.png` and
 * `3-switches-and-stats.png`, captured in Claude against Corabase Cloud
 * (SongBuzz's `songs` table). Their title bar still carries the old name, so
 * every use crops it off (`Shot`).
 */

const ACCENT = CHROMA.cyan;
const CORAL = CHROMA.coral;
const GREEN = "#34D399";
const AMBER = "#F59E0B";

const SCRIPT = lines([
    ["hook", "Internal dashboards: teams vibe-code dozens of them, and they break the next time somebody renames a column."],
    ["blind", "Meanwhile, AI assistants edit production rows blind, in plain text."],
    ["open", "Connect Corabase to Claude, ask for your data, and your real admin table opens inside the chat, with live search, filters, and forms."],
    ["app", "Need a custom view? Ask Claude to build an interactive app over those records and run it right there."],
    ["confirm", "Every edit, deploy, rollback, or cron trigger shows the exact plan first and waits for your click. And it all runs signed in as you, with only the access you already have."],
    ["close", "Use it on Corabase Cloud from a laptop or a phone, or link any self-hosted server with one command."],
]);

/** The local frame a word of a line is said, four frames early; far away while unsaid. */
function useWord(line: string, word: string, plus = -4): number {
    return useCue({ line, word, plus }) ?? 9999;
}

/** An arrival: opacity and a short rise, from one ENTER ramp. */
function arrive(t: number, distance = 12): React.CSSProperties {
    return { opacity: t, transform: t < 1 ? `translateY(${(1 - t) * distance}px)` : undefined };
}

/* ── inline icons (no emojis) ───────────────────────────────────────── */

const LockIcon: React.FC<{ color: string; size?: number }> = ({ color, size = 18 }) => (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <rect x="4" y="9" width="12" height="8.5" rx="2.2" stroke={color} strokeWidth="1.7" />
        <path d="M6.8 9V6.5a3.2 3.2 0 1 1 6.4 0V9" stroke={color} strokeWidth="1.7" strokeLinecap="round" />
    </svg>
);

const SparkIcon: React.FC<{ color: string; size?: number }> = ({ color, size = 16 }) => (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <path d="M10 2.5 11.9 8.1 17.5 10l-5.6 1.9L10 17.5l-1.9-5.6L2.5 10l5.6-1.9L10 2.5Z" stroke={color} strokeWidth="1.6" strokeLinejoin="round" />
    </svg>
);

/* ── the captures ───────────────────────────────────────────────────── */

/** The captures' native width, and the height of the title bar cropped off. */
const SHOT_W = 1568;
const SHOT_BAR = 56;

/** A capture from Claude at `scale`, its title bar cropped off the top;
 *  `shift` slides it left by that many of its own pixels. */
const Shot: React.FC<{ file: string; scale: number; opacity?: number; shift?: number }> = ({ file, scale, opacity = 1, shift = 0 }) => (
    <Img
        src={staticFile(`claude/${file}`)}
        style={{ position: "absolute", left: -shift * scale, top: -SHOT_BAR * scale, width: SHOT_W * scale, height: "auto", maxWidth: "none", opacity }}
    />
);

/** A small eyebrow inside a card: tracked mono at the chrome size. */
const Eyebrow: React.FC<{ children: React.ReactNode; color?: string; size: number }> = ({ children, color = INK.muted, size }) => (
    <span style={{ fontFamily: FONT.mono, fontSize: size, letterSpacing: TRACKING.eyebrow, textTransform: "uppercase", color }}>{children}</span>
);

/* ── scenes ─────────────────────────────────────────────────────────── */

const ORDERS = ["#4821", "#4819", "#4815", "#4812"];

/** The hazard, said as it happens: an assistant's plain-text SQL on the left,
 *  production rows it rewrites on the right, nothing shown first. */
const Blind: React.FC = () => {
    const frame = useCurrentFrame();
    const H = "Never edit prod blind.";
    const { x, y, w, format } = useBodyFor(H);
    const tall = format === "tall";
    const floor = TYPE_FLOOR[format];

    const chatAt = useWord("blind", "assistants");
    const editAt = useWord("blind", "edit");
    const prodAt = useWord("blind", "production");
    const rowsAt = useWord("blind", "rows");
    const blindAt = useWord("blind", "blind");
    const plainAt = useWord("blind", "plain");

    const chatIn = ramp(frame, chatAt, 16, ENTER);
    const prodIn = ramp(frame, prodAt, 16, ENTER);
    const code = tall ? 24 : 24;

    const card: React.CSSProperties = {
        flex: 1,
        borderRadius: FRAME.radius,
        background: SURFACE.sheet,
        border: `1px solid ${SURFACE.hairlineStrong}`,
        padding: tall ? "20px 24px" : "24px 28px",
    };

    const misses = [
        { text: "No plan shown", at: blindAt },
        { text: "Plain text, no review", at: plainAt },
    ];

    return (
        <>
            <Headline text={H} at={0} accent={ACCENT} mark={["blind."]} />
            <Body x={x} y={y} w={w}>
                <div style={{ display: "flex", flexDirection: tall ? "column" : "row", gap: tall ? 18 : 28, alignItems: "stretch" }}>
                    {/* Left: what the assistant sends — SQL as chat text. */}
                    <div style={{ ...card, ...arrive(chatIn, 14) }}>
                        <div style={{ marginBottom: tall ? 14 : 18 }}>
                            <Eyebrow size={floor.chrome}>AI assistant · chat</Eyebrow>
                        </div>
                        <div
                            style={{
                                borderRadius: RADIUS.lg,
                                background: SURFACE.well,
                                border: `1px solid ${SURFACE.hairline}`,
                                padding: tall ? "16px 20px" : "20px 24px",
                                fontFamily: FONT.mono,
                                fontSize: code,
                                lineHeight: 1.6,
                                minHeight: code * 1.6 * 2,
                            }}
                        >
                            <div style={{ color: CORAL, ...arrive(ramp(frame, editAt, 14, ENTER), 8) }}>UPDATE orders</div>
                            <div style={{ color: INK.high, ...arrive(ramp(frame, editAt + 6, 14, ENTER), 8) }}>SET status = &apos;refunded&apos;;</div>
                        </div>
                        <div style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: tall ? 14 : 20 }}>
                            {misses.map((m) => {
                                const t = ramp(frame, m.at, 14, ENTER);
                                return (
                                    <div key={m.text} style={{ fontFamily: FONT.mono, fontSize: floor.content, color: CORAL, ...arrive(t, 8) }}>
                                        × {m.text}
                                    </div>
                                );
                            })}
                        </div>
                    </div>

                    {/* Right: what it lands on — production rows, rewritten in turn. */}
                    <div style={{ ...card, ...arrive(prodIn, 14) }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: tall ? 12 : 16 }}>
                            <Dot color={CORAL} size={6} />
                            <Eyebrow size={floor.chrome}>production · orders</Eyebrow>
                        </div>
                        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                            {ORDERS.map((id, i) => {
                                const hit = ramp(frame, rowsAt + i * 5, 12, SHIFT);
                                return (
                                    <div
                                        key={id}
                                        style={{
                                            display: "flex",
                                            justifyContent: "space-between",
                                            alignItems: "center",
                                            padding: tall ? "8px 14px" : "10px 16px",
                                            borderRadius: RADIUS.md,
                                            background: tint(hit, SURFACE.card, "rgba(251,80,102,0.12)"),
                                            fontFamily: FONT.mono,
                                            fontSize: floor.content + 2,
                                        }}
                                    >
                                        <span style={{ color: ACCENT }}>{id}</span>
                                        <span style={{ color: tint(hit, INK.copy, CORAL) }}>
                                            <Swap at={rowsAt + i * 5} from="pending" to="refunded" align="end" />
                                        </span>
                                    </div>
                                );
                            })}
                        </div>
                    </div>
                </div>
            </Body>
        </>
    );
};

/** Connect, ask, and the real table opens: the connector's address, the
 *  question, the `show_table` call, then the capture — and the three things
 *  it does, each on its word. */
const Open: React.FC = () => {
    const frame = useCurrentFrame();
    const H = "Your real table in Claude.";
    const { x, y, w, format } = useBodyFor(H);
    const tall = format === "tall";
    const floor = TYPE_FLOOR[format];

    const connectAt = useWord("open", "Connect");
    const askAt = useWord("open", "ask");
    const callAt = useWord("open", "data");
    const opensAt = useWord("open", "opens");
    const searchAt = useWord("open", "search");
    const filtersAt = useWord("open", "filters");
    const formsAt = useWord("open", "forms");

    const connectIn = ramp(frame, connectAt, 16, ENTER);
    const askIn = ramp(frame, askAt, 16, ENTER);
    const callIn = ramp(frame, callAt, 14, ENTER);
    const appIn = ramp(frame, opensAt, 18, ENTER);
    /* On "forms": the table scrolls on to its switches (the third capture). */
    const toSwitches = ramp(frame, formsAt, 14, SHIFT);

    const scale = tall ? 1 : 1.1;
    const imgH = tall ? 400 : 330;
    const capabilities = [
        { label: "Live search", at: searchAt },
        { label: "Filters", at: filtersAt },
        { label: "Forms", at: formsAt },
    ];

    return (
        <>
            <Headline text={H} at={0} accent={ACCENT} mark={["Claude."]} />
            <Body x={x} y={y} w={w}>
                {/* The connector, on "Connect". */}
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 16, marginBottom: 14, ...arrive(connectIn, 10) }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                        <LockIcon color={ACCENT} size={tall ? 24 : 24} />
                        <span style={{ fontFamily: FONT.mono, fontSize: tall ? 26 : 26, fontWeight: 600, color: INK.high }}>https://app.corabase.dev/mcp</span>
                    </div>
                    {!tall && <Eyebrow size={floor.chrome} color={ACCENT}>Corabase connector</Eyebrow>}
                </div>

                <div
                    style={{
                        borderRadius: FRAME.radius,
                        border: `1px solid ${SURFACE.hairlineStrong}`,
                        background: SURFACE.sheet,
                        overflow: "hidden",
                        /* Present from the cut: the kit's scene entrance brings it in. */
                    }}
                >
                    {/* The question, then the tool call it makes. */}
                    <div
                        style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 14,
                            padding: tall ? "14px 18px" : "14px 24px",
                            borderBottom: `1px solid ${SURFACE.hairline}`,
                            background: SURFACE.card,
                        }}
                    >
                        <span style={{ fontFamily: FONT.body, fontWeight: 500, fontSize: tall ? 23 : 22, color: INK.high, whiteSpace: "nowrap", ...arrive(askIn, 8) }}>
                            &ldquo;Show me the songs table, most played first&rdquo;
                        </span>
                        <span
                            style={{
                                fontFamily: FONT.mono,
                                fontSize: floor.content,
                                color: ACCENT,
                                padding: "5px 12px",
                                borderRadius: RADIUS.md,
                                background: "rgba(54,204,214,0.12)",
                                border: "1px solid rgba(54,204,214,0.38)",
                                flexShrink: 0,
                                ...arrive(callIn, 8),
                            }}
                        >
                            show_table
                        </span>
                    </div>

                    {/* The table as Claude shows it. */}
                    <div style={{ position: "relative", height: imgH, background: SURFACE.well, overflow: "hidden" }}>
                        <div style={{ position: "absolute", inset: 0, ...arrive(appIn, 16) }}>
                            <Shot file="1-table.png" scale={scale} opacity={1 - toSwitches} />
                            <Shot file="3-switches-and-stats.png" scale={scale} opacity={toSwitches} />
                        </div>
                    </div>

                    {/* What it does, each on its word. */}
                    <div
                        style={{
                            display: "flex",
                            gap: tall ? 12 : 14,
                            padding: tall ? "14px 18px" : "14px 24px",
                            borderTop: `1px solid ${SURFACE.hairline}`,
                            minHeight: floor.content * 2.2,
                            alignItems: "center",
                        }}
                    >
                        {capabilities.map((cap) => {
                            const t = ramp(frame, cap.at, 14, ENTER);
                            return (
                                <span
                                    key={cap.label}
                                    style={{
                                        fontFamily: FONT.mono,
                                        fontSize: floor.content,
                                        padding: "5px 12px",
                                        borderRadius: RADIUS.md,
                                        border: `1px solid ${ACCENT}`,
                                        background: "rgba(54,204,214,0.12)",
                                        color: INK.high,
                                        ...arrive(t, 8),
                                    }}
                                >
                                    <span style={{ color: GREEN, marginRight: 8 }}>✓</span>
                                    {cap.label}
                                </span>
                            );
                        })}
                    </div>
                </div>
            </Body>
        </>
    );
};

interface TriageOrder {
    id: string;
    customer: string;
    total: string;
    status: "Pending" | "Flagged";
}

const TRIAGE_ORDERS: TriageOrder[] = [
    { id: "#4821", customer: "Acme Logistics", total: "$1,240", status: "Pending" },
    { id: "#4819", customer: "Northstar Goods", total: "$890", status: "Pending" },
    { id: "#4815", customer: "Kestrel Labs", total: "$610", status: "Flagged" },
];

/** An app Claude writes, run in the chat through `show_app`: the ask, the
 *  call, the app arriving, its rows, and then it being used — the Pending
 *  tab pressed, the flagged order filtered out. */
const AppScene: React.FC = () => {
    const frame = useCurrentFrame();
    const H = "Custom apps, right in chat.";
    const { x, y, w, format } = useBodyFor(H);
    const tall = format === "tall";
    const floor = TYPE_FLOOR[format];

    const askAt = useWord("app", "Ask");
    const buildAt = useWord("app", "build");
    const appAt = useWord("app", "interactive");
    const recordsAt = useWord("app", "records");
    const runAt = useWord("app", "run");

    const promptIn = ramp(frame, askAt, 16, ENTER);
    const callIn = ramp(frame, buildAt, 14, ENTER);
    const appIn = ramp(frame, appAt, 18, ENTER);
    const pressed = ramp(frame, runAt, 12, SHIFT);
    const filtered = ramp(frame, runAt + 6, 14, SHIFT);

    const kpis = [
        { label: "OPEN", value: "3", color: ACCENT },
        { label: "PENDING VALUE", value: "$2,130", color: GREEN },
        { label: "FLAGGED", value: "1", color: AMBER },
    ];
    const rowH = tall ? 62 : 58;

    return (
        <>
            <Headline text={H} at={0} accent={ACCENT} mark={["in", "chat."]} />
            <Body x={x} y={y} w={w}>
                {/* The ask, then the call it makes. */}
                <div
                    style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 14,
                        padding: tall ? "14px 18px" : "15px 22px",
                        borderRadius: FRAME.radius,
                        border: `1px solid ${SURFACE.hairlineStrong}`,
                        background: SURFACE.sheet,
                        marginBottom: tall ? 16 : 18,
                        ...arrive(promptIn, 12),
                    }}
                >
                    <div style={{ display: "flex", alignItems: "center", gap: 12, minWidth: 0 }}>
                        <SparkIcon color={ACCENT} size={22} />
                        <span style={{ fontFamily: FONT.body, fontWeight: 500, fontSize: tall ? 23 : 22, color: INK.high, whiteSpace: "nowrap" }}>
                            &ldquo;Build a triage view over my orders&rdquo;
                        </span>
                    </div>
                    <span
                        style={{
                            fontFamily: FONT.mono,
                            fontSize: floor.content,
                            color: GROUND.base,
                            background: ACCENT,
                            fontWeight: 600,
                            padding: "5px 12px",
                            borderRadius: RADIUS.md,
                            flexShrink: 0,
                            ...arrive(callIn, 8),
                        }}
                    >
                        show_app
                    </span>
                </div>

                {/* The app, running in the chat. */}
                <div
                    style={{
                        borderRadius: FRAME.radius,
                        border: `1px solid ${SURFACE.hairlineStrong}`,
                        background: SURFACE.sheet,
                        overflow: "hidden",
                        ...arrive(appIn, 14),
                    }}
                >
                    <div
                        style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 12,
                            padding: tall ? "13px 18px" : "14px 24px",
                            borderBottom: `1px solid ${SURFACE.hairline}`,
                        }}
                    >
                        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                            <Dot color={GREEN} size={6} />
                            <span style={{ fontFamily: FONT.body, fontWeight: 600, fontSize: tall ? 24 : 22, color: INK.high }}>Order triage</span>
                        </div>
                        <div style={{ display: "flex", gap: 8 }}>
                            {[
                                { label: "All", on: 1 - pressed },
                                { label: "Pending", on: pressed },
                                { label: "Flagged", on: 0 },
                            ].map((tab) => (
                                <span
                                    key={tab.label}
                                    style={{
                                        fontFamily: FONT.mono,
                                        fontSize: floor.content,
                                        padding: "6px 12px",
                                        borderRadius: RADIUS.md,
                                        background: tint(tab.on, SURFACE.well, PRIMARY),
                                        color: tint(tab.on, INK.copy, "#FFFFFF"),
                                    }}
                                >
                                    {tab.label}
                                </span>
                            ))}
                        </div>
                    </div>

                    <div style={{ padding: tall ? "16px 18px 18px" : "18px 24px 20px" }}>
                        <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: tall ? 12 : 16, marginBottom: tall ? 14 : 16 }}>
                            {kpis.map((kpi) => (
                                <div
                                    key={kpi.label}
                                    style={{
                                        borderRadius: RADIUS.lg,
                                        background: SURFACE.well,
                                        border: `1px solid ${SURFACE.hairline}`,
                                        padding: tall ? "12px 14px" : "12px 18px",
                                    }}
                                >
                                    <Eyebrow size={floor.chrome}>{kpi.label}</Eyebrow>
                                    <div style={{ fontFamily: FONT.mono, fontWeight: 600, fontSize: tall ? 34 : 34, color: kpi.color, marginTop: 4, lineHeight: 1.1 }}>
                                        {kpi.value}
                                    </div>
                                </div>
                            ))}
                        </div>

                        <div style={{ display: "flex", flexDirection: "column" }}>
                            {TRIAGE_ORDERS.map((order, i) => {
                                const rowIn = ramp(frame, recordsAt + i * 5, 14, ENTER);
                                const leaving = order.status === "Flagged" ? filtered : 0;
                                return (
                                    <div key={order.id} style={{ height: (rowH + 8) * (1 - leaving), overflow: "hidden" }}>
                                        <div
                                            style={{
                                                display: "flex",
                                                alignItems: "center",
                                                justifyContent: "space-between",
                                                height: rowH,
                                                padding: tall ? "0 14px" : "0 18px",
                                                borderRadius: RADIUS.lg,
                                                background: SURFACE.card,
                                                ...arrive(rowIn * (1 - leaving), 8),
                                            }}
                                        >
                                            <div style={{ display: "flex", alignItems: "center", gap: tall ? 14 : 20 }}>
                                                <span style={{ fontFamily: FONT.mono, fontSize: floor.content, color: ACCENT, fontWeight: 600 }}>{order.id}</span>
                                                <span style={{ fontFamily: FONT.body, fontWeight: 500, fontSize: floor.content + 1, color: INK.high }}>{order.customer}</span>
                                            </div>
                                            <div style={{ display: "flex", alignItems: "center", gap: tall ? 14 : 20 }}>
                                                <span style={{ fontFamily: FONT.mono, fontSize: floor.content, color: INK.high }}>{order.total}</span>
                                                <span style={{ fontFamily: FONT.mono, fontSize: floor.content, color: order.status === "Flagged" ? AMBER : INK.copy, minWidth: tall ? 100 : 90, textAlign: "right" }}>
                                                    {order.status}
                                                </span>
                                            </div>
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    </div>
                </div>
            </Body>
        </>
    );
};

/** The four writes named in the line, each as the tool call it is (docs/hosted-mcp-connector.md, "The tools"). */
const CALLS = [
    { word: "edit", tool: "write", action: "update" },
    { word: "deploy", tool: "deploy", action: "deploy" },
    { word: "rollback", tool: "deploy", action: "rollback" },
    { word: "cron", tool: "cron", action: "run" },
] as const;

/** Plan, then confirm: the four writes as they are named, the real plan bar
 *  (`2-edit-plan.png`) on "plan", its Save button on "click", and then whose
 *  access it all runs with. */
const Confirm: React.FC = () => {
    const frame = useCurrentFrame();
    const H = "Every write waits for you.";
    const { x, y, w, format } = useBodyFor(H);
    const tall = format === "tall";
    const floor = TYPE_FLOOR[format];

    const callAt = [useWord("confirm", "edit"), useWord("confirm", "deploy"), useWord("confirm", "rollback"), useWord("confirm", "cron")];
    const planAt = useWord("confirm", "shows");
    const waitsAt = useWord("confirm", "waits");
    const clickAt = useWord("confirm", "click");
    const signedAt = useWord("confirm", "signed");
    const accessAt = useWord("confirm", "access");

    const planIn = ramp(frame, planAt, 18, ENTER);
    const barLit = ramp(frame, waitsAt, 14, ENTER);
    const saveLit = ramp(frame, clickAt, 14, ENTER);
    const signedIn = ramp(frame, signedAt, 16, ENTER);

    /* The plan bar sits at 107-155 and its Save button at x 1484-1537,
       y 115-147 of the 1568px capture. Wide, the capture fills the panel's
       width. Tall, that would make its type a strip, so the panel holds 896px
       of it (both ends on a column's edge): the plan's own words first, then,
       on "waits", it slides along the bar to the Save. */
    const view = tall ? 896 : SHOT_W;
    const s = (w - 2) / view;
    const shotH = Math.round((tall ? 270 : 250) * s);
    const slide = ramp(frame, waitsAt + 8, 18, SHIFT) * (SHOT_W - view);
    const bar = { left: (17 - slide) * s - 3, top: (107 - SHOT_BAR) * s - 3, width: 1534 * s + 6, height: 48 * s + 6 };
    const save = { left: (1484 - slide) * s - 5, top: (115 - SHOT_BAR) * s - 5, width: 53 * s + 10, height: 32 * s + 10 };

    const access = ["your projects", "your role", "your row-level security"];

    return (
        <>
            <Headline text={H} at={0} accent={ACCENT} mark={["waits"]} />
            <Body x={x} y={y} w={w}>
                <div style={{ display: "flex", flexDirection: "column", gap: tall ? 14 : 16 }}>
                    {/* The writes, as they are named. */}
                    <div style={{ display: "grid", gridTemplateColumns: tall ? "1fr 1fr" : "repeat(4, 1fr)", gap: tall ? 12 : 14, minHeight: tall ? 0 : 92 }}>
                        {CALLS.map((c, i) => {
                            const t = ramp(frame, callAt[i], 14, ENTER);
                            return (
                                <div
                                    key={c.word}
                                    style={{
                                        padding: tall ? "12px 16px" : "14px 18px",
                                        borderRadius: RADIUS.lg,
                                        background: SURFACE.sheet,
                                        border: `1px solid ${SURFACE.hairlineStrong}`,
                                        ...arrive(t, 8),
                                    }}
                                >
                                    <div style={{ fontFamily: FONT.mono, fontWeight: 600, fontSize: 24, color: INK.high }}>{c.tool}</div>
                                    <div style={{ fontFamily: FONT.mono, fontSize: floor.content, color: AMBER, marginTop: 4 }}>action: &quot;{c.action}&quot;</div>
                                </div>
                            );
                        })}
                    </div>

                    {/* The plan, as the table shows it. */}
                    <div
                        style={{
                            borderRadius: FRAME.radius,
                            border: `1px solid ${SURFACE.hairlineStrong}`,
                            background: SURFACE.sheet,
                            overflow: "hidden",
                            /* Present from the cut: the kit's scene entrance brings it in. */
                        }}
                    >
                        <div
                            style={{
                                display: "flex",
                                alignItems: "center",
                                justifyContent: "space-between",
                                gap: 12,
                                padding: tall ? "10px 16px" : "12px 18px",
                                borderBottom: `1px solid ${SURFACE.hairline}`,
                            }}
                        >
                            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                                <Dot color={AMBER} size={6} />
                                <Eyebrow size={floor.chrome} color={INK.copy}>The plan first</Eyebrow>
                            </div>
                            <span style={{ fontFamily: FONT.mono, fontSize: floor.content, color: tint(barLit, INK.copy, AMBER), ...arrive(planIn, 8) }}>confirmation_required</span>
                        </div>
                        <div style={{ position: "relative", height: shotH, background: SURFACE.card, overflow: "hidden" }}>
                            <div style={{ position: "absolute", inset: 0, ...arrive(planIn, 14) }}>
                                <Shot file="2-edit-plan.png" scale={s} shift={slide} />
                            </div>
                            <div style={{ position: "absolute", ...bar, borderRadius: 8, border: `2px solid ${AMBER}`, opacity: barLit }} />
                            <div style={{ position: "absolute", ...save, borderRadius: 10, border: `3px solid ${INK.high}`, opacity: saveLit }} />
                        </div>
                    </div>

                    {/* Whose access it runs with. */}
                    <div
                        style={{
                            display: "flex",
                            flexWrap: "wrap",
                            alignItems: "center",
                            gap: tall ? 12 : 14,
                            padding: tall ? "14px 18px" : "16px 22px",
                            borderRadius: FRAME.radius,
                            border: `1px solid ${SURFACE.hairlineStrong}`,
                            background: SURFACE.sheet,
                            ...arrive(signedIn, 10),
                        }}
                    >
                        <div style={{ display: "flex", alignItems: "center", gap: 10, marginRight: tall ? 0 : 8, width: tall ? "100%" : undefined }}>
                            <LockIcon color={GREEN} size={24} />
                            <span style={{ fontFamily: FONT.body, fontWeight: 600, fontSize: tall ? 26 : 24, color: INK.high }}>Signed in as you</span>
                        </div>
                        {access.map((a, i) => {
                            const t = ramp(frame, accessAt + i * 6, 14, ENTER);
                            return (
                                <span
                                    key={a}
                                    style={{
                                        fontFamily: FONT.mono,
                                        fontSize: floor.content,
                                        color: INK.high,
                                        padding: "5px 12px",
                                        borderRadius: RADIUS.md,
                                        background: "rgba(52,211,153,0.10)",
                                        border: "1px solid rgba(52,211,153,0.4)",
                                        ...arrive(t, 8),
                                    }}
                                >
                                    {a}
                                </span>
                            );
                        })}
                    </div>
                </div>
            </Body>
        </>
    );
};

const Close: React.FC = () => null;

export const CLAUDE_PANEL: FilmSpec = checkFilm({
    id: "claude-panel",
    number: 3,
    title: "Your admin panel inside Claude",
    accent: ACCENT,
    script: SCRIPT,
    toCorner: { line: "hook", end: true, plus: 2 },
    close: { line: "close", plus: -2 },
    backdrop: "neat",
    palette: "graphite",
    /* website/src/content/docs/docs/ai/corabase-connector.md, docs/claude-directory/SUBMISSION.md */
    endCommand: "cora cloud connect <url>",
    scenes: [
        { id: "blind", at: { line: "blind", plus: -16 }, render: Blind, roll: 0.24 },
        { id: "open", at: { line: "open", plus: 0 }, render: Open, roll: 0.56 },
        { id: "app", at: { line: "app", plus: 0 }, render: AppScene, roll: 0.78 },
        { id: "confirm", at: { line: "confirm", plus: 0 }, render: Confirm, roll: 0.38, bright: true },
        { id: "close", at: { line: "close", plus: 24 }, render: Close, roll: 0.5 },
    ],
});
