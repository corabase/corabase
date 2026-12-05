import React from "react";
import { useCurrentFrame } from "remotion";
import { ENTER, SHIFT, ramp } from "../../components/motion";
import { CHROMA, FONT, GROUND, INK, RADIUS, SURFACE } from "../../theme";
import {
    Body,
    checkFilm,
    Editor,
    Headline,
    lines,
    Log,
    Pill,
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
 * 06 — PROVE PERMISSIONS BEFORE PROD (`rls-simulate`).
 *
 * Stop eyeballing raw Postgres CREATE POLICY SQL and hoping buyers cannot
 * read someone else's invoices. Run `cora rls simulate`, or pass
 * `<Corabase simulateAccess>` for the admin panel's "Simulate access" pill,
 * to see per-table visibility for a role, a user or a scoped key, and let
 * `cora verify` catch `rls-policy-recursion` (42P17) loops before deploy.
 *
 * Proof: website/src/content/docs/docs/cli/project.md (`cora rls simulate`),
 * packages/cli/src/commands/rls.ts (its output), packages/cli/src/commands/
 * verify.ts (`checkPolicyRecursion`, `printReport`), packages/app/src/
 * locales/en.ts (`rls_simulate_*`).
 */

const ACCENT = CHROMA.cyan;
const CORAL = CHROMA.coral;
const GREEN = "#34D399";

const SCRIPT = lines([
    ["hook", "Almost nobody tests row-level security across five roles and fifteen tables, because doing it by hand takes days."],
    ["guess", "So teams eyeball the SQL, push to production, and hope one buyer can't read someone else's invoices."],
    ["sim", "With Corabase, run the simulator from the terminal, or switch on Simulate Access in the admin panel."],
    ["matrix", "Pick any person, role, or scoped agent key, and see, across every table, what Postgres serves and what comes back forbidden."],
    ["loop", "Before you deploy, the verifier also catches policies that reference each other in a loop. In production, that fails every query with infinite recursion."],
    ["close", "Stop guessing what your rules allow. Prove it before launch."],
]);

/** A cue that has not been said yet is never reached. */
const NEVER = 9999;

/* ── inline icons (no emojis) ───────────────────────────────────────── */

const SearchAlertIcon: React.FC<{ color: string; size?: number }> = ({ color, size = 20 }) => (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" style={{ flexShrink: 0 }}>
        <circle cx="9" cy="9" r="6" stroke={color} strokeWidth="1.7" />
        <path d="M13.6 13.6L17.5 17.5" stroke={color} strokeWidth="1.8" strokeLinecap="round" />
        <path d="M9 6.3V9.5M9 11.7V11.8" stroke={color} strokeWidth="1.7" strokeLinecap="round" />
    </svg>
);

const EyeIcon: React.FC<{ color: string; size?: number }> = ({ color, size = 18 }) => (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" style={{ flexShrink: 0 }}>
        <path
            d="M2.2 10C3.8 6.7 6.7 4.8 10 4.8C13.3 4.8 16.2 6.7 17.8 10C16.2 13.3 13.3 15.2 10 15.2C6.7 15.2 3.8 13.3 2.2 10Z"
            stroke={color}
            strokeWidth="1.6"
        />
        <circle cx="10" cy="10" r="2.4" stroke={color} strokeWidth="1.6" />
    </svg>
);

/** Arrival: absent, then up into place. */
const arrive = (t: number, distance = 12): React.CSSProperties => ({
    opacity: t,
    transform: t < 1 ? `translateY(${(1 - t) * distance}px)` : undefined,
});

/* ── scene 1: guess ─────────────────────────────────────────────────── */

/* Hand-written in a migration, the way the script's teams do it. The role a
   Corabase request runs as is `cora_user`; `cora.uid()` is the caller's id. */
const TANGLED_SQL = `CREATE POLICY orders_buyer_read ON orders
  FOR SELECT TO cora_user
  USING (buyer_id::text = (SELECT cora.uid()));

CREATE POLICY invoices_buyer_read ON invoices
  FOR SELECT TO cora_user
  USING (status <> 'draft');`;

const H_GUESS = "Eyeballing SQL hides leaks.";

const Guess: React.FC = () => {
    const frame = useCurrentFrame();
    const { x, y, w, format } = useBodyFor(H_GUESS);
    const tall = format === "tall";
    const floor = TYPE_FLOOR[format];

    const atPush = useCue({ line: "guess", word: "production", plus: -4 }) ?? NEVER;
    const atHope = useCue({ line: "guess", word: "hope", plus: -4 }) ?? NEVER;
    const atInvoices = useCue({ line: "guess", word: "invoices", plus: -4 }) ?? NEVER;

    const band = ramp(frame, atHope, 14, ENTER);
    const card = ramp(frame, atInvoices, 18, ENTER);

    const codeSize = tall ? floor.content : 22;
    const lineH = codeSize * 1.65;

    const editor = (
        <Editor file="migrations/0014_rls_policies.sql" code={TANGLED_SQL} size={codeSize} at={4} step={3} accent={CORAL} sql>
            {/* The leaky invoices policy, lines 5–7, marked on "hope". */}
            <div
                style={{
                    position: "absolute",
                    // Spans the gutter too, so the line numbers sit inside the band.
                    left: -codeSize * 2.4 + 10,
                    right: 14,
                    top: lineH * 4 - 3,
                    height: lineH * 3 + 6,
                    borderRadius: RADIUS.lg,
                    background: `rgba(251,80,102,${0.14 * band})`,
                    border: `1.5px solid rgba(251,80,102,${0.85 * band})`,
                    pointerEvents: "none",
                }}
            />
        </Editor>
    );

    const pushed = (
        <div style={{ display: "flex" }}>
            <Pill at={atPush} size={floor.content} color={INK.copy}>
                pushed to production
            </Pill>
        </div>
    );

    const callout = (
        <div
            style={{
                padding: tall ? "16px 20px" : "20px 24px",
                borderRadius: RADIUS.xl,
                background: SURFACE.well,
                border: `2px solid ${CORAL}`,
                ...arrive(card, 14),
            }}
        >
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, marginBottom: 10 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    <SearchAlertIcon color={CORAL} size={22} />
                    <span style={{ fontFamily: FONT.mono, fontSize: floor.chrome, letterSpacing: "0.14em", color: CORAL, fontWeight: 600 }}>
                        CROSS-TENANT LEAK
                    </span>
                </div>
                <span
                    style={{
                        fontFamily: FONT.mono,
                        fontSize: floor.chrome,
                        color: GROUND.base,
                        background: CORAL,
                        padding: "2px 9px",
                        borderRadius: RADIUS.md,
                        fontWeight: 600,
                        whiteSpace: "nowrap",
                    }}
                >
                    LINES 5–7
                </span>
            </div>
            <div style={{ fontFamily: FONT.mono, fontSize: tall ? 24 : 24, color: INK.high, fontWeight: 600 }}>invoices: no buyer check</div>
            <div style={{ fontFamily: FONT.body, fontSize: floor.content + 2, color: INK.copy, marginTop: 6, lineHeight: 1.35 }}>
                Every buyer reads every invoice that isn't a draft.
            </div>
        </div>
    );

    return (
        <>
            <Headline text={H_GUESS} at={0} accent={ACCENT} mark={["hides", "leaks."]} />
            <Body x={x} y={y} w={w}>
                {tall ? (
                    <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
                        {editor}
                        {pushed}
                        {callout}
                    </div>
                ) : (
                    <div style={{ display: "flex", gap: 28, alignItems: "flex-start" }}>
                        <div style={{ flex: "0 0 820px" }}>{editor}</div>
                        <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 0 }}>
                            {pushed}
                            {/* Level with the band: the tab, the editor's top pad, four lines. */}
                            <div style={{ marginTop: 50 + 18 + lineH * 4 - 3 - 56 }}>{callout}</div>
                        </div>
                    </div>
                )}
            </Body>
        </>
    );
};

/* ── scene 2: sim ───────────────────────────────────────────────────── */

const H_SIM = "Simulate from the CLI or the admin panel.";

const Sim: React.FC = () => {
    const frame = useCurrentFrame();
    const { x, y, w, format } = useBodyFor(H_SIM);
    const tall = format === "tall";
    const floor = TYPE_FLOOR[format];

    const atSimulator = useCue({ line: "sim", word: "simulator", plus: -4 }) ?? NEVER;
    const atSwitch = useCue({ line: "sim", word: "switch", plus: -4 }) ?? NEVER;
    const atAdmin = useCue({ line: "sim", word: "admin", plus: -4 }) ?? NEVER;

    const on = ramp(frame, atSwitch, 12, SHIFT);
    const banner = ramp(frame, atAdmin, 16, ENTER);

    const cmd = "cora rls simulate --user 3f0c9a7e-…";
    const typed = atSimulator + cmd.length * 0.4 + 4;
    const logSize = tall ? floor.content : 19;

    return (
        <>
            <Headline text={H_SIM} at={0} accent={ACCENT} mark={["CLI", "admin", "panel."]} />
            <Body x={x} y={y} w={w}>
                <div style={{ display: "flex", flexDirection: tall ? "column" : "row", gap: tall ? 20 : 24, alignItems: "stretch" }}>
                    {/* The terminal: up on the cut, types on "simulator". */}
                    <div style={{ flex: tall ? undefined : "0 0 700px" }}>
                        <Window title="zsh — cora rls" at={-16} pad={tall ? "16px 20px" : "20px 24px"}>
                            <div style={{ minHeight: logSize * 1.6 * 6 + 4, whiteSpace: "nowrap" }}>
                                <Prompt command={cmd} at={atSimulator} size={tall ? floor.content : 20} rate={0.4} />
                                <Log
                                    size={logSize}
                                    lines={[
                                        { text: "  As 3f0c9a7e-…  roles: buyer", at: typed, color: INK.high },
                                        { text: "  orders      1 of 42 rows", at: typed + 4, color: GREEN },
                                        { text: "  invoices    1 of 42 rows", at: typed + 8, color: GREEN },
                                        { text: "  customers   1 of 18 rows", at: typed + 12, color: GREEN },
                                        { text: "  audit_logs  0 of 904 rows  (policies hide every row)", at: typed + 16, color: CORAL },
                                    ]}
                                />
                            </div>
                        </Window>
                    </div>

                    {/* The admin panel: up on the cut, its pill switched on on "switch". */}
                    <div
                        style={{
                            flex: 1,
                            borderRadius: RADIUS.xl,
                            border: `1.5px solid ${tint(on, SURFACE.hairlineStrong, ACCENT)}`,
                            background: SURFACE.well,
                            overflow: "hidden",
                            display: "flex",
                            flexDirection: "column",
                        }}
                    >
                        <div
                            style={{
                                padding: tall ? "12px 18px" : "14px 20px",
                                background: SURFACE.sheet,
                                borderBottom: `1px solid ${SURFACE.hairline}`,
                                display: "flex",
                                alignItems: "center",
                                justifyContent: "space-between",
                                gap: 12,
                            }}
                        >
                            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                                <span style={{ width: 6, height: 6, borderRadius: 99, background: ACCENT, flexShrink: 0 }} />
                                <span style={{ fontFamily: FONT.mono, fontSize: floor.chrome, letterSpacing: "0.08em", color: INK.copy }}>
                                    Admin panel
                                </span>
                            </div>
                            <div
                                style={{
                                    display: "flex",
                                    alignItems: "center",
                                    gap: 8,
                                    padding: "6px 14px",
                                    borderRadius: 99,
                                    background: tint(on, "rgba(54,204,214,0)", ACCENT),
                                    border: `1.5px solid ${tint(on, SURFACE.hairlineStrong, ACCENT)}`,
                                }}
                            >
                                <EyeIcon color={tint(on, INK.muted, GROUND.base)} size={20} />
                                <span style={{ fontFamily: FONT.body, fontSize: floor.content, color: tint(on, INK.copy, GROUND.base), fontWeight: 600 }}>
                                    Simulate access
                                </span>
                            </div>
                        </div>

                        <div style={{ padding: tall ? "16px 20px" : "22px 24px", display: "flex", flexDirection: "column", gap: tall ? 12 : 16 }}>
                            <div
                                style={{
                                    padding: "12px 16px",
                                    borderRadius: RADIUS.lg,
                                    background: SURFACE.sheet,
                                    border: `1px solid ${SURFACE.hairline}`,
                                    fontFamily: FONT.mono,
                                    fontSize: tall ? floor.content : 20,
                                    color: ACCENT,
                                    fontWeight: 600,
                                }}
                            >
                                {"<Corabase simulateAccess>"}
                            </div>
                            {/* What the panel says while simulating (locales/en.ts). */}
                            <div
                                style={{
                                    padding: "12px 16px",
                                    borderRadius: RADIUS.lg,
                                    background: "rgba(54,204,214,0.14)",
                                    border: `1px solid rgba(54,204,214,0.48)`,
                                    ...arrive(banner, 10),
                                }}
                            >
                                <div style={{ fontFamily: FONT.body, fontSize: tall ? floor.content : 22, color: INK.high, fontWeight: 600 }}>
                                    Viewing as role <span style={{ color: ACCENT }}>buyer</span>
                                </div>
                                <div style={{ fontFamily: FONT.body, fontSize: floor.content, color: INK.copy, marginTop: 4 }}>
                                    Editing is off while simulating.
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
            </Body>
        </>
    );
};

/* ── scene 3: matrix ────────────────────────────────────────────────── */

type Kind = "served" | "forbidden";

interface MatrixRow {
    table: string;
    cells: [string, string, string];
    kinds: [Kind, Kind, Kind];
}

/* One column per identity the script names: a person, a role, a scoped key. */
const COLUMNS = [
    { name: "alice", sub: "person", word: "person" },
    { name: "anon", sub: "role", word: "role" },
    { name: "agent key", sub: "scoped", word: "agent" },
] as const;

const MATRIX: MatrixRow[] = [
    { table: "orders", cells: ["1 row", "forbidden", "42 rows"], kinds: ["served", "forbidden", "served"] },
    { table: "invoices", cells: ["1 row", "forbidden", "forbidden"], kinds: ["served", "forbidden", "forbidden"] },
    { table: "audit_logs", cells: ["forbidden", "forbidden", "forbidden"], kinds: ["forbidden", "forbidden", "forbidden"] },
];

const H_MATRIX = "Every table. Every identity.";

const Matrix: React.FC = () => {
    const frame = useCurrentFrame();
    const { x, y, w, format } = useBodyFor(H_MATRIX);
    const tall = format === "tall";
    const floor = TYPE_FLOOR[format];

    const colAt = [
        useCue({ line: "matrix", word: COLUMNS[0].word, plus: -4 }) ?? NEVER,
        useCue({ line: "matrix", word: COLUMNS[1].word, plus: -4 }) ?? NEVER,
        useCue({ line: "matrix", word: COLUMNS[2].word, plus: -4 }) ?? NEVER,
    ];
    const atTable = useCue({ line: "matrix", word: "table", plus: -4 }) ?? NEVER;
    const atServes = useCue({ line: "matrix", word: "serves", plus: -4 }) ?? NEVER;
    const atForbidden = useCue({ line: "matrix", word: "forbidden", plus: -4 }) ?? NEVER;

    const served = ramp(frame, atServes, 12, SHIFT);
    const denied = ramp(frame, atForbidden, 12, SHIFT);

    const tableColW = tall ? 214 : 300;
    const grid = `${tableColW}px repeat(3, 1fr)`;
    const cellSize = tall ? floor.content : 24;

    return (
        <>
            <Headline text={H_MATRIX} at={0} accent={ACCENT} mark={["Every", "identity."]} />
            <Body x={x} y={y} w={w}>
                <div
                    style={{
                        width: tall ? w : 1180,
                        borderRadius: RADIUS.xl,
                        background: SURFACE.well,
                        border: `1px solid ${SURFACE.hairlineStrong}`,
                        overflow: "hidden",
                        // Up on the cut: the shell brings the scene in.
                    }}
                >
                    <div
                        style={{
                            padding: tall ? "12px 18px" : "14px 24px",
                            background: SURFACE.sheet,
                            borderBottom: `1px solid ${SURFACE.hairline}`,
                            display: "flex",
                            alignItems: "center",
                            gap: 10,
                        }}
                    >
                        <span style={{ width: 6, height: 6, borderRadius: 99, background: ACCENT, flexShrink: 0 }} />
                        <span style={{ fontFamily: FONT.mono, fontSize: floor.chrome, letterSpacing: "0.14em", color: INK.copy, fontWeight: 600 }}>
                            ROWS EACH IDENTITY READS
                        </span>
                    </div>

                    {/* Column headers, each on the word that names it. */}
                    <div style={{ display: "grid", gridTemplateColumns: grid, borderBottom: `1px solid ${SURFACE.hairlineStrong}`, background: SURFACE.card }}>
                        <div
                            style={{
                                padding: tall ? "12px 16px" : "14px 24px",
                                fontFamily: FONT.mono,
                                fontSize: floor.chrome,
                                letterSpacing: "0.12em",
                                color: INK.muted,
                                display: "flex",
                                alignItems: "center",
                            }}
                        >
                            TABLE
                        </div>
                        {COLUMNS.map((col, ci) => {
                            const t = ramp(frame, colAt[ci], 16, ENTER);
                            return (
                                <div key={col.name} style={{ padding: tall ? "10px 8px" : "14px 14px", borderLeft: `1px solid ${SURFACE.hairline}`, textAlign: "center" }}>
                                    <div style={arrive(t, 10)}>
                                        <div style={{ fontFamily: FONT.mono, fontSize: tall ? floor.content : 24, color: INK.high, fontWeight: 600, whiteSpace: "nowrap" }}>
                                            {col.name}
                                        </div>
                                        <div style={{ fontFamily: FONT.body, fontSize: floor.chrome, color: INK.muted, marginTop: 2 }}>{col.sub}</div>
                                    </div>
                                </div>
                            );
                        })}
                    </div>

                    {/* Rows: the cells fill on "table", then turn green on "serves", coral on "forbidden". */}
                    {MATRIX.map((row, ri) => (
                        <div
                            key={row.table}
                            style={{
                                display: "grid",
                                gridTemplateColumns: grid,
                                borderBottom: ri < MATRIX.length - 1 ? `1px solid ${SURFACE.hairline}` : undefined,
                            }}
                        >
                            <div
                                style={{
                                    padding: tall ? "26px 16px" : "22px 24px",
                                    fontFamily: FONT.mono,
                                    fontSize: tall ? floor.content : 24,
                                    color: INK.high,
                                    fontWeight: 600,
                                    display: "flex",
                                    alignItems: "center",
                                }}
                            >
                                {row.table}
                            </div>
                            {row.cells.map((text, ci) => {
                                const o = ramp(frame, atTable + ri * 4 + ci * 2, 14, ENTER);
                                const isServed = row.kinds[ci] === "served";
                                const k = isServed ? served : denied;
                                const hue = isServed ? GREEN : CORAL;
                                const fill = isServed ? "rgba(52,211,153," : "rgba(251,80,102,";
                                return (
                                    <div
                                        key={`${row.table}-${ci}`}
                                        style={{
                                            padding: tall ? "12px 6px" : "14px 12px",
                                            borderLeft: `1px solid ${SURFACE.hairline}`,
                                            display: "flex",
                                            alignItems: "center",
                                            justifyContent: "center",
                                        }}
                                    >
                                        <span
                                            style={{
                                                fontFamily: FONT.mono,
                                                fontSize: cellSize,
                                                fontWeight: 600,
                                                color: tint(k, INK.high, hue),
                                                background: `${fill}${0.14 * k})`,
                                                border: `1.5px solid ${tint(k, SURFACE.hairlineStrong, hue)}`,
                                                borderRadius: RADIUS.lg,
                                                padding: tall ? "5px 10px" : "6px 14px",
                                                whiteSpace: "nowrap",
                                                ...arrive(o, 8),
                                            }}
                                        >
                                            {text}
                                        </span>
                                    </div>
                                );
                            })}
                        </div>
                    ))}

                    <div
                        style={{
                            padding: tall ? "12px 18px" : "14px 24px",
                            background: SURFACE.sheet,
                            borderTop: `1px solid ${SURFACE.hairline}`,
                            fontFamily: FONT.mono,
                            fontSize: floor.content,
                            color: INK.copy,
                        }}
                    >
                        Read-only: nothing is written.
                    </div>
                </div>
            </Body>
        </>
    );
};

/* ── scene 4: loop (bright payoff) ──────────────────────────────────── */

const H_LOOP = "Catch recursion before deploy.";

/* A two-node arc, drawn on as it is named rather than looping. */
const ARC_LENGTH = 260;

const Loop: React.FC = () => {
    const frame = useCurrentFrame();
    const { x, y, w, format } = useBodyFor(H_LOOP);
    const tall = format === "tall";
    const floor = TYPE_FLOOR[format];

    const atVerifier = useCue({ line: "loop", word: "verifier", plus: -4 }) ?? NEVER;
    const atCatches = useCue({ line: "loop", word: "catches", plus: -2 }) ?? NEVER;
    const atPolicies = useCue({ line: "loop", word: "policies", plus: -4 }) ?? NEVER;
    const atReference = useCue({ line: "loop", word: "reference", plus: -4 }) ?? NEVER;
    const atOther = useCue({ line: "loop", word: "other", plus: -4 }) ?? NEVER;
    const atLoop = useCue({ line: "loop", word: "loop", plus: -4 }) ?? NEVER;
    const atFails = useCue({ line: "loop", word: "fails", plus: -4 }) ?? NEVER;
    const atRecursion = useCue({ line: "loop", word: "recursion", plus: -4 }) ?? NEVER;

    const nodes = ramp(frame, atPolicies, 16, ENTER);
    const top = ramp(frame, atReference, 16, SHIFT);
    const bottom = ramp(frame, atOther, 16, SHIFT);
    const lit = ramp(frame, atLoop, 12, SHIFT);
    const fails = ramp(frame, atFails, 16, ENTER);

    const cycleCard = (
        <div
            style={{
                width: tall ? w : 500,
                flexShrink: 0,
                borderRadius: RADIUS.xl,
                background: SURFACE.well,
                border: `1.5px solid ${tint(lit, SURFACE.hairlineStrong, CORAL)}`,
                padding: tall ? "14px 20px" : "20px 24px",
                display: "flex",
                flexDirection: "column",
                // Up on the cut: the shell brings the scene in.
            }}
        >
            <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: tall ? 6 : 12 }}>
                <span style={{ width: 6, height: 6, borderRadius: 99, background: CORAL, flexShrink: 0 }} />
                <span style={{ fontFamily: FONT.mono, fontSize: floor.chrome, letterSpacing: "0.04em", color: tint(lit, INK.copy, CORAL), fontWeight: 600 }}>
                    rls-policy-recursion
                </span>
            </div>

            {/* projects' read policy reads members; members' reads projects. */}
            <svg viewBox="0 0 460 190" style={{ width: "100%", height: tall ? 184 : 216, display: "block" }}>
                <g opacity={nodes}>
                    <rect x="6" y="58" width="190" height="74" rx="10" fill={SURFACE.sheet} stroke={tint(lit, SURFACE.hairlineStrong, CORAL)} strokeWidth="1.8" />
                    <text x="101" y="90" textAnchor="middle" fill={INK.high} fontFamily={FONT.mono} fontSize="24" fontWeight="600">
                        projects
                    </text>
                    <text x="101" y="118" textAnchor="middle" fill={INK.copy} fontFamily={FONT.mono} fontSize={floor.chrome}>
                        reads members
                    </text>

                    <rect x="264" y="58" width="190" height="74" rx="10" fill={SURFACE.sheet} stroke={tint(lit, SURFACE.hairlineStrong, CORAL)} strokeWidth="1.8" />
                    <text x="359" y="90" textAnchor="middle" fill={INK.high} fontFamily={FONT.mono} fontSize="24" fontWeight="600">
                        members
                    </text>
                    <text x="359" y="118" textAnchor="middle" fill={INK.copy} fontFamily={FONT.mono} fontSize={floor.chrome}>
                        reads projects
                    </text>
                </g>

                <path
                    d="M 120 54 C 180 2, 280 2, 336 52"
                    fill="none"
                    stroke={CORAL}
                    strokeWidth="2.8"
                    strokeDasharray={ARC_LENGTH}
                    strokeDashoffset={(1 - top) * ARC_LENGTH}
                />
                <path
                    d="M 340 136 C 280 188, 180 188, 124 138"
                    fill="none"
                    stroke={CORAL}
                    strokeWidth="2.8"
                    strokeDasharray={ARC_LENGTH}
                    strokeDashoffset={(1 - bottom) * ARC_LENGTH}
                />
                {/* Arrowheads drawn inline: the Body renders a hidden sizing copy, so a
                    <marker> id would resolve to the invisible one. */}
                <path d="M -9 -6 L 2 0 L -9 6 z" fill={CORAL} opacity={ramp(top, 0.85, 0.15)} transform="translate(336 52) rotate(41.8)" />
                <path d="M -9 -6 L 2 0 L -9 6 z" fill={CORAL} opacity={ramp(bottom, 0.85, 0.15)} transform="translate(124 138) rotate(221.8)" />
            </svg>

            <div style={{ fontFamily: FONT.body, fontSize: floor.content + 2, color: CORAL, fontWeight: 600, textAlign: "center", marginTop: tall ? 4 : 10, ...arrive(fails, 8) }}>
                Every query on them fails.
            </div>
        </div>
    );

    const logSize = tall ? floor.content : 19;
    const typed = atVerifier + "cora verify".length * 0.5 + 4;

    const terminal = (
        <div style={{ flex: 1, minWidth: 0 }}>
            <Window title="zsh — cora verify" at={-16} pad={tall ? "12px 20px" : "20px 24px"} accent={CORAL}>
                <div style={{ minHeight: logSize * 1.6 * (tall ? 6 : 8) + 4 }}>
                    <Prompt command="cora verify" at={atVerifier} size={tall ? floor.content : 22} rate={0.5} />
                    <Log
                        size={logSize}
                        lines={[
                            ...(tall ? [] : [{ text: "  ✓ Table definitions", at: Math.max(typed, atCatches), color: GREEN }]),
                            { text: "  ✗ RLS coverage", at: Math.max(typed, atCatches) + 4, color: CORAL },
                            { text: "  ✗ projects.rls[0]  reads public.members", at: atLoop, color: CORAL },
                            { text: "    …reads public.projects back,", at: atLoop + 4, color: INK.high },
                            { text: "    so Postgres refuses every read", at: atFails, color: INK.high },
                            { text: "    with 42P17 (infinite recursion …)", at: atFails + 4, color: CORAL },
                            ...(tall ? [] : [{ text: "", at: atRecursion }]),
                            { text: "  ✗ 1 error, 0 warnings", at: atRecursion, color: CORAL },
                        ]}
                    />
                </div>
            </Window>
        </div>
    );

    return (
        <>
            <Headline text={H_LOOP} at={0} accent={ACCENT} mark={["recursion"]} />
            <Body x={x} y={y} w={w}>
                <div style={{ display: "flex", flexDirection: tall ? "column" : "row", gap: tall ? 18 : 24, alignItems: "stretch" }}>
                    {cycleCard}
                    {terminal}
                </div>
            </Body>
        </>
    );
};

const Close: React.FC = () => null;

export const RLS_SIMULATE: FilmSpec = checkFilm({
    id: "rls-simulate",
    number: 6,
    title: "Prove permissions before prod",
    accent: ACCENT,
    backdrop: "neat",
    palette: "tide",
    endCommand: "cora rls simulate",
    script: SCRIPT,
    toCorner: { line: "hook", end: true, plus: 2 },
    close: { line: "close", plus: -2 },
    scenes: [
        { id: "guess", at: { line: "guess", plus: -26 }, render: Guess, roll: 0.34 },
        { id: "sim", at: { line: "sim", plus: 0 }, render: Sim, roll: 0.62 },
        { id: "matrix", at: { line: "matrix", plus: 0 }, render: Matrix, roll: 0.2 },
        { id: "loop", at: { line: "loop", plus: 0 }, render: Loop, roll: 0.78, bright: true },
        { id: "close", at: { line: "close", plus: 24 }, render: Close, roll: 0.48 },
    ],
});
