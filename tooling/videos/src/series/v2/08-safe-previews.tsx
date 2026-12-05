import React from "react";
import { useCurrentFrame } from "remotion";
import { ENTER, ramp, SHIFT } from "../../components/motion";
import { CHROMA, FONT, GROUND, INK, RADIUS, SURFACE } from "../../theme";
import { Body, checkFilm, Headline, lines, Prompt, Swap, tint, TYPE_FLOOR, useBodyFor, useCue, type FilmSpec } from "../kit";

/**
 * 08 — AGENT PREVIEWS THAT CANNOT TOUCH PROD.
 *
 * Three coding agents opening pull requests against one shared staging server
 * overwrite each other's tables, policies and crons. On Corabase Cloud a
 * `--preview-name` deploy gets its own address (`<slug>--<name>.corabase.net`),
 * an isolated pod, an empty database of its own on the project's Postgres
 * server, and a separate service key; at most 3 run per project, each expiring
 * 7 days after its last deploy. The trigger is its own route,
 * `POST /api/functions/previews/<projectId>`: a control plane without it
 * answers 404, which the CLI reports as `previews_unavailable`, deploying
 * nothing.
 *
 * Real: docs/preview-deployments.md; the CLI's lines are
 * packages/cli/src/commands/cloud/{deploy.ts,previews.ts}; the policy pass is
 * `ensureTablePolicies` (packages/server-postgres/src/schema/ensure-policies.ts).
 */

const ACCENT = CHROMA.cyan;
const GREEN = "#34D399";
const CORAL = CHROMA.coral;
const AMBER = "#F59E0B";
const GREEN_LINE = "rgba(52,211,153,0.5)";
const CORAL_LINE = "rgba(251,80,102,0.5)";

const SCRIPT = lines([
    ["hook", "When three coding agents open backend pull requests before lunch, one shared staging server stops being safe."],
    ["deploy", "On Corabase Cloud, pass a preview name when you deploy, and that build gets its own live address."],
    ["isolated", "Each preview boots in an isolated pod, on an empty database, with a separate service key. Three run per project, and each expires a week after its last deploy."],
    ["why", "Production tables stay untouched, live security policies never get overwritten, and scheduled jobs can't fire against real users."],
    ["guard", "The preview call is its own route on purpose: an older control plane answers four-oh-four, instead of quietly deploying your build for real."],
    ["close", "Every agent branch gets a backend of its own, and production stays out of it. Corabase Cloud."],
]);

/* ── shared pieces ──────────────────────────────────────────────────── */

/** Absent before `at`, then arrives: the house entrance. */
function arrive(frame: number, at: number, axis: "x" | "y" = "y", distance = 14): React.CSSProperties {
    const t = ramp(frame, at, 16, ENTER);
    return {
        opacity: t,
        transform: t < 1 ? `translate${axis.toUpperCase()}(${(1 - t) * distance}px)` : undefined,
    };
}

const GlobeGlyph: React.FC<{ color: string; size?: number }> = ({ color, size = 20 }) => (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" style={{ flexShrink: 0 }}>
        <circle cx="10" cy="10" r="7.5" stroke={color} strokeWidth="1.6" />
        <ellipse cx="10" cy="10" rx="3.4" ry="7.5" stroke={color} strokeWidth="1.4" />
        <path d="M2.8 10 H17.2" stroke={color} strokeWidth="1.4" />
    </svg>
);

/** A drafted panel's head: one status dot and a tracked mono title, at chrome size. */
const PanelBar: React.FC<{ title: string; dot?: string; size: number }> = ({ title, dot = ACCENT, size }) => (
    <div
        style={{
            display: "flex",
            alignItems: "center",
            gap: 10,
            padding: "11px 18px",
            borderBottom: `1px solid ${SURFACE.hairline}`,
            background: SURFACE.sheet,
        }}
    >
        <span style={{ width: 6, height: 6, borderRadius: 99, background: dot, flexShrink: 0 }} />
        <span style={{ fontFamily: FONT.mono, fontSize: size, letterSpacing: "0.08em", color: INK.copy }}>{title}</span>
    </div>
);

/** A preview's host, its name picked out. */
const Host: React.FC<{ name: string; nameColor: string }> = ({ name, nameColor }) => (
    <span style={{ whiteSpace: "nowrap" }}>
        <span>shop--</span>
        <span style={{ color: nameColor }}>{name}</span>
        <span>.corabase.net</span>
    </span>
);

/* ── scene 1: deploy --preview-name ─────────────────────────────────── */

const H_DEPLOY = "One flag. Its own live address.";

const Deploy: React.FC = () => {
    const frame = useCurrentFrame();
    const { x, y, w, format } = useBodyFor(H_DEPLOY);
    const tall = format === "tall";
    const floor = TYPE_FLOOR[format];

    const cPass = useCue({ line: "deploy", word: "pass", plus: -4 }) ?? 9999;
    const cDeploy = useCue({ line: "deploy", word: "deploy", plus: -4 }) ?? 9999;
    const cBuild = useCue({ line: "deploy", word: "build", plus: -4 }) ?? 9999;
    const cGets = useCue({ line: "deploy", word: "gets", plus: -4 }) ?? 9999;
    const cLive = useCue({ line: "deploy", word: "live", plus: -4 }) ?? 9999;
    const cAddr = useCue({ line: "deploy", word: "address", plus: -4 }) ?? 9999;

    const shellO = ramp(frame, 0, 16, ENTER);
    const live = ramp(frame, cLive, 12, SHIFT);
    const named = ramp(frame, cAddr, 12, SHIFT);
    const statusColor = tint(live, ACCENT, GREEN);
    const out = tall ? floor.content : 21;

    return (
        <>
            <Headline text={H_DEPLOY} at={0} accent={ACCENT} mark={["own", "address."]} />
            <Body x={x} y={y} w={w}>
                <div
                    style={{
                        borderRadius: RADIUS.xl,
                        border: `1px solid ${SURFACE.hairlineStrong}`,
                        background: SURFACE.well,
                        overflow: "hidden",
                        opacity: shellO,
                        transform: shellO < 1 ? `translateY(${(1 - shellO) * 14}px)` : undefined,
                    }}
                >
                    <PanelBar title="zsh · ~/shop" size={floor.chrome} />
                    <div style={{ padding: tall ? "20px 22px" : "24px 28px", minHeight: tall ? 250 : 210 }}>
                        <Prompt
                            command={tall ? "cora cloud deploy \\\n  --preview-name new-quiz" : "cora cloud deploy --preview-name new-quiz"}
                            at={cPass}
                            size={tall ? 24 : 28}
                            rate={0.5}
                        />
                        {/* The CLI's own lines, in its order (deploy.ts, previews.ts previewLines). */}
                        <div style={{ marginTop: 16, display: "flex", flexDirection: "column", gap: 8, fontFamily: FONT.mono, fontSize: out }}>
                            <div style={{ color: GREEN, ...arrive(frame, cDeploy, "y", 8) }}>✓ Preview deploy started (deployment 7c41e0b2).</div>
                            <div style={{ color: GREEN, fontWeight: 600, ...arrive(frame, cBuild, "y", 8) }}>✓ Preview deployed</div>
                            <div style={{ color: INK.copy, ...arrive(frame, cBuild + 8, "y", 8) }}>Production is unchanged.</div>
                        </div>
                    </div>
                </div>

                {/* The address: the live check, then the name in the host. */}
                <div
                    style={{
                        marginTop: tall ? 18 : 22,
                        padding: tall ? "18px 20px" : "22px 28px",
                        borderRadius: RADIUS.xl,
                        background: tint(live, SURFACE.sheet, "rgba(18,40,34,1)"),
                        border: `1.5px solid ${tint(live, SURFACE.hairlineStrong, "rgba(52,211,153,0.55)")}`,
                        display: "flex",
                        alignItems: "center",
                        gap: tall ? 16 : 20,
                        ...arrive(frame, cGets),
                    }}
                >
                    <div
                        style={{
                            width: 44,
                            height: 44,
                            borderRadius: 99,
                            border: `1.5px solid ${statusColor}`,
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "center",
                            flexShrink: 0,
                        }}
                    >
                        <GlobeGlyph color={statusColor} size={22} />
                    </div>
                    <div style={{ minWidth: 0 }}>
                        <div style={{ fontFamily: FONT.mono, fontSize: floor.content, color: statusColor }}>
                            <Swap at={cLive} from="Checking that the preview answers..." to="Live: the preview answers at" />
                        </div>
                        <div style={{ fontFamily: FONT.mono, fontSize: tall ? 26 : 32, fontWeight: 600, color: INK.high, marginTop: 4 }}>
                            https://<Host name="new-quiz" nameColor={tint(named, INK.high, ACCENT)} />
                        </div>
                    </div>
                </div>
            </Body>
        </>
    );
};

/* ── scene 2: what each preview gets, how many, how long ─────────────── */

const H_ISOLATED = "Isolated pod. Empty database.";

const LANES = ["new-quiz", "billing-v2", "rls-fix"] as const;
const PARTS = ["isolated pod", "empty database", "separate service key"] as const;

const Isolated: React.FC = () => {
    const frame = useCurrentFrame();
    const { x, y, w, format } = useBodyFor(H_ISOLATED);
    const tall = format === "tall";
    const floor = TYPE_FLOOR[format];

    const cEach = useCue({ line: "isolated", word: "each", plus: -4 }) ?? 9999;
    const cPod = useCue({ line: "isolated", word: "isolated", plus: -4 }) ?? 9999;
    const cEmpty = useCue({ line: "isolated", word: "empty", plus: -4 }) ?? 9999;
    const cSep = useCue({ line: "isolated", word: "separate", plus: -4 }) ?? 9999;
    const cThree = useCue({ line: "isolated", word: "three", plus: -4 }) ?? 9999;
    const cRun = useCue({ line: "isolated", word: "run", plus: -4 }) ?? 9999;
    const cPer = useCue({ line: "isolated", word: "per", plus: -4 }) ?? 9999;
    const cExpires = useCue({ line: "isolated", word: "expires", plus: -4 }) ?? 9999;
    const cWeek = useCue({ line: "isolated", word: "week", plus: -4 }) ?? 9999;

    const laneAts = [cEach, cThree, cRun];
    const partAts = [cPod, cEmpty, cSep];
    const week = ramp(frame, cWeek, 14, SHIFT);
    const text = tall ? floor.content : 20;

    return (
        <>
            <Headline text={H_ISOLATED} at={0} accent={ACCENT} mark={["Isolated", "Empty"]} />
            <Body x={x} y={y} w={w}>
                <div style={{ display: "flex", flexDirection: "column", gap: tall ? 12 : 14 }}>
                    {LANES.map((name, i) => (
                        <div
                            key={name}
                            style={{
                                borderRadius: RADIUS.xl,
                                background: SURFACE.sheet,
                                border: `1px solid ${GREEN_LINE}`,
                                padding: tall ? "14px 18px" : "16px 22px",
                                display: "flex",
                                flexDirection: tall ? "column" : "row",
                                alignItems: tall ? "flex-start" : "center",
                                justifyContent: "space-between",
                                gap: tall ? 10 : 16,
                                ...arrive(frame, laneAts[i], "x", 18),
                            }}
                        >
                            <div style={{ display: "flex", alignItems: "center", gap: 10, fontFamily: FONT.mono, fontSize: tall ? floor.content : 22, fontWeight: 600, color: INK.high }}>
                                <span style={{ width: 7, height: 7, borderRadius: 99, background: GREEN, flexShrink: 0 }} />
                                <Host name={name} nameColor={GREEN} />
                            </div>
                            <div style={{ display: "flex", flexWrap: "wrap", gap: tall ? 8 : 10 }}>
                                {PARTS.map((part, k) => (
                                    <span
                                        key={part}
                                        style={{
                                            fontFamily: FONT.mono,
                                            fontSize: text,
                                            color: INK.high,
                                            background: SURFACE.well,
                                            border: `1px solid ${SURFACE.hairlineStrong}`,
                                            padding: tall ? "4px 10px" : "5px 12px",
                                            borderRadius: RADIUS.md,
                                            whiteSpace: "nowrap",
                                            /* The first preview's parts land on their words; the other two arrive whole. */
                                            ...arrive(frame, i === 0 ? partAts[k] : laneAts[i] + 3 + k * 3, "y", 8),
                                        }}
                                    >
                                        <span style={{ color: ACCENT }}>✓</span> {part}
                                    </span>
                                ))}
                            </div>
                        </div>
                    ))}

                    {/* How many, and for how long. */}
                    <div style={{ display: "flex", flexDirection: tall ? "column" : "row", gap: tall ? 12 : 14, marginTop: 4 }}>
                        <div
                            style={{
                                flex: tall ? undefined : "0 0 auto",
                                padding: tall ? "14px 18px" : "16px 22px",
                                borderRadius: RADIUS.xl,
                                background: SURFACE.well,
                                border: `1px solid ${SURFACE.hairlineStrong}`,
                                display: "flex",
                                alignItems: "center",
                                gap: 14,
                                ...arrive(frame, cPer),
                            }}
                        >
                            <div style={{ display: "flex", gap: 6 }}>
                                {LANES.map((name) => (
                                    <span key={name} style={{ width: 12, height: 12, borderRadius: 99, background: GREEN }} />
                                ))}
                            </div>
                            <span style={{ fontFamily: FONT.mono, fontSize: text, color: INK.high }}>at most 3 per project</span>
                        </div>
                        <div
                            style={{
                                flex: 1,
                                padding: tall ? "14px 18px" : "14px 22px",
                                borderRadius: RADIUS.xl,
                                background: SURFACE.well,
                                border: `1px solid ${SURFACE.hairlineStrong}`,
                                display: "flex",
                                flexDirection: "column",
                                gap: 10,
                                ...arrive(frame, cExpires),
                            }}
                        >
                            <div style={{ display: "flex", justifyContent: "space-between", fontFamily: FONT.mono, fontSize: text }}>
                                <span style={{ color: INK.copy }}>last deploy</span>
                                <span style={{ color: tint(week, INK.copy, AMBER) }}>+7 days: expires</span>
                            </div>
                            <div style={{ position: "relative", height: 6, borderRadius: 99, background: SURFACE.hairlineStrong }}>
                                <div style={{ position: "absolute", left: 0, top: 0, bottom: 0, width: `${week * 100}%`, borderRadius: 99, background: tint(week, GREEN, AMBER) }} />
                            </div>
                        </div>
                    </div>
                </div>
            </Body>
        </>
    );
};

/* ── scene 3: what a preview boot would do, and where it lands ───────── */

const H_WHY = "Three hazards, blocked cold.";

const HAZARDS = [
    { name: "CORABASE_MIGRATE_ON_BOOT=ensure", does: "builds the preview's tables", verdict: "Production tables untouched" },
    { name: "ensureTablePolicies", does: "rewrites RLS policies", verdict: "Live policies intact" },
    { name: "crons · job workers", does: "run on a schedule", verdict: "Pinned off in a preview" },
] as const;

const Why: React.FC = () => {
    const frame = useCurrentFrame();
    const { x, y, w, format } = useBodyFor(H_WHY);
    const tall = format === "tall";
    const floor = TYPE_FLOOR[format];

    /* Each hazard on the word that names it; its verdict on the word that settles it. */
    const hitAts = [
        useCue({ line: "why", word: "production", plus: -4 }) ?? 9999,
        useCue({ line: "why", word: "policies", plus: -4 }) ?? 9999,
        useCue({ line: "why", word: "scheduled", plus: -4 }) ?? 9999,
    ];
    const safeAts = [
        useCue({ line: "why", word: "untouched", plus: -4 }) ?? 9999,
        useCue({ line: "why", word: "overwritten", plus: -4 }) ?? 9999,
        useCue({ line: "why", word: "fire", plus: -4 }) ?? 9999,
    ];
    const text = tall ? floor.content : 20;

    return (
        <>
            <Headline text={H_WHY} at={0} accent={GREEN} mark={["blocked", "cold."]} />
            <Body x={x} y={y} w={w}>
                {!tall && (
                    <div style={{ display: "flex", gap: 24, padding: "0 25.5px", marginBottom: 12, fontFamily: FONT.mono, fontSize: floor.chrome, letterSpacing: "0.12em", color: INK.muted, opacity: ramp(frame, 0, 12) }}>
                        <span style={{ flex: 1 }}>WHAT A PREVIEW BOOT DOES</span>
                        <span style={{ width: 470 }}>PRODUCTION</span>
                    </div>
                )}
                <div style={{ display: "flex", flexDirection: "column", gap: tall ? 14 : 16 }}>
                    {HAZARDS.map((h, i) => {
                        const safe = ramp(frame, safeAts[i], 12, SHIFT);
                        return (
                            <div
                                key={h.name}
                                style={{
                                    display: "flex",
                                    flexDirection: tall ? "column" : "row",
                                    alignItems: tall ? "stretch" : "center",
                                    gap: tall ? 12 : 24,
                                    padding: tall ? "16px 18px" : "18px 24px",
                                    borderRadius: RADIUS.xl,
                                    background: SURFACE.sheet,
                                    border: `1.5px solid ${tint(safe, CORAL_LINE, GREEN_LINE)}`,
                                    ...arrive(frame, hitAts[i], "x", 18),
                                }}
                            >
                                <div style={{ flex: 1, minWidth: 0 }}>
                                    <div style={{ fontFamily: FONT.mono, fontSize: tall ? floor.content : 23, fontWeight: 600, color: INK.high }}>{h.name}</div>
                                    <div style={{ fontFamily: FONT.mono, fontSize: text, color: INK.copy, marginTop: 4 }}>{h.does}</div>
                                </div>
                                <div style={{ width: tall ? undefined : 470, flexShrink: 0 }}>
                                    <span
                                        style={{
                                            display: "inline-flex",
                                            alignItems: "center",
                                            gap: 8,
                                            fontFamily: FONT.mono,
                                            fontSize: text,
                                            fontWeight: 600,
                                            color: GREEN,
                                            padding: "6px 14px",
                                            borderRadius: RADIUS.md,
                                            background: "rgba(52,211,153,0.12)",
                                            border: `1px solid rgba(52,211,153,0.42)`,
                                            ...arrive(frame, safeAts[i], "x", 12),
                                        }}
                                    >
                                        ✓ {h.verdict}
                                    </span>
                                </div>
                            </div>
                        );
                    })}
                </div>
            </Body>
        </>
    );
};

/* ── scene 4: the preview call is its own route ─────────────────────── */

const H_GUARD = "Its own route, on purpose.";

const Guard: React.FC = () => {
    const frame = useCurrentFrame();
    const { x, y, w, format } = useBodyFor(H_GUARD);
    const tall = format === "tall";
    const floor = TYPE_FLOOR[format];

    /* "The preview call": the card is that call, so it is there as the line opens. */
    const cRoute = useCue({ line: "guard", word: "the", plus: -4 }) ?? 9999;
    const cOwn = useCue({ line: "guard", word: "route", plus: -4 }) ?? 9999;
    const cOlder = useCue({ line: "guard", word: "older", plus: -4 }) ?? 9999;
    const c404 = useCue({ line: "guard", word: "four-oh-four", plus: -4 }) ?? 9999;
    const cInstead = useCue({ line: "guard", word: "instead", plus: -4 }) ?? 9999;
    const cQuietly = useCue({ line: "guard", word: "quietly", plus: -4 }) ?? 9999;
    const cReal = useCue({ line: "guard", word: "real", plus: -4 }) ?? 9999;

    const own = ramp(frame, cOwn, 12, SHIFT);
    const strike = ramp(frame, cReal, 12, SHIFT);
    const text = tall ? floor.content : 20;
    const eyebrow: React.CSSProperties = { fontFamily: FONT.mono, fontSize: floor.chrome, letterSpacing: "0.12em", color: INK.muted };
    const card: React.CSSProperties = {
        borderRadius: RADIUS.xl,
        padding: tall ? "16px 18px" : "18px 24px",
    };

    return (
        <>
            <Headline text={H_GUARD} at={0} accent={ACCENT} mark={["route,"]} />
            <Body x={x} y={y} w={w}>
                <div style={{ display: "flex", flexDirection: "column", gap: tall ? 14 : 16 }}>
                    {/* The trigger: a route of its own, never deploy with a flag. */}
                    <div style={{ ...card, background: SURFACE.well, border: `1.5px solid ${tint(own, SURFACE.hairlineStrong, "rgba(54,204,214,0.6)")}`, ...arrive(frame, cRoute) }}>
                        <div style={{ ...eyebrow, color: tint(own, INK.muted, ACCENT) }}>
                            <Swap at={cOwn} from="THE PREVIEW CALL" to="ITS OWN ROUTE" />
                        </div>
                        <div style={{ marginTop: 10, display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
                            <span style={{ fontFamily: FONT.mono, fontSize: text, fontWeight: 600, color: GROUND.base, background: ACCENT, padding: "3px 10px", borderRadius: RADIUS.md }}>POST</span>
                            <span style={{ fontFamily: FONT.mono, fontSize: tall ? floor.content : 28, fontWeight: 600, color: INK.high, whiteSpace: "nowrap" }}>
                                /api/functions/previews/&lt;projectId&gt;
                            </span>
                        </div>
                    </div>

                    {/* A control plane without that route. */}
                    <div style={{ ...card, background: SURFACE.sheet, border: `1px solid ${SURFACE.hairlineStrong}`, display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap", ...arrive(frame, cOlder) }}>
                        <span style={{ fontFamily: FONT.mono, fontSize: text, color: INK.copy }}>older control plane →</span>
                        <span style={{ display: "inline-flex", alignItems: "center", gap: 12, ...arrive(frame, c404, "x", 12) }}>
                            <span style={{ fontFamily: FONT.mono, fontSize: tall ? floor.content : 22, fontWeight: 600, color: GROUND.base, background: AMBER, padding: "3px 11px", borderRadius: RADIUS.md }}>404</span>
                            <span style={{ fontFamily: FONT.mono, fontSize: tall ? floor.content : 22, fontWeight: 600, color: INK.high }}>FUNCTION_NOT_FOUND</span>
                        </span>
                    </div>

                    {/* What the CLI makes of it (previews.ts previewsUnavailable). */}
                    <div style={{ ...card, background: SURFACE.well, border: `1px solid ${GREEN_LINE}`, ...arrive(frame, cInstead) }}>
                        <div style={{ fontFamily: FONT.mono, fontSize: text, color: INK.high, lineHeight: 1.45 }}>
                            <span style={{ color: CORAL }}>✗</span> This control plane does not serve preview deployments yet. Nothing was deployed.
                        </div>
                        <div style={{ marginTop: 10, display: "flex", alignItems: "center", gap: 12 }}>
                            <span style={eyebrow}>CODE</span>
                            <span style={{ fontFamily: FONT.mono, fontSize: text, fontWeight: 600, color: GREEN }}>previews_unavailable</span>
                        </div>
                    </div>

                    {/* What a flag on deploy would have done: the outcome the route exists to rule out. */}
                    <div style={{ ...card, background: SURFACE.sheet, border: `1px solid ${CORAL_LINE}`, ...arrive(frame, cQuietly) }}>
                        <div style={{ ...eyebrow, color: CORAL }}>NOT A FLAG ON DEPLOY</div>
                        <div style={{ marginTop: 10, fontFamily: FONT.mono, fontSize: text, color: INK.copy, lineHeight: 1.45 }}>
                            <span style={{ position: "relative", display: "inline-block", whiteSpace: "nowrap" }}>
                                POST /api/functions/deploy {"{ preview: {} }"}
                                <span
                                    style={{
                                        position: "absolute",
                                        left: 0,
                                        right: 0,
                                        top: "52%",
                                        height: 2,
                                        background: CORAL,
                                        transform: `scaleX(${strike})`,
                                        transformOrigin: "left center",
                                    }}
                                />
                            </span>
                            <div style={{ color: CORAL }}>→ field ignored, build deployed to production</div>
                        </div>
                    </div>
                </div>
            </Body>
        </>
    );
};

const Close: React.FC = () => null;

export const SAFE_PREVIEWS: FilmSpec = checkFilm({
    id: "safe-previews",
    number: 8,
    title: "Agent previews that cannot touch prod",
    accent: ACCENT,
    backdrop: "neat",
    palette: "dawn",
    endCommand: "cora cloud deploy --preview",
    script: SCRIPT,
    toCorner: { line: "hook", end: true, plus: 2 },
    close: { line: "close", plus: -2 },
    scenes: [
        { id: "deploy", at: { line: "deploy", plus: -16 }, render: Deploy, roll: 0.24 },
        { id: "isolated", at: { line: "isolated", plus: 0 }, render: Isolated, roll: 0.52 },
        { id: "why", at: { line: "why", plus: 0 }, render: Why, roll: 0.16 },
        { id: "guard", at: { line: "guard", plus: 0 }, render: Guard, roll: 0.72, bright: true },
        { id: "close", at: { line: "close", plus: 24 }, render: Close, roll: 0.45 },
    ],
});
