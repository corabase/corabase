import React from "react";
import { interpolate, useCurrentFrame } from "remotion";
import { Code } from "../../components/Code";
import { ENTER, ramp, SHIFT } from "../../components/motion";
import { CHROMA, FONT, INK, RADIUS, SURFACE } from "../../theme";
import {
    Body,
    checkFilm,
    Headline,
    lines,
    Log,
    Prompt,
    Swap,
    tint,
    TYPE_FLOOR,
    useBodyFor,
    useCue,
    Window,
    type FilmSpec,
} from "../kit";

/**
 * 05 — BUILT-IN ROW UNDO (`time-machine`).
 *
 * When an agent script with a bad filter breaks customer records, a table
 * with `history: true` in its `defineTable` call already holds the timeline
 * in `cora.entity_history` (website/src/content/docs/docs/backend/history.md):
 * each entry's `action`, `changed_fields`, `values`, `previous_values` and
 * `updated_by`. Reading it runs the row's own policy and keeps a `belongsTo`
 * as its foreign key; `cora data history` lists it and `cora data revert`
 * writes a version back through the normal save path
 * (packages/cli/src/commands/data.ts).
 */

const ACCENT = CHROMA.cyan;
const CORAL = CHROMA.coral;
const GREEN = "#34D399";

const SCRIPT = lines([
    ["hook", "Sooner or later, an agent script with a bad filter overwrites the wrong customer records. What matters is whether you can undo it."],
    ["on", "In Corabase, history is one flag on a table. From then on, every create, update, and delete records what changed, who did it, and what was there before."],
    ["privacy", "Reading that audit trail runs the same policy that protects the row, and never leaks columns from related tables."],
    ["cli", "Open a terminal, pull the timeline for the broken order, and compare every version."],
    ["revert", "One revert command writes the earlier values back through the API, with hooks and permissions intact."],
    ["close", "Mistakes happen faster with agents. Ship a backend with undo built in."],
]);

/** A beat on a word: four frames before it is said, never before. */
function useAt(line: string, word: string | number, plus = -4): number {
    return useCue({ line, word, plus }) ?? 9999;
}

/** An arrival: opacity and a short rise, both from one ENTER ramp. */
function arrive(t: number, distance = 10, axis: "X" | "Y" = "Y"): React.CSSProperties {
    return { opacity: t, transform: t < 1 ? `translate${axis}(${(1 - t) * distance}px)` : undefined };
}

/* The example row. Its id is the history doc's own example (`"entity_id":
   "123"` on `orders`); the uid is what the service key writes as `updated_by`
   (SERVICE_IDENTITY, packages/server/src/auth/rls-scope.ts) — what an agent
   script running on the service key leaves behind. */
const ROW = "123";
const BAD = `{ status: "cancelled", total: 0 }`;
const GOOD = `{ status: "paid", total: 149 }`;

/* ── inline icons (no emojis) ───────────────────────────────────────── */

const HistoryIcon: React.FC<{ color: string; size: number }> = ({ color, size }) => (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" style={{ flexShrink: 0 }}>
        <circle cx="10" cy="10" r="7.5" stroke={color} strokeWidth="1.6" />
        <path d="M10 6V10L13 12" stroke={color} strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
);

const ShieldCheckIcon: React.FC<{ color: string; size: number }> = ({ color, size }) => (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" style={{ flexShrink: 0 }}>
        <path
            d="M10 2.5L16.5 5.2V9.8C16.5 13.7 13.7 16.6 10 17.8C6.3 16.6 3.5 13.7 3.5 9.8V5.2L10 2.5Z"
            stroke={color}
            strokeWidth="1.6"
            strokeLinejoin="round"
        />
        <path d="M7.2 10.2L9.1 12.1L13.1 8.1" stroke={color} strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
);

const BlockIcon: React.FC<{ color: string; size: number }> = ({ color, size }) => (
    <svg width={size} height={size} viewBox="0 0 22 22" fill="none" style={{ flexShrink: 0 }}>
        <circle cx="11" cy="11" r="8.5" stroke={color} strokeWidth="1.8" />
        <path d="M7.8 7.8L14.2 14.2M14.2 7.8L7.8 14.2" stroke={color} strokeWidth="1.8" strokeLinecap="round" />
    </svg>
);

const CheckIcon: React.FC<{ color: string; size: number }> = ({ color, size }) => (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" style={{ flexShrink: 0 }}>
        <path d="M5 10.5L8.5 14L15 6.5" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
);

/* ── scene 1: on ────────────────────────────────────────────────────── */

/* The history doc's own per-table example, with this film's statuses and
   without the `.notNull()`s so it sets at the floor in tall. */
const ORDERS_SCHEMA = [
    `export const orders = defineTable("orders", {`,
    `  columns: {`,
    `    id:     col.uuid().primaryKey().defaultRandom(),`,
    `    status: col.enum(["open", "paid", "cancelled"]),`,
    `    total:  col.numeric(),`,
    `  },`,
    `  history: true,`,
    `  rls: "admin-only",`,
    `});`,
].join("\n");
const FLAG_LINE = 6;

/** The schema file, with the flag typed in on its word and held lit. The
 *  kit's Editor, plus one line that arrives late and a band behind it. */
const SchemaEditor: React.FC<{ size: number; atFlag: number; tight?: boolean }> = ({ size, atFlag, tight = false }) => {
    const frame = useCurrentFrame();
    const n = ORDERS_SCHEMA.split("\n").length;
    const lh = size * 1.65;
    const o = ramp(frame, 0, 12, ENTER);
    const band = ramp(frame, atFlag, 12, SHIFT);
    const delays = Array.from({ length: n }, (_, i) => (i === FLAG_LINE ? atFlag : 4 + i * 2));
    return (
        <div style={{ borderRadius: 13, border: `1px solid ${SURFACE.hairline}`, background: SURFACE.well, overflow: "hidden", opacity: o }}>
            <div style={{ display: "flex", background: SURFACE.sheet, borderBottom: `1px solid ${SURFACE.hairline}` }}>
                <div style={{ padding: tight ? "8px 18px" : "12px 22px", fontFamily: FONT.mono, fontSize: size, color: INK.high, borderBottom: `2px solid ${ACCENT}` }}>
                    backend/schema/orders.ts
                </div>
            </div>
            <div style={{ display: "flex", padding: tight ? "8px 0" : "16px 0" }}>
                <div style={{ width: size * 2.2, flexShrink: 0, textAlign: "right", paddingRight: size * 0.8, fontFamily: FONT.mono, fontSize: size, lineHeight: 1.65, color: INK.muted }}>
                    {Array.from({ length: n }, (_, i) => (
                        <div key={i}>{i + 1}</div>
                    ))}
                </div>
                <div style={{ flex: 1, position: "relative" }}>
                    <div
                        style={{
                            position: "absolute",
                            left: -10,
                            right: 12,
                            top: FLAG_LINE * lh,
                            height: lh,
                            borderRadius: RADIUS.md,
                            background: tint(band, "rgba(54,204,214,0)", "rgba(54,204,214,0.16)"),
                            borderLeft: `3px solid ${tint(band, "rgba(54,204,214,0)", ACCENT)}`,
                        }}
                    />
                    <Code code={ORDERS_SCHEMA} size={size} delays={delays} style={{ position: "relative" }} />
                </div>
            </div>
        </div>
    );
};

const H_ON = "History is one flag.";

const On: React.FC = () => {
    const frame = useCurrentFrame();
    const { x, y, w, format } = useBodyFor(H_ON);
    const tall = format === "tall";
    const F = TYPE_FLOOR[format];

    /* "In Corabase, history is one flag on a table." */
    const atFlag = useAt("on", "flag");
    /* "From then on," the table's entries start. */
    const atFrom = useAt("on", "From");
    /* "every create, update, and delete" — one action each. */
    const atActions = [useAt("on", "create"), useAt("on", "update"), useAt("on", "delete")];
    /* "records what changed, who did it, and what was there before." */
    const atWhat = useAt("on", "what");
    const atWho = useAt("on", "who");
    const atBefore = useAt("on", 24); /* the second "what": what was there before */

    const card = ramp(frame, atFrom, 16, ENTER);
    const isUpdate = ramp(frame, atWhat, 12, SHIFT);
    const size = tall ? F.content : 19;
    const rowPad = tall ? "5px 14px" : "10px 16px";

    const rows: { at: number; label: string; color: string; bg: string; border: string; value: React.ReactNode }[] = [
        {
            at: atWhat,
            label: "changed_fields",
            color: INK.copy,
            bg: SURFACE.sheet,
            border: SURFACE.hairline,
            value: <span style={{ color: ACCENT }}>["status", "total"]</span>,
        },
        {
            at: atWhat + 6,
            label: "values",
            color: CORAL,
            bg: "rgba(251,80,102,0.09)",
            border: "rgba(251,80,102,0.3)",
            value: BAD,
        },
        {
            at: atWho,
            label: "updated_by",
            color: INK.copy,
            bg: SURFACE.sheet,
            border: SURFACE.hairline,
            value: <span style={{ color: "#F59E0B", fontWeight: 600 }}>"service"</span>,
        },
        {
            at: atBefore,
            label: "previous_values",
            color: GREEN,
            bg: "rgba(52,211,153,0.08)",
            border: "rgba(52,211,153,0.3)",
            value: GOOD,
        },
    ];

    const entryCard = (
        <div
            style={{
                flex: 1,
                minWidth: 0,
                borderRadius: RADIUS.xl,
                border: "1px solid rgba(54,204,214,0.32)",
                background: SURFACE.well,
                overflow: "hidden",
                ...arrive(card, 12),
            }}
        >
            <div
                style={{
                    padding: tall ? "7px 14px" : "14px 20px",
                    background: SURFACE.sheet,
                    borderBottom: `1px solid ${SURFACE.hairline}`,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 12,
                }}
            >
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    <HistoryIcon color={ACCENT} size={size} />
                    <span style={{ fontFamily: FONT.mono, fontSize: size, color: INK.high, fontWeight: 600 }}>cora.entity_history</span>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    {(["create", "update", "delete"] as const).map((act, i) => {
                        const t = ramp(frame, atActions[i], 14, ENTER);
                        const lit = act === "update" ? isUpdate : 0;
                        return (
                            <span
                                key={act}
                                style={{
                                    fontFamily: FONT.mono,
                                    fontSize: size,
                                    padding: "2px 10px",
                                    borderRadius: RADIUS.md,
                                    background: tint(lit, SURFACE.card, "rgba(251,80,102,0.18)"),
                                    border: `1px solid ${tint(lit, SURFACE.hairlineStrong, CORAL)}`,
                                    color: tint(lit, INK.copy, CORAL),
                                    ...arrive(t, 8),
                                }}
                            >
                                {act}
                            </span>
                        );
                    })}
                </div>
            </div>
            <div style={{ padding: tall ? "8px 12px" : "16px 20px", display: "flex", flexDirection: "column", gap: tall ? 6 : 12 }}>
                {rows.map((r) => (
                    <div
                        key={r.label}
                        style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 16,
                            padding: rowPad,
                            borderRadius: RADIUS.lg,
                            background: r.bg,
                            border: `1px solid ${r.border}`,
                            fontFamily: FONT.mono,
                            fontSize: size,
                            whiteSpace: "nowrap",
                            ...arrive(ramp(frame, r.at, 14, ENTER), 10),
                        }}
                    >
                        <span style={{ color: r.color }}>{r.label}</span>
                        <span style={{ color: INK.high }}>{r.value}</span>
                    </div>
                ))}
            </div>
        </div>
    );

    return (
        <>
            <Headline text={H_ON} at={0} accent={ACCENT} mark={["one", "flag."]} />
            <Body x={x} y={y} w={w}>
                <div style={{ display: "flex", flexDirection: tall ? "column" : "row", gap: tall ? 10 : 26, alignItems: tall ? "stretch" : "flex-start" }}>
                    <div style={{ width: tall ? w : 660, flexShrink: 0 }}>
                        <SchemaEditor size={tall ? F.content : 18} atFlag={atFlag} tight={tall} />
                    </div>
                    {entryCard}
                </div>
            </Body>
        </>
    );
};

/* ── scene 2: privacy ───────────────────────────────────────────────── */

const H_PRIVACY = "Same RLS. No leaked joins.";

const Privacy: React.FC = () => {
    const frame = useCurrentFrame();
    const { x, y, w, format } = useBodyFor(H_PRIVACY);
    const tall = format === "tall";
    const F = TYPE_FLOOR[format];

    /* "Reading that audit trail" — the request. */
    const atRead = useAt("privacy", "Reading", -2);
    /* "runs the same policy" — the check on it. */
    const atSame = useAt("privacy", "same");
    /* "that protects the row," — what it serves. */
    const atRow = useAt("privacy", "row");
    /* "and never leaks columns" — the wall. */
    const atNever = useAt("privacy", "never");
    /* "from related tables." — what stays behind it. */
    const atRelated = useAt("privacy", "related");

    const req = ramp(frame, atRead, 14, ENTER);
    const policy = ramp(frame, atSame, 14, ENTER);
    const entry = ramp(frame, atRow, 16, ENTER);
    const wall = ramp(frame, atNever, 14, ENTER);
    const related = ramp(frame, atRelated, 16, ENTER);

    const size = tall ? F.content : 20;
    const eyebrow = F.chrome;

    return (
        <>
            <Headline text={H_PRIVACY} at={0} accent={ACCENT} mark={["No", "leaked", "joins."]} />
            <Body x={x} y={y} w={w}>
                {/* The request, and the policy it runs */}
                <div
                    style={{
                        display: "flex",
                        flexDirection: tall ? "column" : "row",
                        alignItems: tall ? "flex-start" : "center",
                        justifyContent: "space-between",
                        gap: tall ? 10 : 18,
                        padding: tall ? "12px 16px" : "16px 24px",
                        borderRadius: RADIUS.xl,
                        background: SURFACE.well,
                        border: `1px solid ${SURFACE.hairlineStrong}`,
                        marginBottom: tall ? 14 : 24,
                        ...arrive(req, 10),
                    }}
                >
                    <span style={{ fontFamily: FONT.mono, fontSize: size, color: INK.high }}>
                        GET /api/data/orders/{ROW}/history
                    </span>
                    <div
                        style={{
                            display: "flex",
                            alignItems: "center",
                            gap: 10,
                            padding: "6px 16px",
                            borderRadius: 99,
                            background: "rgba(52,211,153,0.14)",
                            border: `1.5px solid ${GREEN}`,
                            ...arrive(policy, 8),
                        }}
                    >
                        <ShieldCheckIcon color={GREEN} size={size} />
                        <span style={{ fontFamily: FONT.mono, fontSize: size, color: GREEN, fontWeight: 600 }}>the policy on orders</span>
                    </div>
                </div>

                <div style={{ display: "flex", flexDirection: tall ? "column" : "row", alignItems: "stretch", gap: tall ? 10 : 20 }}>
                    {/* The entry: the row's own columns, a belongsTo as its key */}
                    <div
                        style={{
                            flex: 1,
                            borderRadius: RADIUS.xl,
                            background: SURFACE.well,
                            border: "1.5px solid rgba(54,204,214,0.55)",
                            overflow: "hidden",
                            ...arrive(entry, 12),
                        }}
                    >
                        <div style={{ padding: tall ? "10px 16px" : "13px 22px", background: SURFACE.sheet, borderBottom: `1px solid ${SURFACE.hairline}` }}>
                            <span style={{ fontFamily: FONT.mono, fontSize: eyebrow, letterSpacing: "0.14em", color: ACCENT, fontWeight: 600 }}>
                                HISTORY ENTRY · VALUES
                            </span>
                        </div>
                        <div style={{ padding: tall ? "10px 16px" : "16px 22px", display: "flex", flexDirection: "column", gap: tall ? 4 : 8 }}>
                            {[
                                { k: "status", v: '"paid"', fk: false },
                                { k: "total", v: "149", fk: false },
                                { k: "customerId", v: '"9f2c…"', fk: true },
                            ].map((r) => (
                                <div
                                    key={r.k}
                                    style={{
                                        display: "flex",
                                        alignItems: "center",
                                        justifyContent: "space-between",
                                        padding: tall ? "5px 12px" : "8px 14px",
                                        borderRadius: RADIUS.lg,
                                        background: r.fk ? "rgba(54,204,214,0.12)" : "transparent",
                                        border: r.fk ? `1.5px solid ${ACCENT}` : "1.5px solid transparent",
                                        fontFamily: FONT.mono,
                                        fontSize: size,
                                    }}
                                >
                                    <span style={{ color: r.fk ? ACCENT : INK.copy }}>{r.k}</span>
                                    <span style={{ color: INK.high, fontWeight: r.fk ? 600 : 400 }}>{r.v}</span>
                                </div>
                            ))}
                        </div>
                    </div>

                    {/* The wall */}
                    <div
                        style={{
                            display: "flex",
                            flexDirection: tall ? "row" : "column",
                            alignItems: "center",
                            justifyContent: "center",
                            gap: 10,
                            ...arrive(wall, 8),
                        }}
                    >
                        <BlockIcon color={CORAL} size={tall ? 34 : 44} />
                        <span style={{ fontFamily: FONT.mono, fontSize: eyebrow, letterSpacing: "0.14em", color: INK.high, fontWeight: 600 }}>NO JOIN</span>
                    </div>

                    {/* The related table, which the entry never carries */}
                    <div
                        style={{
                            flex: 1,
                            borderRadius: RADIUS.xl,
                            background: SURFACE.well,
                            border: `1.5px solid ${CORAL}`,
                            overflow: "hidden",
                            ...arrive(related, 14, tall ? "Y" : "X"),
                        }}
                    >
                        <div style={{ padding: tall ? "10px 16px" : "13px 22px", background: "rgba(251,80,102,0.14)", borderBottom: "1px solid rgba(251,80,102,0.35)" }}>
                            <span style={{ fontFamily: FONT.mono, fontSize: eyebrow, letterSpacing: "0.14em", color: CORAL, fontWeight: 600 }}>
                                CUSTOMERS · NEVER IN IT
                            </span>
                        </div>
                        <div style={{ padding: tall ? "10px 16px" : "16px 22px", display: "flex", flexDirection: "column", gap: tall ? 4 : 8 }}>
                            {["email", "phone", "billing_address"].map((k) => (
                                <div
                                    key={k}
                                    style={{
                                        display: "flex",
                                        alignItems: "center",
                                        justifyContent: "space-between",
                                        padding: tall ? "5px 12px" : "8px 14px",
                                        borderRadius: RADIUS.lg,
                                        border: "1.5px dashed rgba(251,80,102,0.4)",
                                        fontFamily: FONT.mono,
                                        fontSize: size,
                                    }}
                                >
                                    <span style={{ color: INK.copy, textDecoration: "line-through" }}>{k}</span>
                                    <span style={{ color: CORAL, fontWeight: 600 }}>×</span>
                                </div>
                            ))}
                        </div>
                    </div>
                </div>
            </Body>
        </>
    );
};

/* ── scene 3: cli ───────────────────────────────────────────────────── */

/* `cora data history` prints one line an entry, newest first — its id (a
   uuid), the entry's `updated_at` as the history route sends it (RFC 3339,
   UTC) and its action — then how to put one back
   (packages/cli/src/commands/data.ts, rowHistory). */
const GOOD_ID = "7c1e4b20-5d3a-4f8e-9b61-2a0d7e93c4f5";
const HISTORY_LINES: { id: string; at: string; action: string; bad?: boolean }[] = [
    { id: "e3b4f1a2-9c07-4d5e-8a61-0f2c7d94b8e3", at: "2026-12-05T14:32:08.417Z", action: "update", bad: true },
    { id: GOOD_ID, at: "2026-12-04T09:15:42.090Z", action: "update" },
    { id: "1a9f0c3d-62b8-4e17-a4d0-5be81f2c9a76", at: "2026-12-01T11:03:27.651Z", action: "create" },
];

const H_CLI = "Inspect every version in CLI.";

const Cli: React.FC = () => {
    const frame = useCurrentFrame();
    const { x, y, w, format } = useBodyFor(H_CLI);
    const tall = format === "tall";
    const F = TYPE_FLOOR[format];

    /* "pull the timeline" — the command, then its lines. */
    const atPull = useAt("cli", "pull");
    const atTimeline = useAt("cli", "timeline");
    /* "for the broken order," — the bad entry turns red. */
    const atBroken = useAt("cli", "broken");
    /* "and compare every version." — the entry's before and after. */
    const atCompare = useAt("cli", "compare");

    const broken = ramp(frame, atBroken, 12, SHIFT);
    const diff = ramp(frame, atCompare, 16, ENTER);
    const size = tall ? F.content : 20;
    const command = `cora data history orders ${ROW}`;

    return (
        <>
            <Headline text={H_CLI} at={0} accent={ACCENT} mark={["every", "version"]} />
            <Body x={x} y={y} w={w}>
                <Window title="zsh — production" at={-8} pad={tall ? "14px 18px" : "20px 26px"}>
                    <Prompt command={command} at={atPull} size={tall ? F.content : 24} rate={0.4} />
                    <div style={{ marginTop: tall ? 8 : 12, display: "flex", flexDirection: "column", gap: tall ? 6 : 8 }}>
                        {HISTORY_LINES.map((row, idx) => {
                            const t = ramp(frame, atTimeline + idx * 4, 14, ENTER);
                            const red = row.bad ? broken : 0;
                            return (
                                <div
                                    key={row.id}
                                    style={{
                                        display: "flex",
                                        flexWrap: tall ? "wrap" : undefined,
                                        alignItems: "center",
                                        columnGap: tall ? 28 : 40,
                                        rowGap: 2,
                                        padding: tall ? "6px 12px" : "8px 16px",
                                        borderRadius: RADIUS.lg,
                                        background: tint(red, "rgba(251,80,102,0)", "rgba(251,80,102,0.14)"),
                                        border: `1.5px solid ${tint(red, "rgba(251,80,102,0)", CORAL)}`,
                                        fontFamily: FONT.mono,
                                        fontSize: size,
                                        ...arrive(t, 14, "X"),
                                    }}
                                >
                                    {/* Tall has no width for three columns: the id takes the
                                        first line, the time and the action the second. */}
                                    <span style={{ color: tint(red, INK.high, CORAL), fontWeight: 600, flexBasis: tall ? "100%" : undefined }}>{row.id}</span>
                                    <span style={{ color: tint(red, INK.muted, CORAL) }}>{row.at}</span>
                                    <span style={{ color: tint(red, INK.copy, CORAL) }}>{row.action}</span>
                                </div>
                            );
                        })}
                    </div>
                    <div style={{ marginTop: tall ? 6 : 10 }}>
                        <Log size={size} lines={[{ text: `  Put one back with: cora data revert orders ${ROW} <historyId>`, at: atTimeline + 14, color: INK.copy }]} />
                    </div>
                </Window>

                {/* The broken entry, before and after */}
                <div
                    style={{
                        marginTop: tall ? 14 : 20,
                        padding: tall ? "12px 16px" : "16px 24px",
                        borderRadius: RADIUS.xl,
                        background: SURFACE.sheet,
                        border: `1px solid ${SURFACE.hairlineStrong}`,
                        ...arrive(diff, 12),
                    }}
                >
                    <div
                        style={{
                            fontFamily: FONT.mono,
                            fontSize: F.chrome,
                            letterSpacing: "0.14em",
                            color: INK.copy,
                            marginBottom: tall ? 8 : 12,
                            display: "flex",
                            justifyContent: "space-between",
                            gap: 16,
                        }}
                    >
                        <span>PREVIOUS_VALUES → VALUES</span>
                        <span style={{ color: CORAL }}>UPDATED_BY SERVICE</span>
                    </div>
                    <div style={{ display: "flex", flexDirection: tall ? "column" : "row", gap: tall ? 8 : 20 }}>
                        {[
                            { field: "status", before: '"paid"', after: '"cancelled"' },
                            { field: "total", before: "149", after: "0" },
                        ].map((d) => (
                            <div
                                key={d.field}
                                style={{
                                    flex: 1,
                                    display: "flex",
                                    alignItems: "center",
                                    justifyContent: "space-between",
                                    padding: tall ? "8px 14px" : "11px 18px",
                                    borderRadius: RADIUS.lg,
                                    background: SURFACE.well,
                                    border: `1px solid ${SURFACE.hairline}`,
                                    fontFamily: FONT.mono,
                                    fontSize: size,
                                }}
                            >
                                <span style={{ color: INK.copy }}>{d.field}</span>
                                <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                                    <span style={{ color: GREEN, fontWeight: 600 }}>{d.before}</span>
                                    <span style={{ color: INK.muted }}>→</span>
                                    <span style={{ color: CORAL, fontWeight: 600 }}>{d.after}</span>
                                </div>
                            </div>
                        ))}
                    </div>
                </div>
            </Body>
        </>
    );
};

/* ── scene 4: revert (bright payoff) ────────────────────────────────── */

const H_REVERT = "One command rewinds it.";

const Revert: React.FC = () => {
    const frame = useCurrentFrame();
    const { x, y, w, format } = useBodyFor(H_REVERT);
    const tall = format === "tall";
    const F = TYPE_FLOOR[format];

    /* "writes" — the CLI's answer. */
    const atWrites = useAt("revert", "writes");
    /* "the earlier values back" — the row goes back a version. */
    const atPrevious = useAt("revert", "earlier");
    /* "through the API, with hooks and permissions intact." — one each. */
    const atApi = useAt("revert", "API");
    const atHooks = useAt("revert", "hooks");
    const atPerms = useAt("revert", "permissions");

    const rewind = ramp(frame, atPrevious, 22, SHIFT);
    const head = interpolate(rewind, [0, 1], [86, 50]);
    const headColor = tint(rewind, CORAL, GREEN);
    const size = tall ? F.content : 20;
    const command = `cora data revert orders ${ROW} ${GOOD_ID} --yes`;

    const ticks = [
        { label: "create", left: 14, color: INK.copy },
        { label: '"paid"', left: 50, color: GREEN },
        { label: '"cancelled"', left: 86, color: CORAL },
    ];

    return (
        <>
            <Headline text={H_REVERT} at={0} accent={GREEN} mark={["rewinds"]} />
            <Body x={x} y={y} w={w}>
                <Window title="zsh — production" at={-8} pad={tall ? "14px 18px" : "20px 26px"}>
                    <Prompt command={command} at={0} size={tall ? F.content : 22} rate={0.25} />
                    <Log
                        size={size}
                        lines={[{ text: `✓ Reverted orders/${ROW} to ${GOOD_ID}; the revert is a new history entry.`, at: atWrites, color: GREEN }]}
                    />
                </Window>

                <div
                    style={{
                        marginTop: tall ? 14 : 22,
                        padding: tall ? "14px 18px" : "20px 28px",
                        borderRadius: RADIUS.xl,
                        background: SURFACE.well,
                        border: `1.5px solid ${tint(rewind, "rgba(251,80,102,0.55)", GREEN)}`,
                    }}
                >
                    {/* The row's three entries; the playhead goes back one */}
                    <div style={{ position: "relative", height: size * 2 + 34, marginBottom: tall ? 10 : 14 }}>
                        <div style={{ position: "absolute", left: "14%", right: "14%", top: 9, height: 4, borderRadius: 99, background: SURFACE.raised }} />
                        <div style={{ position: "absolute", left: `${head}%`, width: `${86 - head}%`, top: 9, height: 4, borderRadius: 99, background: headColor }} />
                        {ticks.map((tick) => (
                            <div
                                key={tick.label}
                                style={{
                                    position: "absolute",
                                    left: `${tick.left}%`,
                                    top: 4,
                                    transform: "translateX(-50%)",
                                    display: "flex",
                                    flexDirection: "column",
                                    alignItems: "center",
                                    gap: 10,
                                }}
                            >
                                <span style={{ width: 14, height: 14, borderRadius: 99, background: SURFACE.well, border: `2.5px solid ${tick.color}` }} />
                                <span style={{ fontFamily: FONT.mono, fontSize: size, color: tick.color, whiteSpace: "nowrap" }}>{tick.label}</span>
                            </div>
                        ))}
                        <div
                            style={{
                                position: "absolute",
                                left: `${head}%`,
                                top: 0,
                                transform: "translateX(-50%)",
                                width: 22,
                                height: 22,
                                borderRadius: 99,
                                background: headColor,
                                border: `3px solid ${SURFACE.well}`,
                            }}
                        />
                    </div>

                    {/* The row itself */}
                    <div
                        style={{
                            display: "flex",
                            alignItems: "center",
                            gap: 16,
                            padding: tall ? "10px 14px" : "14px 18px",
                            borderRadius: RADIUS.lg,
                            background: tint(rewind, "rgba(251,80,102,0.12)", "rgba(52,211,153,0.12)"),
                            border: `1.5px solid ${tint(rewind, CORAL, GREEN)}`,
                            fontFamily: FONT.mono,
                            fontSize: tall ? F.content : 22,
                        }}
                    >
                        <span style={{ color: INK.copy }}>orders/{ROW}</span>
                        <Swap at={atPrevious + 4} duration={14} from={<span style={{ color: INK.high }}>{BAD}</span>} to={<span style={{ color: INK.high, fontWeight: 600 }}>{GOOD}</span>} />
                    </div>

                    {/* How it was written */}
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 12, marginTop: tall ? 12 : 16 }}>
                        {[
                            { label: "through the API", at: atApi },
                            { label: "hooks run", at: atHooks },
                            { label: "permissions hold", at: atPerms },
                        ].map((p) => (
                            <span
                                key={p.label}
                                style={{
                                    display: "inline-flex",
                                    alignItems: "center",
                                    gap: 8,
                                    fontFamily: FONT.mono,
                                    fontSize: size,
                                    color: ACCENT,
                                    padding: "6px 14px",
                                    borderRadius: 99,
                                    background: SURFACE.sheet,
                                    border: "1px solid rgba(54,204,214,0.45)",
                                    ...arrive(ramp(frame, p.at, 14, ENTER), 8),
                                }}
                            >
                                <CheckIcon color={ACCENT} size={size} />
                                {p.label}
                            </span>
                        ))}
                    </div>
                </div>
            </Body>
        </>
    );
};

const Close: React.FC = () => null;

export const TIME_MACHINE: FilmSpec = checkFilm({
    id: "time-machine",
    number: 5,
    title: "Built-in row undo",
    accent: ACCENT,
    backdrop: "neat",
    palette: "ice",
    endCommand: "cora data revert orders <id> <historyId>",
    script: SCRIPT,
    toCorner: { line: "hook", end: true, plus: 2 },
    close: { line: "close", plus: -2 },
    scenes: [
        { id: "on", at: { line: "on", plus: -16 }, render: On, roll: 0.34 },
        { id: "privacy", at: { line: "privacy", plus: 0 }, render: Privacy, roll: 0.62 },
        { id: "cli", at: { line: "cli", plus: 0 }, render: Cli, roll: 0.18 },
        { id: "revert", at: { line: "revert", plus: 0 }, render: Revert, roll: 0.78, bright: true },
        { id: "close", at: { line: "close", plus: 24 }, render: Close, roll: 0.48 },
    ],
});
