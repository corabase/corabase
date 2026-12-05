import React from "react";
import { interpolate, useCurrentFrame } from "remotion";
import { ENTER, ramp, SHIFT } from "../../components/motion";
import { Dot } from "../../components/Type";
import { CHROMA, FONT, FRAME, GROUND, INK, RADIUS, SURFACE } from "../../theme";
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
    useSeries,
    useStage,
    Window,
    type FilmSpec,
    type Format,
} from "../kit";

/**
 * 04 — SUB-SECOND DATABASE BRANCHES.
 *
 * Before letting an agent run a risky migration or backfill ten thousand rows,
 * clone Postgres with `cora db branch create`. Under the hood
 * `DatabasePoolManager` closes its idle pools on the source and `BranchService`
 * runs `CREATE DATABASE "rb_<name>" TEMPLATE "<source>"`, a copy on disk.
 * `cora db branch merge` shows the diff, asks, and merges exactly what was
 * shown; a parent that moved since the diff is refused
 * (packages/server-postgres/src/cli.ts, branching/branch-diff.ts).
 *
 * A persistent git-style track (`BranchGraphLayer`) runs under every scene:
 * the main database `shop` stays put while `rb_agent_backfill` forks off,
 * takes the agent's writes, is diffed and merged — and, on "refuses", shows
 * the parent moving and the merge refused. Each change lands on its word.
 */

const EMERALD = "#34D399";
const AMBER = "#F59E0B";
const CYAN = CHROMA.cyan;
/** Coral means "refused" across the series (theme.ts, CHROMA). */
const CORAL = CHROMA.coral;

const SCRIPT = lines([
    ["hook", "Before an agent runs a risky migration or backfills ten thousand rows, clone the database."],
    ["clone", "One CLI command makes a full copy, with every table, index, row, and security policy. On a small database it takes under a second."],
    ["how", "It doesn't copy records one by one. Corabase evicts its idle connections, and Postgres clones the files on disk through native templates."],
    ["wild", "Point your coding agent at that copy and let it work. Production never sees it."],
    ["merge", "Then read the diff in the terminal: every table, and how many rows the branch changed. Merge writes back exactly what you saw, and if production moved in the meantime, it refuses."],
    ["close", "Database branches on the Postgres you already run, with no proprietary vendor in between."],
]);

/** The main database in every terminal: any name but the old product's. */
const MAIN_DB = "shop";
/** `branch-diff-report.ts` prints the diff's sha256 in full. */
const FINGERPRINT = "4a628fc51b4232f6e682636e4a8c24e394d8eccd836481eeb04f1568c9cab3a1";

/* ── layout shared by the layer and the scenes ──────────────────────── */

const BAR_H: Record<Format, number> = { wide: 96, tall: 92 };

/** The top of the branch bar: wide 806 (clear of the rail at 956), tall 912
 *  (clear of the rail at 1102). Scene bodies stop above it. */
function barTop(stage: { y: number; h: number; format: Format }): number {
    return stage.format === "tall" ? stage.y + stage.h - BAR_H.tall - 16 : stage.y + stage.h - BAR_H.wide - 8;
}

/** A scene's body box, held clear of the branch bar in wide (Body would
 *  otherwise centre into the stage's foot, which the bar covers). */
function useBodyBox(headline: string) {
    const b = useBodyFor(headline);
    const stage = useStage();
    const style: React.CSSProperties | undefined = b.format === "wide" ? { height: barTop(stage) - 20 - b.y } : undefined;
    return { ...b, style };
}

/** A colour that moves through `stops` as each one's ramp runs. */
function tintChain(frame: number, first: string, stops: { at: number; color: string }[], duration = 12): string {
    return stops.reduce((c, s) => tint(ramp(frame, s.at, duration, SHIFT), c, s.color), first);
}

/** A label that changes in place at each stop: nested Swaps, each one's old
 *  value the label as it stood. The box holds the widest from the start. */
function swapChain(first: string, stops: { at: number; text: string }[]): React.ReactNode {
    return stops.reduce<React.ReactNode>((node, s) => <Swap at={s.at} from={node} to={s.text} align="center" />, first);
}

/* ── persistent bottom branch graph layer ───────────────────────────── */

const BranchGraphLayer: React.FC = () => {
    const frame = useCurrentFrame();
    const series = useSeries();
    const stage = useStage();
    const { x, w, format } = stage;
    const tall = format === "tall";
    const floor = TYPE_FLOOR[format];

    const cloneStart = series.starts[0];
    if (cloneStart === null) return null;

    const cue = (line: string, word: string) => series.cue({ line, word, plus: -4 }) ?? 99999;
    const forkAt = cue("clone", "copy,");
    const templateAt = cue("how", "clones");
    const wildAt = cue("wild", "agent");
    const writesAt = cue("wild", "let");
    const diffAt = cue("merge", "diff.");
    const mergeAt = cue("merge", "writes");
    const movedAt = cue("merge", "moved");
    const refuseAt = cue("merge", "refuses.");
    const closeAt = series.closeAt ?? 99999;

    const enter = ramp(frame, cloneStart, 14, ENTER);
    const exit = ramp(frame, closeAt, 14, SHIFT);
    const opacity = Math.min(enter, 1 - exit);
    if (opacity <= 0.01) return null;

    const forkP = ramp(frame, forkAt, 18, ENTER);
    const templateP = ramp(frame, templateAt, 16, ENTER);
    const wildP = ramp(frame, wildAt, 30, ENTER);
    const diffP = ramp(frame, diffAt, 16, ENTER);
    const mergeP = ramp(frame, mergeAt, 22, ENTER);
    const movedP = ramp(frame, movedAt, 14, ENTER);
    const refuseP = ramp(frame, refuseAt, 12, SHIFT);

    const barH = BAR_H[format];
    const barY = barTop(stage);

    const phaseColor = tintChain(frame, EMERALD, [
        { at: wildAt, color: AMBER },
        { at: diffAt, color: EMERALD },
        { at: movedAt, color: AMBER },
        { at: refuseAt, color: CORAL },
    ]);
    const phaseLabel = swapChain("BRANCH FORKED", [
        { at: templateAt, text: "TEMPLATE COPY" },
        { at: wildAt, text: "AGENT ISOLATED" },
        { at: diffAt, text: "DIFFING" },
        { at: mergeAt, text: "MERGED ✓" },
        { at: movedAt, text: "PROD MOVED" },
        { at: refuseAt, text: "REFUSED" },
    ]);
    const badgeIn = ramp(frame, forkAt, 14, ENTER);
    /* The merge itself turns coral when it is refused. */
    const mergeColor = tint(refuseP, EMERALD, CORAL);

    // SVG coordinate space: 920 x 72
    const mainY = 50;
    const branchY = 18;
    const forkStartX = 110;
    const forkEndX = 195;
    const mergeStartX = 720;
    const mergeEndX = 815;
    const movedX = 650;

    const branchDashLen = 640;
    const branchDrawn = forkP * 115 + templateP * 145 + wildP * 240 + diffP * 140;
    const branchDashOffset = Math.max(0, branchDashLen - branchDrawn);

    const mergeCurveLen = 130;
    const mergeDashOffset = mergeCurveLen * (1 - mergeP);

    const writeDots = [430, 485, 540, 595];

    return (
        <div
            style={{
                position: "absolute",
                left: x,
                top: barY,
                width: w,
                height: barH,
                borderRadius: FRAME.radius,
                border: `1px solid ${SURFACE.hairlineStrong}`,
                background: SURFACE.sheet,
                padding: tall ? "10px 16px" : "12px 24px",
                display: "flex",
                alignItems: "center",
                gap: tall ? 14 : 22,
                opacity,
            }}
        >
            {/* Left legend: the branch's name arrives with the fork. */}
            <div style={{ display: "flex", flexDirection: "column", gap: 6, width: tall ? 196 : 210, flexShrink: 0 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8, opacity: forkP }}>
                    <Dot color={EMERALD} size={6} />
                    <span style={{ fontFamily: FONT.mono, fontSize: floor.chrome, color: EMERALD, whiteSpace: "nowrap" }}>rb_agent_backfill</span>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <Dot color={CYAN} size={6} />
                    <span style={{ fontFamily: FONT.mono, fontSize: floor.chrome, color: INK.high, whiteSpace: "nowrap" }}>{MAIN_DB} (main)</span>
                </div>
            </div>

            {/* Inline SVG git-style database branch graph */}
            <div style={{ flex: 1, height: 72, minWidth: 0 }}>
                <svg width="100%" height="72" viewBox="0 0 920 72" preserveAspectRatio="none" aria-hidden="true">
                    {/* Main trunk — steady throughout */}
                    <line x1="20" y1={mainY} x2="900" y2={mainY} stroke="rgba(54,204,214,0.38)" strokeWidth="3" strokeLinecap="round" />
                    <circle cx="32" cy={mainY} r="5.5" fill={CYAN} />
                    <circle cx={forkStartX} cy={mainY} r="6" fill={CYAN} />

                    {/* Fork + branch rail in emerald */}
                    <path
                        d={`M ${forkStartX} ${mainY} C ${forkStartX + 42} ${mainY}, ${forkEndX - 42} ${branchY}, ${forkEndX} ${branchY} L ${mergeStartX} ${branchY}`}
                        fill="none"
                        stroke={EMERALD}
                        strokeWidth="3.2"
                        strokeLinecap="round"
                        strokeDasharray={branchDashLen}
                        strokeDashoffset={branchDashOffset}
                    />

                    {/* Fork node */}
                    <circle cx={forkEndX} cy={branchY} r={5.5 * forkP} fill={EMERALD} />
                    {/* Template copy node */}
                    <circle cx="330" cy={branchY} r={5.5 * templateP} fill={EMERALD} />

                    {/* The agent's writes, landing on the branch as it works */}
                    {writeDots.map((cx, i) => (
                        <circle key={cx} cx={cx} cy={branchY} r={5 * ramp(frame, writesAt + i * 6, 12, ENTER)} fill={AMBER} />
                    ))}

                    {/* Diff checkpoint node */}
                    <circle cx={mergeStartX} cy={branchY} r={6 * diffP} fill={EMERALD} />

                    {/* Production moves on while the diff is read */}
                    <circle cx={movedX} cy={mainY} r={6.5 * movedP} fill={AMBER} />

                    {/* Merge curve back to main */}
                    <path
                        d={`M ${mergeStartX} ${branchY} C ${mergeStartX + 48} ${branchY}, ${mergeEndX - 44} ${mainY}, ${mergeEndX} ${mainY}`}
                        fill="none"
                        stroke={mergeColor}
                        strokeWidth="3.4"
                        strokeLinecap="round"
                        strokeDasharray={mergeCurveLen}
                        strokeDashoffset={mergeDashOffset}
                    />

                    {/* The merged commit on main */}
                    <circle cx={mergeEndX} cy={mainY} r={7.5 * mergeP} fill={mergeColor} />
                </svg>
            </div>

            {/* Right phase badge: one label, changing in place on each word. */}
            <div
                style={{
                    flexShrink: 0,
                    fontFamily: FONT.mono,
                    fontSize: floor.chrome,
                    fontWeight: 600,
                    letterSpacing: "0.08em",
                    padding: tall ? "6px 10px" : "7px 14px",
                    borderRadius: RADIUS.md,
                    color: phaseColor,
                    border: `1px solid ${phaseColor}`,
                    whiteSpace: "nowrap",
                    opacity: badgeIn,
                }}
            >
                {phaseLabel}
            </div>
        </div>
    );
};

/* ── scenes ─────────────────────────────────────────────────────────── */

/** One command makes the copy; what it copied lands item by item as it is named. */
const Clone: React.FC = () => {
    const frame = useCurrentFrame();
    const H = "Full database copy in <1s.";
    const { x, y, w, format, style } = useBodyBox(H);
    const tall = format === "tall";
    const floor = TYPE_FLOOR[format];

    const cmdAt = useCue({ line: "clone", word: "One", plus: -2 }) ?? 9999;
    const copyAt = useCue({ line: "clone", word: "copy,", plus: -4 }) ?? 9999;
    const devAt = useCue({ line: "clone", word: "small", plus: -4 }) ?? 9999;
    const underAt = useCue({ line: "clone", word: "under", plus: -4 }) ?? 9999;

    const badges = [
        { label: "TABLES", value: "14", at: useCue({ line: "clone", word: "table,", plus: -4 }) ?? 9999 },
        { label: "INDEXES", value: "38", at: useCue({ line: "clone", word: "index,", plus: -4 }) ?? 9999 },
        { label: "ROWS", value: "420,910", at: useCue({ line: "clone", word: "row,", plus: -4 }) ?? 9999 },
        { label: "RLS POLICIES", value: "29", at: useCue({ line: "clone", word: "security", plus: -4 }) ?? 9999 },
    ];

    /* The stopwatch runs while "on a small database it takes" is said
       and stops at 0.4 s; on "under a second" it turns emerald. */
    const timeIn = ramp(frame, devAt, 16, ENTER);
    const seconds = interpolate(frame, [devAt, devAt + 24], [0, 0.4], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
    const fast = ramp(frame, underAt, 12, SHIFT);

    const cell = (o: number): React.CSSProperties => ({
        borderRadius: RADIUS.xl,
        background: SURFACE.sheet,
        border: `1px solid ${SURFACE.hairlineStrong}`,
        padding: tall ? "14px 18px" : "16px 20px",
        opacity: o,
        transform: o < 1 ? `translateY(${(1 - o) * 12}px)` : undefined,
    });
    const label: React.CSSProperties = { fontFamily: FONT.mono, fontSize: floor.chrome, letterSpacing: "0.12em", color: INK.copy, whiteSpace: "nowrap" };

    return (
        <>
            <Headline text={H} at={0} accent={EMERALD} mark={["<1s."]} />
            <Body x={x} y={y} w={w} style={style}>
                <Window title="zsh" at={0} accent={EMERALD} pad={tall ? "18px 20px" : "22px 28px"}>
                    <Prompt command="cora db branch create agent_backfill" at={cmdAt} size={tall ? 23 : 28} rate={0.42} />
                    <div style={{ height: 10 }} />
                    <Log
                        size={tall ? 22 : 23}
                        lines={[
                            { text: '  ✓ Branch "agent_backfill" created successfully.', at: copyAt, color: EMERALD },
                            { text: "    Database: rb_agent_backfill", at: copyAt + 4, color: INK.copy },
                            { text: `    Parent:   ${MAIN_DB}`, at: copyAt + 8, color: INK.copy },
                        ]}
                    />
                </Window>

                <div
                    style={{
                        display: "grid",
                        gridTemplateColumns: tall ? "1fr 1fr" : "repeat(4, 1fr) 1.45fr",
                        gap: tall ? 14 : 18,
                        marginTop: tall ? 18 : 22,
                    }}
                >
                    {badges.map((b) => (
                        <div key={b.label} style={cell(ramp(frame, b.at, 16, ENTER))}>
                            <div style={label}>{b.label}</div>
                            <div style={{ fontFamily: FONT.mono, fontWeight: 600, fontSize: tall ? 26 : 28, color: INK.high, marginTop: 6 }}>{b.value}</div>
                        </div>
                    ))}
                    <div
                        style={{
                            ...cell(timeIn),
                            border: `1px solid ${tint(fast, SURFACE.hairlineStrong, EMERALD)}`,
                            gridColumn: tall ? "1 / -1" : undefined,
                            display: tall ? "flex" : "block",
                            alignItems: "center",
                            justifyContent: "space-between",
                        }}
                    >
                        <div style={label}>SMALL DATABASE</div>
                        <div
                            style={{
                                fontFamily: FONT.mono,
                                fontWeight: 600,
                                fontSize: tall ? 26 : 28,
                                color: tint(fast, INK.high, EMERALD),
                                marginTop: tall ? 0 : 6,
                                fontVariantNumeric: "tabular-nums",
                            }}
                        >
                            {seconds.toFixed(1)} s
                        </div>
                    </div>
                </div>
            </Body>
        </>
    );
};

/** No row-by-row copy: evict the idle connections, then a template copy on disk. */
const How: React.FC = () => {
    const frame = useCurrentFrame();
    const H = "Native Postgres templates.";
    const { x, y, w, format, style } = useBodyBox(H);
    const tall = format === "tall";
    const floor = TYPE_FLOOR[format];

    const notAt = useCue({ line: "how", word: "doesn't", plus: -4 }) ?? 9999;
    const evictAt = useCue({ line: "how", word: "evicts", plus: -4 }) ?? 9999;
    const cloneAt = useCue({ line: "how", word: "clones", plus: -4 }) ?? 9999;
    const diskAt = useCue({ line: "how", word: "disk", plus: -4 }) ?? 9999;
    const nativeAt = useCue({ line: "how", word: "native", plus: -4 }) ?? 9999;

    const steps = [
        { num: "01", title: "Evict idle connections", detail: "DatabasePoolManager closes its pools", at: evictAt, lit: evictAt },
        { num: "02", title: "Clone the files on disk", detail: "Postgres copies the database's files", at: cloneAt, lit: diskAt },
    ];

    const notIn = ramp(frame, notAt, 16, ENTER);
    const sqlIn = ramp(frame, nativeAt, 16, ENTER);

    return (
        <>
            <Headline text={H} at={0} accent={EMERALD} mark={["templates."]} />
            <Body x={x} y={y} w={w} style={style}>
                {/* What it does not do, said first. */}
                <div
                    style={{
                        fontFamily: FONT.mono,
                        fontSize: tall ? 22 : 22,
                        color: INK.copy,
                        opacity: notIn,
                        transform: notIn < 1 ? `translateY(${(1 - notIn) * 12}px)` : undefined,
                    }}
                >
                    <span style={{ color: INK.muted, marginRight: 14 }}>✗</span>
                    No dump. No row-by-row reload.
                </div>

                {/* Two steps, in the order they are said */}
                <div
                    style={{
                        display: "flex",
                        flexDirection: tall ? "column" : "row",
                        alignItems: "stretch",
                        gap: tall ? 12 : 16,
                        marginTop: tall ? 18 : 22,
                    }}
                >
                    {steps.map((step, i) => {
                        const o = ramp(frame, step.at, 16, ENTER);
                        const lit = ramp(frame, step.lit, 12, SHIFT);
                        return (
                            <React.Fragment key={step.num}>
                                <div
                                    style={{
                                        flex: 1,
                                        borderRadius: RADIUS.xl,
                                        background: SURFACE.sheet,
                                        border: `1px solid ${tint(lit, SURFACE.hairlineStrong, EMERALD)}`,
                                        padding: tall ? "16px 18px" : "20px 22px",
                                        opacity: o,
                                        transform: o < 1 ? `translateY(${(1 - o) * 12}px)` : undefined,
                                        display: "flex",
                                        alignItems: "center",
                                        gap: 16,
                                    }}
                                >
                                    <span
                                        style={{
                                            fontFamily: FONT.mono,
                                            fontSize: tall ? 22 : 20,
                                            fontWeight: 600,
                                            color: tint(lit, EMERALD, GROUND.base),
                                            background: tint(lit, "rgba(52,211,153,0.14)", EMERALD),
                                            padding: "4px 10px",
                                            borderRadius: RADIUS.md,
                                            flexShrink: 0,
                                        }}
                                    >
                                        {step.num}
                                    </span>
                                    <div>
                                        <div style={{ fontFamily: FONT.body, fontWeight: 600, fontSize: tall ? 24 : 24, color: INK.high }}>{step.title}</div>
                                        <div style={{ fontFamily: FONT.body, fontSize: floor.content + (tall ? 0 : 2), color: INK.copy, marginTop: 4 }}>{step.detail}</div>
                                    </div>
                                </div>
                                {!tall && i < steps.length - 1 && (
                                    <div style={{ display: "flex", alignItems: "center", fontFamily: FONT.mono, fontSize: 28, color: INK.muted, opacity: ramp(frame, steps[i + 1].at, 16, ENTER) }}>
                                        →
                                    </div>
                                )}
                            </React.Fragment>
                        );
                    })}
                </div>

                {/* The statement BranchService runs, on "native templates" */}
                <div
                    style={{
                        marginTop: tall ? 18 : 22,
                        borderRadius: FRAME.radius,
                        border: `1px solid ${SURFACE.hairlineStrong}`,
                        background: SURFACE.well,
                        overflow: "hidden",
                        opacity: sqlIn,
                        transform: sqlIn < 1 ? `translateY(${(1 - sqlIn) * 12}px)` : undefined,
                    }}
                >
                    <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "11px 18px", background: SURFACE.sheet, borderBottom: `1px solid ${SURFACE.hairline}` }}>
                        <Dot color={EMERALD} size={6} />
                        <span style={{ fontFamily: FONT.mono, fontSize: floor.chrome, letterSpacing: "0.08em", color: INK.copy }}>BranchService · PostgreSQL</span>
                    </div>
                    <div style={{ padding: tall ? "16px 20px" : "20px 28px", fontFamily: FONT.mono, fontSize: tall ? 24 : 30, lineHeight: 1.45, color: INK.high, wordBreak: "break-word" }}>
                        <span style={{ color: CYAN }}>CREATE DATABASE</span> <span style={{ color: EMERALD, fontWeight: 600 }}>&quot;rb_agent_backfill&quot;</span>{" "}
                        <span style={{ color: CYAN }}>TEMPLATE</span> <span style={{ color: INK.high }}>&quot;{MAIN_DB}&quot;</span>
                    </div>
                </div>
            </Body>
        </>
    );
};

/** The agent works on the copy; production, beside it, takes nothing. */
const Wild: React.FC = () => {
    const frame = useCurrentFrame();
    const H = "Agents go wild. Prod safe.";
    const { x, y, w, format, style } = useBodyBox(H);
    const tall = format === "tall";
    const floor = TYPE_FLOOR[format];

    const agentAt = useCue({ line: "wild", word: "agent", plus: -4 }) ?? 9999;
    const letAt = useCue({ line: "wild", word: "let", plus: -4 }) ?? 9999;
    const workAt = useCue({ line: "wild", word: "work.", plus: -4 }) ?? 9999;
    const prodAt = useCue({ line: "wild", word: "Production", plus: -4 }) ?? 9999;
    const neverAt = useCue({ line: "wild", word: "never", plus: -4 }) ?? 9999;

    const leftIn = ramp(frame, agentAt, 16, ENTER);
    const rightIn = ramp(frame, prodAt, 16, ENTER);
    const never = ramp(frame, neverAt, 12, SHIFT);
    /* The two UPDATEs below: 4,218 + 5,824 rows. */
    const writes = Math.round(
        interpolate(frame, [letAt, letAt + 14, workAt, workAt + 14], [0, 4218, 4218, 10042], { extrapolateLeft: "clamp", extrapolateRight: "clamp" }),
    );

    const name: React.CSSProperties = { fontFamily: FONT.mono, fontWeight: 600, fontSize: tall ? 22 : 20, color: INK.high };
    const panel = (o: number, border: string): React.CSSProperties => ({
        borderRadius: FRAME.radius,
        border: `1px solid ${border}`,
        background: SURFACE.sheet,
        padding: tall ? "16px 18px" : "22px 24px",
        opacity: o,
        transform: o < 1 ? `translateY(${(1 - o) * 12}px)` : undefined,
    });
    const stat = (title: string, value: React.ReactNode, color: string) => (
        <div style={{ padding: tall ? "12px 14px" : "14px 16px", borderRadius: RADIUS.lg, background: SURFACE.well, border: `1px solid ${SURFACE.hairline}` }}>
            <div style={{ fontFamily: FONT.mono, fontSize: floor.chrome, letterSpacing: "0.12em", color: INK.copy }}>{title}</div>
            <div style={{ fontFamily: FONT.mono, fontWeight: 600, fontSize: tall ? 30 : 32, color, marginTop: 4 }}>{value}</div>
        </div>
    );

    return (
        <>
            <Headline text={H} at={0} accent={EMERALD} mark={["Prod", "safe."]} />
            <Body x={x} y={y} w={w} style={style}>
                <div style={{ display: "flex", flexDirection: tall ? "column" : "row", gap: tall ? 16 : 24, alignItems: "stretch" }}>
                    {/* Left: the agent on the branch */}
                    <div style={{ ...panel(leftIn, "rgba(245,158,11,0.5)"), flex: 1.3 }}>
                        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 14, gap: 12 }}>
                            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                                <Dot color={AMBER} size={7} />
                                <span style={name}>rb_agent_backfill</span>
                            </div>
                            <span
                                style={{
                                    fontFamily: FONT.mono,
                                    fontWeight: 600,
                                    fontSize: tall ? 22 : 20,
                                    color: AMBER,
                                    padding: "4px 10px",
                                    borderRadius: RADIUS.md,
                                    background: "rgba(245,158,11,0.14)",
                                    fontVariantNumeric: "tabular-nums",
                                }}
                            >
                                {writes.toLocaleString("en-US")} rows
                            </span>
                        </div>
                        <div style={{ borderRadius: RADIUS.lg, background: SURFACE.well, border: `1px solid ${SURFACE.hairline}`, padding: tall ? "12px 14px" : "14px 18px" }}>
                            <Log
                                size={tall ? 22 : 18}
                                lines={[
                                    { text: "UPDATE orders SET tier = 'std' WHERE tier IS NULL;", at: letAt, color: AMBER },
                                    { text: "UPDATE 4218", at: letAt + 12, color: INK.copy },
                                    { text: "UPDATE orders SET region = 'eu' WHERE region IS NULL;", at: workAt, color: AMBER },
                                    { text: "UPDATE 5824", at: workAt + 12, color: INK.copy },
                                ]}
                            />
                        </div>
                    </div>

                    {/* Right: production, untouched */}
                    <div style={{ ...panel(rightIn, tint(never, "rgba(52,211,153,0.4)", EMERALD)), flex: 0.7, display: "flex", flexDirection: "column", gap: 14 }}>
                        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
                            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                                <Dot color={EMERALD} size={7} />
                                <span style={name}>{MAIN_DB}</span>
                            </div>
                            <span
                                style={{
                                    fontFamily: FONT.mono,
                                    fontSize: floor.chrome,
                                    fontWeight: 600,
                                    letterSpacing: "0.1em",
                                    color: EMERALD,
                                    padding: "4px 10px",
                                    borderRadius: RADIUS.md,
                                    background: "rgba(52,211,153,0.14)",
                                }}
                            >
                                PRODUCTION
                            </span>
                        </div>
                        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
                            {stat("AGENT ROWS", "0", tint(never, INK.high, EMERALD))}
                            {stat("STATUS", "untouched", INK.high)}
                        </div>
                    </div>
                </div>
            </Body>
        </>
    );
};

/** `cora db branch merge`: the diff, the question, then what is written — or
 *  the refusal, when the parent moved since the diff was read. */
const Merge: React.FC = () => {
    const frame = useCurrentFrame();
    const H = "Diff first. Merge clean.";
    const { x, y, w, format, style } = useBodyBox(H);
    const tall = format === "tall";
    const floor = TYPE_FLOOR[format];

    const cmdAt = useCue({ line: "merge", word: "Then", plus: 0 }) ?? 9999;
    const dataAt = useCue({ line: "merge", word: "diff", plus: -4 }) ?? 9999;
    const tableAt = useCue({ line: "merge", word: "table,", plus: -4 }) ?? 9999;
    const printAt = useCue({ line: "merge", word: "changed.", plus: -4 }) ?? 9999;
    const askAt = useCue({ line: "merge", word: "Merge", plus: -4 }) ?? 9999;
    const writesAt = useCue({ line: "merge", word: "writes", plus: -4 }) ?? 9999;
    const sawAt = useCue({ line: "merge", word: "saw,", plus: -4 }) ?? 9999;
    const movedAt = useCue({ line: "merge", word: "moved", plus: -4 }) ?? 9999;
    const refuseAt = useCue({ line: "merge", word: "refuses.", plus: -4 }) ?? 9999;

    const cmdSize = tall ? 22 : 26;
    const logSize = 22;

    const cardIn = ramp(frame, writesAt, 16, ENTER);
    const refused = ramp(frame, refuseAt, 12, SHIFT);
    const accent = tintChain(frame, EMERALD, [
        { at: movedAt, color: AMBER },
        { at: refuseAt, color: CORAL },
    ]);
    const line = (text: string, at: number, color: string) =>
        frame < at ? null : (
            <div style={{ color, opacity: ramp(frame, at, 6), whiteSpace: "pre-wrap" }}>{text}</div>
        );

    return (
        <>
            <Headline text={H} at={0} accent={EMERALD} mark={["Merge", "clean."]} />
            <Body x={x} y={y} w={w} style={style}>
                <Window title="zsh" at={0} accent={EMERALD} pad={tall ? "16px 18px" : "20px 28px"}>
                    <Prompt command="cora db branch merge agent_backfill" at={cmdAt + 2} size={cmdSize} rate={0.38} />
                    <div style={{ height: 6 }} />
                    <Log
                        size={logSize}
                        lines={[
                            { text: "Data: 1 table(s) with changed rows", at: dataAt, color: INK.copy },
                            { text: "  public.orders: +0  ~10042  -0", at: tableAt, color: INK.high },
                            { text: `Fingerprint: ${FINGERPRINT}`, at: printAt, color: INK.muted },
                            { text: `  Merge these rows from "agent_backfill" into ${MAIN_DB}? (y/N) y`, at: askAt, color: INK.high },
                        ]}
                    />
                </Window>

                {/* What came after the "y": written, or — the parent having moved — refused. */}
                <div
                    style={{
                        marginTop: tall ? 16 : 18,
                        borderRadius: FRAME.radius,
                        border: `1px solid ${accent}`,
                        background: SURFACE.well,
                        padding: tall ? "14px 18px" : "16px 28px",
                        opacity: cardIn,
                        transform: cardIn < 1 ? `translateY(${(1 - cardIn) * 12}px)` : undefined,
                    }}
                >
                    <div style={{ display: "flex", alignItems: "center", gap: 10, fontFamily: FONT.mono, fontSize: floor.chrome, letterSpacing: "0.12em", color: INK.copy, marginBottom: 8 }}>
                        <Dot color={accent} size={7} />
                        <Swap at={movedAt} from={`${MAIN_DB.toUpperCase()} UNCHANGED SINCE THE DIFF`} to={`${MAIN_DB.toUpperCase()} MOVED SINCE THE DIFF`} />
                    </div>
                    <div style={{ display: "grid", fontFamily: FONT.mono, fontSize: logSize, lineHeight: 1.6 }}>
                        <div style={{ gridArea: "1 / 1", opacity: 1 - refused, transform: refused > 0 ? `translateY(${-refused * 10}px)` : undefined }}>
                            {line("  ✓ public.orders  +0 ~10042 -0", writesAt, INK.high)}
                            {line(`  ✓ Merged "agent_backfill" into ${MAIN_DB}.`, sawAt, EMERALD)}
                        </div>
                        <div style={{ gridArea: "1 / 1", opacity: refused, transform: refused < 1 ? `translateY(${(1 - refused) * 10}px)` : undefined }}>
                            {refused > 0 && (
                                <div style={{ color: CORAL, whiteSpace: "pre-wrap" }}>
                                    {`  ✗ The branch or ${MAIN_DB} changed since the diff was read. Nothing was merged; review the diff again.`}
                                </div>
                            )}
                        </div>
                    </div>
                </div>
            </Body>
        </>
    );
};

const Close: React.FC = () => null;

export const DB_BRANCH: FilmSpec = checkFilm({
    id: "db-branch",
    number: 4,
    title: "Sub-second database branches",
    accent: EMERALD,
    script: SCRIPT,
    toCorner: { line: "hook", end: true, plus: 2 },
    close: { line: "close", plus: -2 },
    backdrop: "neat",
    palette: "dawn",
    endCommand: "cora db branch create experiment",
    layer: BranchGraphLayer,
    scenes: [
        { id: "clone", at: { line: "clone", plus: -26 }, render: Clone, roll: 0.28 },
        { id: "how", at: { line: "how", plus: 0 }, render: How, roll: 0.54 },
        { id: "wild", at: { line: "wild", plus: 0 }, render: Wild, roll: 0.72 },
        { id: "merge", at: { line: "merge", plus: 0 }, render: Merge, roll: 0.36, bright: true },
        { id: "close", at: { line: "close", plus: 24 }, render: Close, roll: 0.5 },
    ],
});
