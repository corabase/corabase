import React from "react";
import { interpolate, useCurrentFrame } from "remotion";
import { ENTER, ramp, SHIFT } from "../../components/motion";
import { Dot } from "../../components/Type";
import { CHROMA, FONT, GROUND, INK, PRIMARY, RADIUS, SURFACE, TRACKING } from "../../theme";
import { Body, checkFilm, Editor, Headline, lines, Swap, tint, TYPE_FLOOR, useBodyFor, useCue, type FilmSpec } from "../kit";

/**
 * 02 — AGENTS PROPOSE, HUMANS APPROVE (`review-queue`).
 *
 * `@corabase/plugin-review` (packages/plugin-review/README.md): an agent's key
 * holds `functions:invoke:review` and no `data:write`, so it can only propose
 * — `POST /api/functions/review/changes`. Proposals wait in
 * `cora.staged_changes`, which the end-user role (`cora_user`) holds no grant
 * on. A reviewer reads the cell-level diff in the admin panel's review queue
 * and approves; a decision made with an API key answers
 * `403 HUMAN_REVIEW_REQUIRED`. The approved change is applied in one
 * transaction under the reviewer's own row-level security.
 */

const ACCENT = "#F59E0B";
const GREEN = "#34D399";
const CORAL = CHROMA.coral;
const CYAN = CHROMA.cyan;

const SCRIPT = lines([
    ["hook", "Give a support agent write access to your orders table, and one bad prompt means four hundred accidental refunds."],
    ["stage", "With the Corabase review plugin, agents never hold write scopes. Their key can only propose changes."],
    ["hold", "Every insert, update, or delete lands in a staged table that regular users can't see."],
    ["diff", "Your ops team opens the admin panel, reads a cell-level diff of what the agent wants to change, and approves or rejects it. That step takes a signed-in person: an agent key gets a four-oh-three."],
    ["apply", "Approved edits run in one Postgres transaction, under the reviewer's own row-level security."],
    ["close", "Agents do the legwork, people make the call. Self-hosted Corabase or Corabase Cloud."],
]);

/* The README's configuration, the `orders` half of it. Tall drops the import:
   its line is wider than the frame at the tall floor. */
const REVIEW_BODY = `export const review: ReviewConfig = {
  collections: {
    orders: {
      mode: "staged-table",
      agentRoles: ["agent"],
      reviewerRoles: ["ops"],
    },
  },
};`;
const REVIEW_CONFIG_CODE = `import type { ReviewConfig } from "@corabase/plugin-review/config";

${REVIEW_BODY}`;

/** An API key's display prefix: `rk_live_` and the first twelve characters
 *  (packages/server/src/auth/api-keys/api-key-store.ts). */
const KEY = "rk_live_7c2a…";

/** Colours with an alpha, for `tint` (it blends rgba, not "transparent"). */
const CORAL_SOFT = "rgba(251,80,102,0.10)";
const CORAL_EDGE = "rgba(251,80,102,0.55)";
const CORAL_NONE = "rgba(251,80,102,0)";
const GREEN_SOFT = "rgba(52,211,153,0.12)";
const GREEN_EDGE = "rgba(52,211,153,0.55)";
const GREEN_NONE = "rgba(52,211,153,0)";
const AMBER_SOFT = "rgba(245,158,11,0.12)";
const AMBER_EDGE = "rgba(245,158,11,0.45)";
const AMBER_NONE = "rgba(245,158,11,0)";

/** An arrival: absent, then in over ENTER. */
function arrive(frame: number, at: number, distance = 12, duration = 18): React.CSSProperties {
    const t = ramp(frame, at, duration, ENTER);
    return { opacity: t, transform: t < 1 ? `translateY(${(1 - t) * distance}px)` : undefined };
}

/* ── inline icons ───────────────────────────────────────────────────── */

const KeyIcon: React.FC<{ size: number; color: string }> = ({ size, color }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="8" cy="12" r="4" />
        <path d="M12 12h9M17 12v4M20 12v3" />
    </svg>
);

const ShieldCheckIcon: React.FC<{ size: number; color: string }> = ({ size, color }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M12 3l7 3v5c0 4.5-3 8.2-7 10-4-1.8-7-5.5-7-10V6l7-3z" />
        <path d="M9 12l2 2 4-4" />
    </svg>
);

const EyeOffIcon: React.FC<{ size: number; color: string }> = ({ size, color }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M3 3l18 18" />
        <path d="M10.6 10.6a2 2 0 0 0 2.8 2.8" />
        <path d="M9.9 5.1A10.4 10.4 0 0 1 12 5c5 0 9 4 10 7a13 13 0 0 1-3 4.3" />
        <path d="M6.6 6.6A13.6 13.6 0 0 0 2 12c1 3 5 7 10 7 1.6 0 3.1-.4 4.4-1" />
    </svg>
);

const DatabaseIcon: React.FC<{ size: number; color: string }> = ({ size, color }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <ellipse cx="12" cy="5" rx="8" ry="3" />
        <path d="M4 5v14c0 1.66 3.58 3 8 3s8-1.34 8-3V5" />
        <path d="M4 12c0 1.66 3.58 3 8 3s8-1.34 8-3" />
    </svg>
);

const PointerCursor: React.FC<{ size: number; pressed: number }> = ({ size, pressed }) => (
    <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill={INK.high}
        stroke={GROUND.base}
        strokeWidth="1.5"
        style={{ transform: `scale(${1 - pressed * 0.14})` }}
    >
        <path d="M4 3l7.2 17 2.5-6.2L20 11.2 4 3z" />
    </svg>
);

/** A small status chip, filled by `fill` (0 outlined → 1 solid). */
const Chip: React.FC<{ color: string; none: string; fill: number; size: number; children: React.ReactNode; style?: React.CSSProperties }> = ({
    color,
    none,
    fill,
    size,
    children,
    style,
}) => (
    <span
        style={{
            fontFamily: FONT.mono,
            fontWeight: 600,
            fontSize: size,
            padding: "4px 12px",
            borderRadius: RADIUS.md,
            border: `1px solid ${color}`,
            background: tint(fill, none, color),
            color: tint(fill, color, GROUND.base),
            whiteSpace: "nowrap",
            ...style,
        }}
    >
        {children}
    </span>
);

/* ── stage: the key's scopes ────────────────────────────────────────── */

const STAGE_HEADLINE = "Agents propose, never write.";

const Stage: React.FC = () => {
    const frame = useCurrentFrame();
    const { x, y, w, format } = useBodyFor(STAGE_HEADLINE);
    const tall = format === "tall";
    const floor = TYPE_FLOOR[format];
    const pluginAt = useCue({ line: "stage", word: "review", plus: -4 }) ?? 9999;
    const agentsAt = useCue({ line: "stage", word: "agents", plus: -4 }) ?? 9999;
    const writeAt = useCue({ line: "stage", word: "write", plus: -4 }) ?? 9999;
    const keyAt = useCue({ line: "stage", word: "key", plus: -4 }) ?? 9999;
    const proposeAt = useCue({ line: "stage", word: "propose", plus: -4 }) ?? 9999;

    const strike = ramp(frame, writeAt, 12, SHIFT);
    const allow = ramp(frame, proposeAt, 12, SHIFT);
    const keyLit = ramp(frame, keyAt, 12, SHIFT);
    const scope = tall ? 22 : 24;
    const eyebrow = floor.chrome;

    const scopeBox = (opts: { label: string; color: string; edge: string; soft: string; t: number; badge: string; children: React.ReactNode }) => (
        <div
            style={{
                borderRadius: RADIUS.lg,
                border: `1px solid ${tint(opts.t, SURFACE.hairline, opts.edge)}`,
                background: tint(opts.t, SURFACE.well, opts.soft),
                padding: tall ? "14px 16px" : "18px 20px",
                display: "flex",
                flexDirection: "column",
                gap: 12,
            }}
        >
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <span style={{ fontFamily: FONT.mono, fontSize: eyebrow, letterSpacing: "0.1em", color: tint(opts.t, INK.muted, opts.color) }}>{opts.label}</span>
                <span style={{ opacity: opts.t, transform: opts.t < 1 ? `translateY(${(1 - opts.t) * 8}px)` : undefined }}>
                    <Chip color={opts.color} none={opts.soft} fill={opts.t} size={eyebrow}>
                        {opts.badge}
                    </Chip>
                </span>
            </div>
            {opts.children}
        </div>
    );

    const card = (
        <div
            style={{
                borderRadius: RADIUS.xl,
                border: `1px solid ${SURFACE.hairlineStrong}`,
                background: SURFACE.sheet,
                padding: tall ? "18px 20px" : "24px",
                display: "flex",
                flexDirection: "column",
                gap: tall ? 14 : 18,
                ...arrive(frame, agentsAt),
            }}
        >
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    <KeyIcon size={22} color={ACCENT} />
                    <span style={{ fontFamily: FONT.mono, fontSize: eyebrow, letterSpacing: TRACKING.eyebrow, color: INK.muted }}>AGENT KEY</span>
                </div>
                <span style={{ fontFamily: FONT.mono, fontSize: floor.content, color: tint(keyLit, INK.copy, ACCENT) }}>{KEY}</span>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: tall ? "1fr 1fr" : "1fr", gap: tall ? 14 : 16 }}>
                {scopeBox({
                    label: "WRITE",
                    color: CORAL,
                    edge: CORAL_EDGE,
                    soft: CORAL_SOFT,
                    t: strike,
                    badge: "× REMOVED",
                    children: (
                        <div style={{ position: "relative", alignSelf: "flex-start" }}>
                            <span style={{ fontFamily: FONT.mono, fontWeight: 600, fontSize: scope, color: tint(strike, INK.high, INK.muted) }}>data:write:orders</span>
                            <div style={{ position: "absolute", left: 0, top: "52%", height: 3, width: `${strike * 100}%`, background: CORAL, borderRadius: 2 }} />
                        </div>
                    ),
                })}
                {scopeBox({
                    label: "PROPOSE",
                    color: GREEN,
                    edge: GREEN_EDGE,
                    soft: GREEN_SOFT,
                    t: allow,
                    badge: "✓ KEPT",
                    children: (
                        <span style={{ fontFamily: FONT.mono, fontWeight: 600, fontSize: scope, color: tint(allow, INK.high, GREEN) }}>functions:invoke:review</span>
                    ),
                })}
            </div>
        </div>
    );

    const editor = (
        <div style={arrive(frame, pluginAt, 14)}>
            <Editor
                file="backend/review.ts"
                code={tall ? REVIEW_BODY : REVIEW_CONFIG_CODE}
                size={floor.content}
                at={pluginAt + 4}
                step={1.2}
                accent={ACCENT}
            />
        </div>
    );

    return (
        <>
            <Headline text={STAGE_HEADLINE} at={2} accent={ACCENT} mark={["propose"]} />
            <Body x={x} y={y} w={w}>
                <div
                    style={{
                        display: "grid",
                        gridTemplateColumns: tall ? "1fr" : "1fr 520px",
                        gap: tall ? 16 : 24,
                        alignItems: "start",
                    }}
                >
                    {editor}
                    {card}
                </div>
            </Body>
        </>
    );
};

/* ── hold: the proposal waits in the staged table ───────────────────── */

const HOLD_HEADLINE = "Staged out of reach of users.";

const Hold: React.FC = () => {
    const frame = useCurrentFrame();
    const { x, y, w, format } = useBodyFor(HOLD_HEADLINE);
    const tall = format === "tall";
    const floor = TYPE_FLOOR[format];
    const opAt = [
        useCue({ line: "hold", word: "insert", plus: -4 }) ?? 9999,
        useCue({ line: "hold", word: "update", plus: -4 }) ?? 9999,
        useCue({ line: "hold", word: "delete", plus: -4 }) ?? 9999,
    ];
    const landsAt = useCue({ line: "hold", word: "lands", plus: -4 }) ?? 9999;
    const stagedAt = useCue({ line: "hold", word: "staged", plus: -4 }) ?? 9999;
    const usersAt = useCue({ line: "hold", word: "regular", plus: -4 }) ?? 9999;

    const draw = ramp(frame, landsAt, 14, SHIFT);
    const travel = ramp(frame, landsAt + 4, 18, SHIFT);
    const dotO = Math.min(ramp(frame, landsAt + 4, 4), 1 - ramp(frame, landsAt + 22, 8));
    const pending = ramp(frame, stagedAt, 12, SHIFT);
    const hidden = ramp(frame, usersAt, 12, SHIFT);
    const mono = floor.content;

    const agentCard = (
        <div
            style={{
                borderRadius: RADIUS.xl,
                border: `1px solid ${SURFACE.hairlineStrong}`,
                background: SURFACE.sheet,
                padding: tall ? "16px 20px" : "22px 24px",
                display: "flex",
                flexDirection: "column",
                gap: tall ? 12 : 16,
            }}
        >
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                <KeyIcon size={22} color={ACCENT} />
                <span style={{ fontFamily: FONT.mono, fontSize: mono, color: INK.high, fontWeight: 600 }}>support-agent</span>
                <span style={{ fontFamily: FONT.mono, fontSize: mono, color: INK.copy }}>{KEY}</span>
            </div>
            <div
                style={{
                    padding: tall ? "12px 14px" : "14px 16px",
                    borderRadius: RADIUS.lg,
                    background: SURFACE.well,
                    border: `1px solid ${SURFACE.hairline}`,
                    fontFamily: FONT.mono,
                    fontSize: mono,
                    lineHeight: 1.45,
                }}
            >
                <div>
                    <span style={{ color: ACCENT, fontWeight: 600 }}>POST</span> <span style={{ color: INK.high }}>{tall ? "/api/functions/review/changes" : "/api/functions/review"}</span>
                </div>
                {!tall && <div style={{ color: INK.high }}>{"  /changes"}</div>}
                <div style={{ color: INK.copy, whiteSpace: "pre" }}>
                    {`{ collection: "orders",\n  operation: "update",\n  recordId: "1042",\n  data: { status: "refunded" } }`}
                </div>
            </div>
            <div style={{ display: "flex", gap: 10 }}>
                {(["insert", "update", "delete"] as const).map((op, i) => {
                    const active = op === "update";
                    return (
                        <span
                            key={op}
                            style={{
                                fontFamily: FONT.mono,
                                fontWeight: 600,
                                fontSize: mono,
                                padding: "5px 12px",
                                borderRadius: RADIUS.md,
                                border: `1px solid ${active ? ACCENT : SURFACE.hairlineStrong}`,
                                background: active ? AMBER_SOFT : SURFACE.well,
                                color: active ? ACCENT : INK.copy,
                                ...arrive(frame, opAt[i], 8, 14),
                            }}
                        >
                            {op}
                        </span>
                    );
                })}
            </div>
        </div>
    );

    /* Wide: a fork — the proposal's route up to the staged table, drawn on
       "lands"; the direct route down to the orders table, refused from the
       start. Tall: one route down. */
    const W = { x0: 4, mid: 66, x1: 140, up: 118, centre: 186, down: 300 };
    const dot = (() => {
        if (tall) return { cx: 12, cy: interpolate(travel, [0, 1], [6, 40]) };
        const a = W.mid - W.x0;
        const b = W.centre - W.up;
        const c = W.x1 - 4 - W.mid;
        const d = travel * (a + b + c);
        if (d < a) return { cx: W.x0 + d, cy: W.centre };
        if (d < a + b) return { cx: W.mid, cy: W.centre - (d - a) };
        return { cx: W.mid + (d - a - b), cy: W.up };
    })();
    const connector = tall ? (
        <div style={{ display: "flex", justifyContent: "center", height: 56 }}>
            <svg width={24} height={56} viewBox="0 0 24 56" fill="none">
                <path d="M 12 4 L 12 44" stroke={ACCENT} strokeWidth="2.5" pathLength={1} strokeDasharray="1" strokeDashoffset={1 - draw} />
                <polygon points="6,42 18,42 12,52" fill={ACCENT} opacity={draw} />
                <circle cx={dot.cx} cy={dot.cy} r="5" fill={ACCENT} opacity={dotO} />
            </svg>
        </div>
    ) : (
        <div style={{ display: "flex", alignItems: "center", justifyContent: "center" }}>
            <svg width={150} height={372} viewBox="0 0 150 372" fill="none">
                <path
                    d={`M ${W.x0} ${W.centre} L ${W.mid} ${W.centre} L ${W.mid} ${W.up} L ${W.x1} ${W.up}`}
                    stroke={ACCENT}
                    strokeWidth="2.5"
                    pathLength={1}
                    strokeDasharray="1"
                    strokeDashoffset={1 - draw}
                />
                <polygon points={`${W.x1 - 6},${W.up - 6} ${W.x1 + 6},${W.up} ${W.x1 - 6},${W.up + 6}`} fill={ACCENT} opacity={draw} />
                <circle cx={dot.cx} cy={dot.cy} r="5.5" fill={ACCENT} opacity={dotO} />
                <g>
                    <path d={`M ${W.x0} ${W.centre} L ${W.mid} ${W.centre} L ${W.mid} ${W.down} L ${W.x1 - 2} ${W.down}`} stroke={CORAL} strokeWidth="2" strokeDasharray="6 6" opacity={0.75} />
                    <circle cx="100" cy={W.down} r="12" fill={GROUND.base} stroke={CORAL} strokeWidth="2" />
                    <path d={`M 95 ${W.down - 5} L 105 ${W.down + 5} M 105 ${W.down - 5} L 95 ${W.down + 5}`} stroke={CORAL} strokeWidth="2" strokeLinecap="round" />
                </g>
            </svg>
        </div>
    );

    const stagedTable = (
        <div
            style={{
                borderRadius: RADIUS.xl,
                border: `1px solid ${tint(pending, SURFACE.hairlineStrong, ACCENT)}`,
                background: SURFACE.sheet,
                padding: tall ? "16px 20px" : "20px 24px",
                display: "flex",
                flexDirection: "column",
                gap: 12,
                ...arrive(frame, landsAt + 10),
            }}
        >
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    <DatabaseIcon size={22} color={ACCENT} />
                    <span style={{ fontFamily: FONT.mono, fontWeight: 600, fontSize: tall ? 22 : 23, color: INK.high }}>cora.staged_changes</span>
                </div>
                <Chip color={ACCENT} none={AMBER_NONE} fill={pending} size={floor.chrome}>
                    PENDING
                </Chip>
            </div>
            <div
                style={{
                    padding: tall ? "10px 14px" : "12px 16px",
                    borderRadius: RADIUS.lg,
                    background: SURFACE.well,
                    border: `1px solid ${SURFACE.hairline}`,
                    fontFamily: FONT.mono,
                    fontSize: mono,
                    color: INK.copy,
                    display: "flex",
                    justifyContent: "space-between",
                    gap: 12,
                }}
            >
                <span>
                    <span style={{ color: ACCENT }}>update</span> orders 1042
                </span>
                <span style={{ color: INK.high }}>status → "refunded"</span>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 10, fontFamily: FONT.mono, fontSize: mono, color: tint(hidden, INK.copy, CYAN), ...arrive(frame, usersAt, 8, 14) }}>
                <EyeOffIcon size={20} color={CYAN} />
                <span>cora_user cannot read it</span>
            </div>
        </div>
    );

    const liveTable = (
        <div
            style={{
                borderRadius: RADIUS.xl,
                border: `1px solid ${SURFACE.hairlineStrong}`,
                background: SURFACE.sheet,
                padding: "20px 24px",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 12,
            }}
        >
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                <ShieldCheckIcon size={22} color={GREEN} />
                <span style={{ fontFamily: FONT.mono, fontWeight: 600, fontSize: 23, color: INK.high }}>orders</span>
            </div>
            <span style={{ fontFamily: FONT.mono, fontSize: mono, color: INK.copy }}>
                1042 · status <span style={{ color: GREEN }}>"paid"</span>
            </span>
        </div>
    );

    return (
        <>
            <Headline text={HOLD_HEADLINE} at={2} accent={ACCENT} mark={["Staged"]} />
            <Body x={x} y={y} w={w}>
                {tall ? (
                    <div style={{ display: "flex", flexDirection: "column" }}>
                        {agentCard}
                        {connector}
                        {stagedTable}
                    </div>
                ) : (
                    <div style={{ display: "grid", gridTemplateColumns: "470px 150px 1fr", alignItems: "center" }}>
                        {agentCard}
                        {connector}
                        <div style={{ display: "flex", flexDirection: "column", gap: 60 }}>
                            {stagedTable}
                            {liveTable}
                        </div>
                    </div>
                )}
            </Body>
        </>
    );
};

/* ── diff: a person reads it and approves ───────────────────────────── */

const DIFF_HEADLINE = "Read the diff. Click approve.";

interface DiffRow {
    field: string;
    before: string;
    after: string;
}

const DIFF_ROWS: readonly DiffRow[] = [
    { field: "status", before: "paid", after: "refunded" },
    { field: "refund_amount", before: "0.00", after: "149.00" },
];

const Diff: React.FC = () => {
    const frame = useCurrentFrame();
    const { x, y, w, format } = useBodyFor(DIFF_HEADLINE);
    const tall = format === "tall";
    const floor = TYPE_FLOOR[format];
    /* Words of the diff line by index where a word comes twice ("agent"). */
    const diffAt = useCue({ line: "diff", word: "diff", plus: -4 }) ?? 9999;
    const agentAt = useCue({ line: "diff", word: 14, plus: -4 }) ?? 9999;
    const approveAt = useCue({ line: "diff", word: "approves", plus: -4 }) ?? 9999;
    const personAt = useCue({ line: "diff", word: "signed-in", plus: -4 }) ?? 9999;
    const keyAt = useCue({ line: "diff", word: 30, plus: -4 }) ?? 9999;
    const refusedAt = useCue({ line: "diff", word: "four-oh-three", plus: -4 }) ?? 9999;

    const cursorMove = ramp(frame, approveAt - 16, 16, SHIFT);
    const pressDown = ramp(frame, approveAt, 4, SHIFT) * (1 - ramp(frame, approveAt + 5, 5, SHIFT));
    const approved = ramp(frame, approveAt + 4, 12, SHIFT);
    const cursorFade = 1 - ramp(frame, approveAt + 20, 10, SHIFT);
    const cols = tall ? "1.15fr 1fr 34px 1fr" : "1.2fr 1fr 44px 1fr";
    const rowSize = tall ? 22 : 23;

    const queue = (
        <div
            style={{
                borderRadius: RADIUS.xl,
                border: `1px solid ${tint(approved, SURFACE.hairlineStrong, "rgba(52,211,153,0.45)")}`,
                background: SURFACE.sheet,
                overflow: "hidden",
            }}
        >
            {/* Header: the queue, and how many wait */}
            <div
                style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    padding: tall ? "12px 20px" : "13px 24px",
                    borderBottom: `1px solid ${SURFACE.hairline}`,
                }}
            >
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    <Dot color={tint(approved, ACCENT, GREEN)} size={6} />
                    <span style={{ fontFamily: FONT.mono, fontSize: floor.chrome, letterSpacing: "0.06em", color: INK.copy }}>
                        REVIEW QUEUE: <span style={{ color: INK.high, fontWeight: 600 }}>ORDERS</span>
                    </span>
                </div>
                <Chip color={GREEN} none={GREEN_NONE} fill={0} size={floor.chrome} style={{ borderColor: tint(approved, SURFACE.hairlineStrong, GREEN_EDGE), color: tint(approved, INK.copy, GREEN) }}>
                    <Swap at={approveAt + 4} from="1 PENDING" to="0 PENDING" align="end" />
                </Chip>
            </div>

            {/* The change and who proposed it */}
            <div
                style={{
                    padding: tall ? "14px 20px" : "16px 24px",
                    borderBottom: `1px solid ${SURFACE.hairline}`,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 14,
                }}
            >
                <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                    <span style={{ fontFamily: FONT.mono, fontWeight: 600, fontSize: floor.chrome, padding: "4px 10px", borderRadius: RADIUS.md, border: `1px solid ${SURFACE.hairlineStrong}`, color: ACCENT }}>
                        UPDATE
                    </span>
                    <span style={{ fontFamily: FONT.mono, fontWeight: 600, fontSize: tall ? 22 : 24, color: INK.high }}>1042</span>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 10, fontFamily: FONT.mono, fontSize: floor.content, color: INK.copy, ...arrive(frame, agentAt, 8, 14) }}>
                    <KeyIcon size={20} color={ACCENT} />
                    <span>
                        {KEY} · <span style={{ color: INK.high }}>support-agent</span>
                    </span>
                </div>
            </div>

            {/* The cell-level diff */}
            <div style={{ padding: tall ? "14px 20px" : "20px 24px" }}>
                <div style={{ borderRadius: RADIUS.lg, border: `1px solid ${SURFACE.hairline}`, background: SURFACE.well, overflow: "hidden" }}>
                    <div
                        style={{
                            display: "grid",
                            gridTemplateColumns: cols,
                            padding: tall ? "10px 16px" : "12px 20px",
                            borderBottom: `1px solid ${SURFACE.hairline}`,
                            fontFamily: FONT.mono,
                            fontSize: floor.chrome,
                            letterSpacing: TRACKING.eyebrow,
                            color: INK.muted,
                        }}
                    >
                        <span>FIELD</span>
                        <span>BEFORE</span>
                        <span />
                        <span>AFTER</span>
                    </div>
                    {DIFF_ROWS.map((row, i) => (
                        <div
                            key={row.field}
                            style={{
                                display: "grid",
                                gridTemplateColumns: cols,
                                alignItems: "center",
                                padding: tall ? "12px 16px" : "16px 20px",
                                borderBottom: i === 0 ? `1px solid ${SURFACE.hairline}` : undefined,
                                fontFamily: FONT.mono,
                                fontSize: rowSize,
                                ...arrive(frame, diffAt + 4 + i * 6, 8, 14),
                            }}
                        >
                            <span style={{ color: INK.high }}>{row.field}</span>
                            <span>
                                <span style={{ display: "inline-block", padding: "3px 10px", borderRadius: RADIUS.md, background: CORAL_SOFT, color: CORAL, textDecoration: "line-through" }}>{row.before}</span>
                            </span>
                            <span style={{ color: INK.muted, textAlign: "center" }}>→</span>
                            <span>
                                <span
                                    style={{
                                        display: "inline-block",
                                        padding: "3px 10px",
                                        borderRadius: RADIUS.md,
                                        background: tint(approved, AMBER_SOFT, GREEN_SOFT),
                                        border: `1px solid ${tint(approved, AMBER_EDGE, GREEN_EDGE)}`,
                                        color: tint(approved, ACCENT, GREEN),
                                        fontWeight: 600,
                                    }}
                                >
                                    {row.after}
                                </span>
                            </span>
                        </div>
                    ))}
                </div>
            </div>

            {/* Actions */}
            <div
                style={{
                    padding: tall ? "12px 20px 16px" : "14px 24px 20px",
                    borderTop: `1px solid ${SURFACE.hairline}`,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: tall ? "flex-end" : "space-between",
                    gap: 16,
                }}
            >
                {!tall && <div style={{ fontFamily: FONT.mono, fontSize: floor.chrome, color: INK.muted }}>a to approve · r to reject</div>}
                <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                    <div
                        style={{
                            padding: tall ? "10px 20px" : "11px 24px",
                            borderRadius: RADIUS.lg,
                            border: `1px solid ${SURFACE.hairlineStrong}`,
                            background: SURFACE.well,
                            fontFamily: FONT.body,
                            fontWeight: 500,
                            fontSize: tall ? 22 : 20,
                            color: INK.copy,
                            opacity: 1 - 0.55 * approved,
                        }}
                    >
                        Reject
                    </div>
                    <div style={{ position: "relative" }}>
                        <div
                            style={{
                                padding: tall ? "10px 24px" : "11px 28px",
                                borderRadius: RADIUS.lg,
                                background: tint(approved, PRIMARY, GREEN),
                                color: tint(approved, "#FFFFFF", GROUND.base),
                                fontFamily: FONT.body,
                                fontWeight: 600,
                                fontSize: tall ? 22 : 21,
                                transform: `scale(${1 - pressDown * 0.05})`,
                            }}
                        >
                            <Swap at={approveAt + 4} from="Approve" to="✓ Approved" align="center" />
                        </div>
                        {cursorMove > 0 && cursorFade > 0 && (
                            <div
                                style={{
                                    position: "absolute",
                                    left: interpolate(cursorMove, [0, 1], [150, 60]),
                                    top: interpolate(cursorMove, [0, 1], [70, 22]),
                                    opacity: Math.min(1, cursorMove * 3) * cursorFade,
                                    pointerEvents: "none",
                                }}
                            >
                                <PointerCursor size={30} pressed={pressDown} />
                            </div>
                        )}
                    </div>
                </div>
            </div>
        </div>
    );

    /* Who may decide: the same approval, by a person and by an agent's key
       (README: "A decision made with an API key answers
       `403 HUMAN_REVIEW_REQUIRED`"). */
    const refused = ramp(frame, refusedAt, 12, SHIFT);
    const decide = (
        <div
            style={{
                borderRadius: RADIUS.xl,
                border: `1px solid ${tint(refused, SURFACE.hairlineStrong, CORAL_EDGE)}`,
                background: SURFACE.sheet,
                overflow: "hidden",
                ...arrive(frame, personAt, 14),
            }}
        >
            <div style={{ padding: tall ? "12px 20px" : "13px 22px", borderBottom: `1px solid ${SURFACE.hairline}`, fontFamily: FONT.mono, fontSize: floor.content, color: INK.copy, lineHeight: 1.4 }}>
                <span style={{ color: INK.high, fontWeight: 600 }}>POST</span> /api/functions/review{tall ? "" : <br />}
                {tall ? "" : "  "}/changes/:id/approve
            </div>
            <div style={{ padding: tall ? "12px 20px 16px" : "16px 22px 20px", display: "flex", flexDirection: "column", gap: tall ? 12 : 16 }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
                    <span style={{ fontFamily: FONT.body, fontSize: tall ? 22 : 21, color: INK.high }}>Signed-in reviewer</span>
                    <span style={{ fontFamily: FONT.mono, fontWeight: 600, fontSize: floor.content + 2, color: GREEN }}>200 approved</span>
                </div>
                <div style={{ height: 1, background: SURFACE.hairline, ...arrive(frame, keyAt, 0, 10) }} />
                <div style={{ display: "flex", flexDirection: tall ? "row" : "column", alignItems: tall ? "center" : "flex-start", justifyContent: "space-between", gap: tall ? 12 : 10, ...arrive(frame, keyAt, 10, 14) }}>
                    <span style={{ display: "flex", alignItems: "center", gap: 10, fontFamily: FONT.mono, fontSize: floor.content, color: INK.copy }}>
                        <KeyIcon size={20} color={ACCENT} />
                        {KEY}
                    </span>
                    <span style={{ fontFamily: FONT.mono, fontWeight: 600, fontSize: floor.content + 2, color: CORAL, ...arrive(frame, refusedAt, 10, 14) }}>403 HUMAN_REVIEW_REQUIRED</span>
                </div>
            </div>
        </div>
    );

    return (
        <>
            <Headline text={DIFF_HEADLINE} at={2} accent={GREEN} mark={["approve"]} />
            <Body x={x} y={y} w={w}>
                <div style={{ display: "grid", gridTemplateColumns: tall ? "1fr" : "1fr 470px", gap: tall ? 14 : 24, alignItems: "start" }}>
                    {queue}
                    {decide}
                </div>
            </Body>
        </>
    );
};

/* ── apply: one transaction, the reviewer's RLS ─────────────────────── */

const APPLY_HEADLINE = "One transaction. Your RLS.";

interface SqlStep {
    sql: string;
    /** Tall sets the long statement on two lines. */
    tallSql?: string;
    tag: string;
    accent: string;
}

const SQL_STEPS: readonly SqlStep[] = [
    { sql: "BEGIN;", tag: "ATOMIC", accent: INK.high },
    { sql: "SET LOCAL ROLE cora_user;  -- the reviewer", tallSql: "SET LOCAL ROLE cora_user;", tag: "RLS ON", accent: CYAN },
    {
        sql: "UPDATE orders SET status = 'refunded',\n  refund_amount = 149.00 WHERE id = 1042;",
        tallSql: "UPDATE orders\n  SET status = 'refunded',\n  refund_amount = 149.00\n  WHERE id = 1042;",
        tag: "1 ROW",
        accent: GREEN,
    },
    { sql: "COMMIT;", tag: "APPLIED", accent: GREEN },
];

const Apply: React.FC = () => {
    const frame = useCurrentFrame();
    const { x, y, w, format } = useBodyFor(APPLY_HEADLINE);
    const tall = format === "tall";
    const floor = TYPE_FLOOR[format];
    const stepAt = [
        useCue({ line: "apply", word: "transaction", plus: -4 }) ?? 9999,
        useCue({ line: "apply", word: "reviewer's", plus: -4 }) ?? 9999,
        useCue({ line: "apply", word: "row-level", plus: -4 }) ?? 9999,
        useCue({ line: "apply", word: "security", plus: 2 }) ?? 9999,
    ];
    const committed = ramp(frame, stepAt[3] + 4, 12, SHIFT);

    return (
        <>
            <Headline text={APPLY_HEADLINE} at={2} accent={GREEN} mark={["Your", "RLS"]} />
            <Body x={x} y={y} w={w}>
                <div
                    style={{
                        borderRadius: RADIUS.xl,
                        border: `1px solid ${tint(committed, SURFACE.hairlineStrong, GREEN_EDGE)}`,
                        background: SURFACE.well,
                        overflow: "hidden",
                    }}
                >
                    <div
                        style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            padding: tall ? "12px 18px" : "13px 24px",
                            background: SURFACE.sheet,
                            borderBottom: `1px solid ${SURFACE.hairline}`,
                        }}
                    >
                        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                            <Dot color={tint(committed, CYAN, GREEN)} size={6} />
                            <span style={{ fontFamily: FONT.mono, fontSize: floor.chrome, letterSpacing: TRACKING.eyebrow, color: INK.copy }}>POSTGRES</span>
                        </div>
                        <span style={arrive(frame, stepAt[0], 8, 14)}>
                            <Chip color={tint(committed, ACCENT, GREEN)} none={tint(committed, AMBER_SOFT, GREEN_NONE)} fill={committed} size={floor.chrome}>
                                <Swap at={stepAt[3] + 4} from="IN TRANSACTION" to="✓ COMMITTED" align="end" />
                            </Chip>
                        </span>
                    </div>

                    <div style={{ padding: tall ? "14px 16px" : "20px 24px", display: "flex", flexDirection: "column", gap: tall ? 10 : 12 }}>
                        {SQL_STEPS.map((step, i) => (
                            <div
                                key={step.tag}
                                style={{
                                    display: "flex",
                                    alignItems: "center",
                                    justifyContent: "space-between",
                                    gap: 14,
                                    padding: tall ? "10px 14px" : "13px 18px",
                                    borderRadius: RADIUS.lg,
                                    border: `1px solid ${step.accent === INK.high ? SURFACE.hairlineStrong : step.accent}`,
                                    background: "rgba(255,255,255,0.03)",
                                    ...arrive(frame, stepAt[i], 10, 16),
                                }}
                            >
                                <div style={{ display: "flex", alignItems: "center", gap: 14, minWidth: 0, flex: 1 }}>
                                    <span style={{ fontFamily: FONT.mono, fontSize: floor.chrome, color: INK.muted, flexShrink: 0 }}>{String(i + 1).padStart(2, "0")}</span>
                                    <span style={{ fontFamily: FONT.mono, fontSize: tall ? 22 : 22, color: INK.high, lineHeight: 1.4, whiteSpace: "pre" }}>
                                        {tall && step.tallSql ? step.tallSql : step.sql}
                                    </span>
                                </div>
                                <span
                                    style={{
                                        fontFamily: FONT.mono,
                                        fontWeight: 600,
                                        fontSize: floor.chrome,
                                        padding: "4px 10px",
                                        borderRadius: RADIUS.md,
                                        border: `1px solid ${step.accent}`,
                                        color: step.accent,
                                        flexShrink: 0,
                                    }}
                                >
                                    {step.tag}
                                </span>
                            </div>
                        ))}
                    </div>
                </div>
            </Body>
        </>
    );
};

const Close: React.FC = () => null;

export const REVIEW_QUEUE: FilmSpec = checkFilm({
    id: "review-queue",
    number: 2,
    title: "Agents propose, humans approve",
    accent: ACCENT,
    backdrop: "neat",
    palette: "tide",
    endCommand: "pnpm add @corabase/plugin-review",
    script: SCRIPT,
    toCorner: { line: "hook", end: true, plus: 2 },
    close: { line: "close", plus: -2 },
    scenes: [
        { id: "stage", at: { line: "stage", plus: -16 }, render: Stage, roll: 0.28 },
        { id: "hold", at: { line: "hold", plus: 0 }, render: Hold, roll: 0.52 },
        { id: "diff", at: { line: "diff", plus: 0 }, render: Diff, roll: 0.72 },
        { id: "apply", at: { line: "apply", plus: 0 }, render: Apply, roll: 0.16, bright: true },
        { id: "close", at: { line: "close", plus: 24 }, render: Close, roll: 0.5 },
    ],
});
