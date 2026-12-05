import React from "react";
import { useCurrentFrame } from "remotion";
import { ENTER, SHIFT, ramp } from "../../components/motion";
import { CHROMA, FONT, FRAME, GROUND, INK, PRIMARY_LIGHT, RADIUS, SURFACE, TRACKING } from "../../theme";
import { Body, checkFilm, Headline, lines, Swap, tint, TYPE_FLOOR, useBodyFor, useCue, type FilmSpec } from "../kit";

/**
 * 09 — ONE AGENT-SAFE CLI FOR EVERYTHING.
 *
 * One CLI drives a running Corabase app (data, logs, crons, storage, remote
 * SQL), routes Cloud project calls through the console's Studio proxy so the
 * service key never reaches your machine, stops non-interactive destructive
 * commands with `confirmation_required` until `--yes`, and mints 90-day
 * capability-scoped tokens that cannot manage tokens or restore a backup.
 *
 * Every command and output line on screen is from the repository:
 * website/src/content/docs/docs/cli/project.md, cli/cloud.md,
 * deployment/cloud-agents.md ("CI and agents"), and the CLI's own strings
 * (packages/cli/src/commands: cron.ts `Ran …`, storage-objects.ts
 * `Uploaded …`, logs.ts's line, cloud/db-query.ts, data.ts `Deleted …`,
 * cloud/context.ts `confirmDestructive`).
 */

const AMBER = "#F59E0B";
const EMERALD = "#34D399";
const CORAL = CHROMA.coral;
const CYAN = CHROMA.cyan;
/* Coral means "refused" in this film; the cron row needs its own neutral hue. */
const VIOLET = "#A78BFA";

const SCRIPT = lines([
    ["hook", "Agents are fast in a terminal, until a piped script misreads a flag and deletes production."],
    ["reach", "The Corabase CLI drives your whole running app: query rows as JSON or CSV, tail logs, trigger crons, upload files, or run SQL."],
    ["proxy", "Target a Cloud project by slug, and requests go through the console's proxy, so the service key never reaches your machine."],
    ["guard", "Run a destructive command with no terminal attached, and it stops with confirmation required. A script has to pass yes on purpose."],
    ["token", "For CI and background bots, mint a ninety-day token scoped to deploys and logs. It can't create other tokens, or restore a backup over a live database."],
    ["close", "One CLI, for humans at a keyboard and agents in a shell."],
]);

/* ── shared motion ──────────────────────────────────────────────────── */

/** Absent, then arriving: the house entrance for a block. */
function arrive(frame: number, at: number, distance = 10, duration = 16): React.CSSProperties {
    const t = ramp(frame, at, duration, ENTER);
    return { opacity: t, transform: t < 1 ? `translateY(${(1 - t) * distance}px)` : undefined };
}

/** How much of a command is typed, starting on its cue. */
function typedCount(frame: number, at: number, text: string, duration = 18): number {
    return Math.round(ramp(frame, at, duration, (t) => t) * text.length);
}

/** Typed text that wraps only at spaces: a flag like `--expires-in` never splits at its hyphens. */
const Unbroken: React.FC<{ text: string }> = ({ text }) => (
    <>
        {text.split(" ").map((word, i) => (
            <React.Fragment key={i}>
                {i > 0 && " "}
                <span style={{ whiteSpace: "nowrap" }}>{word}</span>
            </React.Fragment>
        ))}
    </>
);

/* ── shared inline icons (clean 1.5-stroke SVGs, zero emojis) ───────── */

const ShieldCheckIcon: React.FC<{ color: string; size?: number }> = ({ color, size = 24 }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" style={{ flexShrink: 0 }}>
        <path
            d="M12 2.8L4.5 5.8v5.5c0 4.9 3.2 9.1 7.5 10.2 4.3-1.1 7.5-5.3 7.5-10.2V5.8L12 2.8z"
            stroke={color}
            strokeWidth="1.6"
            strokeLinejoin="round"
        />
        <path d="M8.8 12.2l2.2 2.2 4.4-4.6" stroke={color} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
);

const LockIcon: React.FC<{ color: string; size?: number }> = ({ color, size = 20 }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" style={{ flexShrink: 0 }}>
        <rect x="4.5" y="10.5" width="15" height="10" rx="2.5" stroke={color} strokeWidth="1.6" />
        <path d="M8 10.5V7.5a4 4 0 018 0v3" stroke={color} strokeWidth="1.6" strokeLinecap="round" />
    </svg>
);

const TerminalIcon: React.FC<{ color: string; size?: number }> = ({ color, size = 22 }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" style={{ flexShrink: 0 }}>
        <rect x="3" y="4" width="18" height="16" rx="2.5" stroke={color} strokeWidth="1.6" />
        <path d="M7.5 9.5L10.5 12l-3 2.5M12.5 14.5h4" stroke={color} strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
);

const ServerIcon: React.FC<{ color: string; size?: number }> = ({ color, size = 22 }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" style={{ flexShrink: 0 }}>
        <rect x="3.5" y="4" width="17" height="6.5" rx="2" stroke={color} strokeWidth="1.6" />
        <rect x="3.5" y="13.5" width="17" height="6.5" rx="2" stroke={color} strokeWidth="1.6" />
        <circle cx="7.5" cy="7.25" r="1" fill={color} />
        <circle cx="7.5" cy="16.75" r="1" fill={color} />
    </svg>
);

const StopOctagonIcon: React.FC<{ color: string; size?: number }> = ({ color, size = 24 }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" style={{ flexShrink: 0 }}>
        <path
            d="M8.3 3h7.4L21 8.3v7.4L15.7 21H8.3L3 15.7V8.3L8.3 3z"
            stroke={color}
            strokeWidth="1.6"
            strokeLinejoin="round"
        />
        <path d="M12 8v5" stroke={color} strokeWidth="1.8" strokeLinecap="round" />
        <circle cx="12" cy="16.2" r="1" fill={color} />
    </svg>
);

/** A terminal's title bar: one status dot, a tracked mono title, and what sits at the right. */
const TitleBar: React.FC<{ title: string; dot: string; size: number; children?: React.ReactNode }> = ({ title, dot, size, children }) => (
    <div
        style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
            padding: "12px 20px",
            background: SURFACE.sheet,
            borderBottom: `1px solid ${SURFACE.hairline}`,
        }}
    >
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <span style={{ width: 6, height: 6, borderRadius: 99, background: dot, flexShrink: 0 }} />
            <span style={{ fontFamily: FONT.mono, fontSize: size, letterSpacing: "0.08em", color: INK.copy, whiteSpace: "nowrap" }}>{title}</span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>{children}</div>
    </div>
);

/** A small mono tag in a title bar. */
const BarTag: React.FC<{ color: string; size: number; style?: React.CSSProperties; children: React.ReactNode }> = ({ color, size, style, children }) => (
    <span
        style={{
            fontFamily: FONT.mono,
            fontSize: size,
            color,
            padding: "4px 12px",
            borderRadius: RADIUS.md,
            background: "rgba(255,255,255,0.05)",
            border: `1px solid ${SURFACE.hairline}`,
            whiteSpace: "nowrap",
            ...style,
        }}
    >
        {children}
    </span>
);

/* ── scene 1: reach — one terminal, one command per thing the line names ─ */

interface ReachCommand {
    tag: string;
    color: string;
    /** The command as first typed. */
    cmd: string;
    /** A last word that changes in place on its own cue (`json` → `csv`). */
    swap?: { from: string; to: string };
    out: string[];
    outColor: string;
}

/* cli/project.md for each command; the output lines are the CLI's own:
   data.ts printRows (csv), logs.ts's line (clockTime + level + [source]),
   cron.ts `Ran <id> in <duration>.`, storage-objects.ts `Uploaded …`,
   cloud/db-query.ts (the statement's command tag). */
const REACH_COMMANDS: readonly ReachCommand[] = [
    {
        tag: "DATA",
        color: AMBER,
        cmd: "cora data query orders --format json",
        swap: { from: "json", to: "csv" },
        out: ["id,status,total", "9412,paid,148.00"],
        outColor: INK.copy,
    },
    {
        tag: "LOGS",
        color: CYAN,
        cmd: "cora logs -f --level error",
        out: ["14:02:11.482 ERROR [api] stripe webhook timed out"],
        outColor: INK.copy,
    },
    {
        tag: "CRON",
        color: VIOLET,
        cmd: "cora cron run cleanup-sessions --yes",
        out: ["✓ Ran cleanup-sessions in 1.4s."],
        outColor: EMERALD,
    },
    {
        tag: "STORAGE",
        color: EMERALD,
        cmd: "cora storage cp ./logo.png :logo.png",
        out: ["✓ Uploaded ./logo.png to :logo.png (48213 bytes)."],
        outColor: EMERALD,
    },
    {
        tag: "SQL",
        color: PRIMARY_LIGHT,
        cmd: 'cora cloud db query "select count(*) from orders"',
        out: ["SELECT 1"],
        outColor: INK.copy,
    },
];

const Reach: React.FC = () => {
    const frame = useCurrentFrame();
    const headline = "One CLI for the whole app.";
    const { x, y, w, format } = useBodyFor(headline);
    const tall = format === "tall";
    const floor = TYPE_FLOOR[format];

    const targetsAt = useCue({ line: "reach", word: "running", plus: -4 }) ?? 9999;
    const queryAt = useCue({ line: "reach", word: "query", plus: -4 }) ?? 9999;
    const csvAt = useCue({ line: "reach", word: "CSV", plus: -4 }) ?? 9999;
    const logsAt = useCue({ line: "reach", word: "tail", plus: -4 }) ?? 9999;
    const cronAt = useCue({ line: "reach", word: "trigger", plus: -4 }) ?? 9999;
    const storageAt = useCue({ line: "reach", word: "upload", plus: -4 }) ?? 9999;
    const sqlAt = useCue({ line: "reach", word: "SQL", plus: -6 }) ?? 9999;
    const starts = [queryAt, logsAt, cronAt, storageAt, sqlAt];
    /* When each row's output prints: the data row's waits for "CSV". */
    const outs = [csvAt + 4, logsAt + 16, cronAt + 16, storageAt + 16, sqlAt + 16];

    const cmdSize = tall ? floor.content : 24;
    const outSize = tall ? floor.content : 19;

    return (
        <>
            <Headline text={headline} at={0} accent={AMBER} mark={["whole", "app."]} />
            <Body x={x} y={y} w={w}>
                <div
                    style={{
                        borderRadius: FRAME.radius,
                        border: `1px solid ${SURFACE.hairlineStrong}`,
                        background: SURFACE.well,
                        overflow: "hidden",
                    }}
                >
                    <TitleBar title="zsh · cora" dot={AMBER} size={floor.chrome}>
                        <span style={{ ...arrive(frame, targetsAt, 6, 14), display: "inline-block" }}>
                            <BarTag color={INK.copy} size={floor.chrome}>
                                --url · --project · --cloud
                            </BarTag>
                        </span>
                    </TitleBar>

                    <div style={{ padding: tall ? "14px 14px" : "16px 22px", display: "flex", flexDirection: "column", gap: tall ? 10 : 10 }}>
                        {REACH_COMMANDS.map((item, i) => {
                            const startAt = starts[i];
                            const nextStart = i < starts.length - 1 ? starts[i + 1] : 99999;
                            /* The row being spoken about keeps a lit border until the next one lands. */
                            const lit = Math.min(ramp(frame, startAt, 12, ENTER), 1 - ramp(frame, nextStart, 12, SHIFT));
                            const typed = typedCount(frame, startAt + 2, item.cmd);
                            const done = typed >= item.cmd.length;
                            const base = item.swap ? item.cmd.slice(0, item.cmd.length - item.swap.from.length) : item.cmd;

                            return (
                                <div
                                    key={item.tag}
                                    style={{
                                        display: "flex",
                                        alignItems: "flex-start",
                                        gap: tall ? 12 : 18,
                                        padding: tall ? "12px 14px" : "12px 18px",
                                        borderRadius: RADIUS.lg,
                                        background: "rgba(255,255,255,0.03)",
                                        border: `1px solid ${tint(lit, SURFACE.hairline, `${item.color}88`)}`,
                                        borderLeft: `3px solid ${item.color}`,
                                        ...arrive(frame, startAt, 8, 14),
                                    }}
                                >
                                    <div
                                        style={{
                                            width: tall ? 118 : 124,
                                            flexShrink: 0,
                                            boxSizing: "border-box",
                                            textAlign: "center",
                                            padding: "4px 8px",
                                            borderRadius: RADIUS.md,
                                            fontFamily: FONT.mono,
                                            fontWeight: 600,
                                            fontSize: floor.chrome,
                                            letterSpacing: "0.1em",
                                            color: item.color,
                                            background: `${item.color}18`,
                                            border: `1px solid ${item.color}44`,
                                            marginTop: 2,
                                        }}
                                    >
                                        {item.tag}
                                    </div>
                                    <div style={{ flex: 1, minWidth: 0 }}>
                                        <div style={{ fontFamily: FONT.mono, fontSize: cmdSize, lineHeight: 1.35, color: INK.high, whiteSpace: "nowrap" }}>
                                            <span style={{ color: item.color, marginRight: 10 }}>$</span>
                                            {done && item.swap ? (
                                                <>
                                                    {base}
                                                    <Swap at={csvAt} from={item.swap.from} to={<span style={{ color: item.color }}>{item.swap.to}</span>} />
                                                </>
                                            ) : (
                                                item.cmd.slice(0, typed)
                                            )}
                                            {!done && frame >= startAt && <span style={{ color: item.color, marginLeft: 2 }}>▌</span>}
                                        </div>
                                        <div style={{ marginTop: 4, fontFamily: FONT.mono, fontSize: outSize, lineHeight: 1.4, color: item.outColor, ...arrive(frame, outs[i], 4, 12) }}>
                                            {item.out.map((o) => (
                                                <div key={o}>{o}</div>
                                            ))}
                                        </div>
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                </div>
            </Body>
        </>
    );
};

/* ── scene 2: proxy — your machine → the console's Studio proxy → the app ─ */

interface ProxyNode {
    title: string;
    detail: React.ReactNode;
    pill: string;
    accent: string;
    icon: React.ReactNode;
}

/* cli/project.md, `--project <slug>`: "through the console's Studio proxy:
   you sign in with `cora cloud login`, and the control plane attaches the
   app's key on its side, so no key reaches your machine." */
const PROXY_NODES: readonly ProxyNode[] = [
    {
        title: "Your machine",
        detail: (
            <>
                Signed in with <span style={{ fontFamily: FONT.mono, color: INK.high }}>cora cloud login</span>
            </>
        ),
        pill: "--project shop",
        accent: CYAN,
        icon: <TerminalIcon color={CYAN} size={22} />,
    },
    {
        title: "Console's Studio proxy",
        detail: "Attaches the app's key on its side",
        pill: "holds the key",
        accent: EMERALD,
        icon: <LockIcon color={EMERALD} size={22} />,
    },
    {
        title: "Your app",
        detail: "Gets the request with the key",
        pill: "shop.corabase.net",
        accent: PRIMARY_LIGHT,
        icon: <ServerIcon color={PRIMARY_LIGHT} size={22} />,
    },
];

const Proxy: React.FC = () => {
    const frame = useCurrentFrame();
    const headline = "Service key stays in Cloud.";
    const { x, y, w, format } = useBodyFor(headline);
    const tall = format === "tall";
    const floor = TYPE_FLOOR[format];

    const machineAt = useCue({ line: "proxy", word: "Target", plus: 2 }) ?? 9999;
    const slugAt = useCue({ line: "proxy", word: "slug", plus: -4 }) ?? 9999;
    const requestsAt = useCue({ line: "proxy", word: "requests", plus: -4 }) ?? 9999;
    const proxyAt = useCue({ line: "proxy", word: "consoles", plus: -4 }) ?? 9999;
    const keyAt = useCue({ line: "proxy", word: "service", plus: -4 }) ?? 9999;
    const neverAt = useCue({ line: "proxy", word: "never", plus: -4 }) ?? 9999;
    const noKeyAt = useCue({ line: "proxy", word: "machine", plus: -4 }) ?? 9999;

    const nodeAt = [machineAt, proxyAt, keyAt + 6];
    const pillAt = [slugAt, proxyAt + 8, keyAt + 12];
    const arrowAt = [requestsAt, keyAt];
    const arrowLabel = ["request", "+ key"];

    const titleSize = tall ? 26 : 25;
    const detailSize = floor.content;
    const pillSize = floor.content;

    /* "no key" joins the machine's card when the line ends on "your machine". */
    const noKey = (
        <span style={{ ...arrive(frame, noKeyAt, 6, 14), display: "inline-block" }}>
            <span
                style={{
                    fontFamily: FONT.mono,
                    fontSize: pillSize,
                    color: EMERALD,
                    padding: "4px 12px",
                    borderRadius: RADIUS.md,
                    border: `1px solid ${EMERALD}66`,
                    background: "rgba(52,211,153,0.10)",
                    whiteSpace: "nowrap",
                }}
            >
                no key
            </span>
        </span>
    );

    const pill = (node: ProxyNode, i: number) => (
        <span style={{ ...arrive(frame, pillAt[i], 6, 14), display: "inline-block" }}>
            <span
                style={{
                    fontFamily: FONT.mono,
                    fontSize: pillSize,
                    color: node.accent,
                    padding: "4px 12px",
                    borderRadius: RADIUS.md,
                    background: SURFACE.well,
                    border: `1px solid ${node.accent}44`,
                    whiteSpace: "nowrap",
                }}
            >
                {node.pill}
            </span>
        </span>
    );

    const iconBox = (node: ProxyNode) => (
        <div
            style={{
                width: 44,
                height: 44,
                flexShrink: 0,
                borderRadius: RADIUS.lg,
                background: SURFACE.well,
                border: `1px solid ${node.accent}48`,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
            }}
        >
            {node.icon}
        </div>
    );

    return (
        <>
            <Headline text={headline} at={0} accent={EMERALD} mark={["Cloud."]} />
            <Body x={x} y={y} w={w}>
                {tall ? (
                    /* A vertical path for 9:16 */
                    <div style={{ display: "flex", flexDirection: "column" }}>
                        {PROXY_NODES.map((node, i) => (
                            <React.Fragment key={node.title}>
                                <div
                                    style={{
                                        display: "flex",
                                        alignItems: "flex-start",
                                        gap: 16,
                                        padding: "16px 20px",
                                        borderRadius: FRAME.radius,
                                        background: SURFACE.sheet,
                                        border: `1px solid ${i === 1 ? "rgba(52,211,153,0.52)" : SURFACE.hairlineStrong}`,
                                        ...arrive(frame, nodeAt[i], 10, 16),
                                    }}
                                >
                                    {iconBox(node)}
                                    <div style={{ flex: 1, minWidth: 0 }}>
                                        <div style={{ fontFamily: FONT.body, fontWeight: 600, fontSize: titleSize, color: INK.high, lineHeight: 1.2 }}>{node.title}</div>
                                        <div style={{ fontFamily: FONT.body, fontSize: detailSize, color: INK.copy, marginTop: 4, lineHeight: 1.3 }}>{node.detail}</div>
                                        <div style={{ display: "flex", gap: 10, marginTop: 10 }}>
                                            {pill(node, i)}
                                            {i === 0 && noKey}
                                        </div>
                                    </div>
                                </div>
                                {i < 2 && (
                                    <div
                                        style={{
                                            display: "flex",
                                            alignItems: "center",
                                            gap: 12,
                                            height: 46,
                                            paddingLeft: 32,
                                            ...arrive(frame, arrowAt[i], 6, 14),
                                        }}
                                    >
                                        <span style={{ fontFamily: FONT.mono, fontSize: floor.content, color: EMERALD }}>↓</span>
                                        <span style={{ fontFamily: FONT.mono, fontSize: floor.content, color: INK.copy }}>{arrowLabel[i]}</span>
                                    </div>
                                )}
                            </React.Fragment>
                        ))}
                    </div>
                ) : (
                    /* A horizontal path for 16:9 */
                    <div style={{ display: "flex", alignItems: "stretch" }}>
                        {PROXY_NODES.map((node, i) => (
                            <React.Fragment key={node.title}>
                                <div
                                    style={{
                                        flex: 1,
                                        padding: "22px 24px",
                                        borderRadius: FRAME.radius,
                                        background: SURFACE.sheet,
                                        border: `1px solid ${i === 1 ? "rgba(52,211,153,0.55)" : SURFACE.hairlineStrong}`,
                                        display: "flex",
                                        flexDirection: "column",
                                        minHeight: 230,
                                        ...arrive(frame, nodeAt[i], 12, 16),
                                    }}
                                >
                                    {iconBox(node)}
                                    <div style={{ fontFamily: FONT.body, fontWeight: 600, fontSize: titleSize, color: INK.high, lineHeight: 1.2, marginTop: 16 }}>{node.title}</div>
                                    <div style={{ fontFamily: FONT.body, fontSize: detailSize, color: INK.copy, marginTop: 8, lineHeight: 1.45 }}>{node.detail}</div>
                                    <div style={{ flex: 1 }} />
                                    <div style={{ display: "flex", gap: 10, marginTop: 16, flexWrap: "wrap" }}>
                                        {pill(node, i)}
                                        {i === 0 && noKey}
                                    </div>
                                </div>
                                {i < 2 && (
                                    <div
                                        style={{
                                            width: 104,
                                            display: "flex",
                                            flexDirection: "column",
                                            alignItems: "center",
                                            justifyContent: "center",
                                            gap: 8,
                                            ...arrive(frame, arrowAt[i], 0, 14),
                                        }}
                                    >
                                        <svg width="58" height="24" viewBox="0 0 58 24" fill="none">
                                            <line x1="2" y1="12" x2="48" y2="12" stroke={EMERALD} strokeWidth="1.6" strokeDasharray="4 4" />
                                            <path d="M44 6l8 6-8 6" stroke={EMERALD} strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                                        </svg>
                                        <span style={{ fontFamily: FONT.mono, fontSize: floor.content, color: INK.copy, whiteSpace: "nowrap" }}>{arrowLabel[i]}</span>
                                    </div>
                                )}
                            </React.Fragment>
                        ))}
                    </div>
                )}

                {/* The point of the path */}
                <div
                    style={{
                        marginTop: tall ? 20 : 24,
                        display: "flex",
                        alignItems: "center",
                        gap: 16,
                        padding: tall ? "16px 20px" : "18px 26px",
                        borderRadius: FRAME.radius,
                        background: SURFACE.sheet,
                        border: `1px solid rgba(52,211,153,0.48)`,
                        ...arrive(frame, neverAt, 12, 16),
                    }}
                >
                    <div
                        style={{
                            width: 44,
                            height: 44,
                            borderRadius: 99,
                            background: SURFACE.well,
                            border: `1px solid rgba(52,211,153,0.55)`,
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "center",
                            flexShrink: 0,
                        }}
                    >
                        <ShieldCheckIcon color={EMERALD} size={22} />
                    </div>
                    <div style={{ fontFamily: FONT.body, fontWeight: 600, fontSize: tall ? 24 : 26, color: INK.high, lineHeight: 1.3 }}>
                        The service key never reaches your machine.
                    </div>
                </div>
            </Body>
        </>
    );
};

/* ── scene 3: guard — a destructive command with no terminal stops ───── */

const Guard: React.FC = () => {
    const frame = useCurrentFrame();
    const headline = "Piped deletes stop cold.";
    const { x, y, w, format } = useBodyFor(headline);
    const tall = format === "tall";
    const floor = TYPE_FLOOR[format];

    /* Typed from the line's first word, "Run". */
    const typeAt = useCue({ line: "guard", word: "Run", plus: 2 }) ?? 9999;
    const ttyAt = useCue({ line: "guard", word: "terminal", plus: -4 }) ?? 9999;
    const slamAt = useCue({ line: "guard", word: "stops", plus: -4 }) ?? 9999;
    const codeAt = useCue({ line: "guard", word: "confirmation", plus: -2 }) ?? 9999;
    const scriptAt = useCue({ line: "guard", word: "script", plus: -4 }) ?? 9999;
    const passAt = useCue({ line: "guard", word: "yes", plus: -4 }) ?? 9999;
    const yesAt = useCue({ line: "guard", word: "purpose", plus: -6 }) ?? 9999;

    /* data.ts `data delete`: --where status=draft is a bare equality. */
    const cmd = "cora data delete orders --where status=draft --json";
    const retry = "cora data delete orders --where status=draft --yes";
    const typed = typedCount(frame, typeAt, cmd, 22);
    const retryTyped = typedCount(frame, scriptAt + 4, retry.slice(0, retry.length - 5), 18) + Math.round(ramp(frame, passAt, 6, (t) => t) * 5);
    /* The refused code lights on "confirmation". */
    const codeLit = ramp(frame, codeAt, 12, SHIFT);

    const cmdSize = tall ? floor.content : 24;
    const jsonSize = tall ? floor.content : 20;

    return (
        <>
            <Headline text={headline} at={0} accent={AMBER} mark={["stop", "cold."]} />
            <Body x={x} y={y} w={w}>
                {/* The agent's shell: no terminal attached */}
                <div style={{ borderRadius: FRAME.radius, border: `1px solid ${SURFACE.hairlineStrong}`, background: SURFACE.well, overflow: "hidden" }}>
                    <TitleBar title="agent · piped" dot={AMBER} size={floor.chrome}>
                        <span style={{ ...arrive(frame, ttyAt, 6, 14), display: "inline-flex", gap: 10 }}>
                            <BarTag color={AMBER} size={floor.chrome} style={{ background: "rgba(245,158,11,0.14)", border: "1px solid rgba(245,158,11,0.38)" }}>
                                no TTY
                            </BarTag>
                            <BarTag color={tint(ramp(frame, yesAt, 12, SHIFT), INK.copy, EMERALD)} size={floor.chrome}>
                                <Swap at={yesAt} from="--yes: absent" to="--yes: passed" />
                            </BarTag>
                        </span>
                    </TitleBar>
                    <div style={{ padding: tall ? "16px 20px" : "18px 26px", fontFamily: FONT.mono, fontSize: cmdSize, lineHeight: 1.5, color: INK.high, wordBreak: "break-word" }}>
                        <span style={{ color: AMBER, marginRight: 12 }}>$</span>
                        {cmd.slice(0, typed)}
                        {typed < cmd.length && frame >= typeAt && <span style={{ color: AMBER, marginLeft: 2 }}>▌</span>}
                    </div>
                </div>

                {/* The refusal: fail() under --json in packages/cli/src/commands/cloud/context.ts */}
                <div
                    style={{
                        marginTop: tall ? 18 : 20,
                        borderRadius: FRAME.radius,
                        background: "rgba(38, 12, 18, 0.94)",
                        border: `2px solid ${CORAL}`,
                        overflow: "hidden",
                        ...arrive(frame, slamAt, 16, 14),
                    }}
                >
                    <div
                        style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 12,
                            padding: tall ? "12px 18px" : "12px 24px",
                            background: "rgba(251, 80, 102, 0.16)",
                            borderBottom: `1px solid rgba(251, 80, 102, 0.35)`,
                        }}
                    >
                        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                            <StopOctagonIcon color={CORAL} size={22} />
                            <span style={{ fontFamily: FONT.mono, fontWeight: 600, fontSize: floor.content, letterSpacing: "0.1em", color: CORAL }}>REFUSED · EXIT 1</span>
                        </div>
                        <span style={{ fontFamily: FONT.mono, fontWeight: 600, fontSize: floor.content, color: GROUND.base, background: EMERALD, padding: "4px 14px", borderRadius: 99, whiteSpace: "nowrap" }}>
                            0 rows deleted
                        </span>
                    </div>
                    <div style={{ padding: tall ? "14px 18px" : "16px 24px", fontFamily: FONT.mono, fontSize: jsonSize, lineHeight: 1.5 }}>
                        <div style={{ color: INK.copy }}>{"{"}</div>
                        <div style={{ paddingLeft: "2ch" }}>
                            <span style={{ color: CYAN }}>&quot;error&quot;</span>
                            <span style={{ color: INK.muted }}>{": {"}</span>
                        </div>
                        <div style={{ paddingLeft: "4ch" }}>
                            <span style={{ color: CYAN }}>&quot;message&quot;</span>
                            <span style={{ color: INK.muted }}>: </span>
                            <span style={{ color: INK.high }}>&quot;This action is destructive and needs confirmation.&quot;</span>
                            <span style={{ color: INK.muted }}>,</span>
                        </div>
                        <div style={{ paddingLeft: "4ch" }}>
                            <span style={{ color: CYAN }}>&quot;code&quot;</span>
                            <span style={{ color: INK.muted }}>: </span>
                            <span
                                style={{
                                    color: tint(codeLit, INK.high, CORAL),
                                    fontWeight: 600,
                                    padding: "0 6px",
                                    margin: "0 -6px",
                                    borderRadius: 6,
                                    background: `rgba(251, 80, 102, ${0.18 * codeLit})`,
                                }}
                            >
                                &quot;confirmation_required&quot;
                            </span>
                            <span style={{ color: INK.muted }}>,</span>
                        </div>
                        <div style={{ paddingLeft: "4ch" }}>
                            <span style={{ color: CYAN }}>&quot;hint&quot;</span>
                            <span style={{ color: INK.muted }}>: </span>
                            <span style={{ color: INK.high }}>&quot;Re-run with --yes to proceed.&quot;</span>
                        </div>
                        <div style={{ paddingLeft: "2ch", color: INK.copy }}>{"}"}</div>
                        <div style={{ color: INK.copy }}>{"}"}</div>
                    </div>
                </div>

                {/* The way through: --yes, typed on purpose */}
                <div
                    style={{
                        marginTop: tall ? 18 : 20,
                        padding: tall ? "14px 20px" : "14px 26px",
                        borderRadius: FRAME.radius,
                        background: SURFACE.well,
                        border: `1px solid ${SURFACE.hairlineStrong}`,
                        fontFamily: FONT.mono,
                        ...arrive(frame, scriptAt, 10, 14),
                    }}
                >
                    <div style={{ fontSize: cmdSize, lineHeight: 1.5, color: INK.high, wordBreak: "break-word" }}>
                        <span style={{ color: EMERALD, marginRight: 12 }}>$</span>
                        {retry.slice(0, Math.min(retry.length - 5, retryTyped))}
                        <span style={{ color: EMERALD, fontWeight: 600 }}>{retry.slice(retry.length - 5, retry.length - 5 + Math.max(0, retryTyped - (retry.length - 5)))}</span>
                        {retryTyped < retry.length && frame >= scriptAt && <span style={{ color: EMERALD, marginLeft: 2 }}>▌</span>}
                    </div>
                    <div style={{ marginTop: 4, fontSize: tall ? floor.content : 19, color: EMERALD, ...arrive(frame, yesAt + 10, 4, 12) }}>✓ Deleted 12 row(s) of orders.</div>
                </div>
            </Body>
        </>
    );
};

/* ── scene 4: token — a ninety-day token scoped to deploys and logs ──── */

interface CapabilityChip {
    name: string;
    allowed: boolean;
    detail: string;
}

/* deployment/cloud-agents.md, "CI and agents": the capability table, and
   "Two things stay with a signed-in person". */
const CAPABILITIES: readonly CapabilityChip[] = [
    { name: "deploy", allowed: true, detail: "deploy · deployments · previews" },
    { name: "logs", allowed: true, detail: "logs · cron · metrics · usage" },
    { name: "tokens create", allowed: false, detail: "No token manages tokens" },
    { name: "backup restore", allowed: false, detail: "No capability grants it" },
];

const Token: React.FC = () => {
    const frame = useCurrentFrame();
    const headline = "Scoped tokens. Hard cap.";
    const { x, y, w, format } = useBodyFor(headline);
    const tall = format === "tall";
    const floor = TYPE_FLOOR[format];

    const mintAt = useCue({ line: "token", word: "mint", plus: -6 }) ?? 9999;
    const ttlAt = useCue({ line: "token", word: "ninetyday", plus: -4 }) ?? 9999;
    const deployAt = useCue({ line: "token", word: "deploys", plus: -4 }) ?? 9999;
    const logsAt = useCue({ line: "token", word: "logs", plus: -4 }) ?? 9999;
    const tokensAt = useCue({ line: "token", word: "tokens", plus: -4 }) ?? 9999;
    const restoreAt = useCue({ line: "token", word: "restore", plus: -4 }) ?? 9999;
    const backupAt = useCue({ line: "token", word: "backup", plus: -2 }) ?? 9999;

    const chipStarts = [deployAt, logsAt, tokensAt, restoreAt];
    const cmd = "cora cloud tokens create --project shop --can deploy,logs --expires-in 90";
    const typed = typedCount(frame, mintAt, cmd, 24);
    const exportAt = Math.max(mintAt + 28, logsAt + 6);

    const cmdSize = tall ? floor.content : 23;

    return (
        <>
            <Headline text={headline} at={0} accent={EMERALD} mark={["Scoped", "tokens."]} />
            <Body x={x} y={y} w={w}>
                {/* A signed-in terminal mints the token */}
                <div style={{ borderRadius: FRAME.radius, border: `1px solid ${SURFACE.hairlineStrong}`, background: SURFACE.well, overflow: "hidden" }}>
                    <TitleBar title="zsh · signed in" dot={EMERALD} size={floor.chrome}>
                        <span style={{ ...arrive(frame, ttlAt, 6, 14), display: "inline-block" }}>
                            <BarTag color={AMBER} size={floor.chrome} style={{ background: "rgba(245,158,11,0.14)", border: "1px solid rgba(245,158,11,0.35)" }}>
                                90 days · shop
                            </BarTag>
                        </span>
                    </TitleBar>
                    <div style={{ padding: tall ? "14px 20px" : "16px 24px" }}>
                        <div style={{ fontFamily: FONT.mono, fontSize: cmdSize, lineHeight: 1.45, color: INK.high, wordBreak: "break-word" }}>
                            <span style={{ color: EMERALD, marginRight: 10 }}>$</span>
                            <Unbroken text={cmd.slice(0, typed)} />
                            {typed < cmd.length && frame >= mintAt && <span style={{ color: EMERALD, marginLeft: 2 }}>▌</span>}
                        </div>
                        {/* "The token is printed once, as an `export CORABASE_TOKEN=rk_live_…` line." */}
                        <div style={{ marginTop: 8, fontFamily: FONT.mono, fontSize: tall ? floor.content : 19, color: EMERALD, ...arrive(frame, exportAt, 4, 12) }}>
                            export CORABASE_TOKEN=rk_live_…
                        </div>
                    </div>
                </div>

                {/* What the token may do, and what no token may */}
                <div style={{ marginTop: tall ? 18 : 20, display: "grid", gridTemplateColumns: "1fr 1fr", gap: tall ? 14 : 18 }}>
                    {CAPABILITIES.map((cap, i) => {
                        const hue = cap.allowed ? EMERALD : CORAL;
                        return (
                            <div
                                key={cap.name}
                                style={{
                                    padding: tall ? "14px 16px" : "16px 22px",
                                    borderRadius: FRAME.radius,
                                    background: cap.allowed ? "rgba(12, 30, 24, 0.88)" : "rgba(34, 14, 18, 0.88)",
                                    border: `1.5px solid ${hue}`,
                                    ...arrive(frame, chipStarts[i], 10, 16),
                                }}
                            >
                                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                                    <div style={{ fontFamily: FONT.mono, fontWeight: 600, fontSize: tall ? floor.content : 25, color: INK.high, whiteSpace: "nowrap" }}>
                                        {cap.name}
                                    </div>
                                    <div
                                        style={{
                                            display: "flex",
                                            alignItems: "center",
                                            gap: 6,
                                            fontFamily: FONT.mono,
                                            fontWeight: 600,
                                            fontSize: floor.chrome,
                                            letterSpacing: "0.08em",
                                            color: cap.allowed ? GROUND.base : hue,
                                            background: cap.allowed ? EMERALD : "rgba(251,80,102,0.16)",
                                            border: cap.allowed ? "none" : `1px solid ${CORAL}66`,
                                            padding: "3px 10px",
                                            borderRadius: 99,
                                            flexShrink: 0,
                                        }}
                                    >
                                        {!cap.allowed && <LockIcon color={CORAL} size={floor.chrome} />}
                                        {cap.allowed ? "ALLOWED" : "NEVER"}
                                    </div>
                                </div>
                                <div style={{ marginTop: 6, fontFamily: tall || !cap.allowed ? FONT.body : FONT.mono, fontSize: floor.content, color: INK.copy }}>
                                    {cap.detail}
                                </div>
                            </div>
                        );
                    })}
                </div>

                {/* Who keeps them */}
                <div
                    style={{
                        marginTop: tall ? 16 : 20,
                        padding: tall ? "12px 18px" : "14px 22px",
                        borderRadius: RADIUS.lg,
                        background: SURFACE.sheet,
                        border: `1px solid rgba(251,80,102,0.4)`,
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        flexWrap: "wrap",
                        gap: tall ? 8 : 14,
                        ...arrive(frame, backupAt, 8, 14),
                    }}
                >
                    <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                        <LockIcon color={CORAL} size={20} />
                        <span style={{ fontFamily: FONT.body, fontWeight: 600, fontSize: tall ? floor.content : 20, color: INK.high }}>
                            Both stay with a signed-in person
                        </span>
                    </div>
                    <span style={{ fontFamily: FONT.mono, fontSize: floor.content, color: CORAL, whiteSpace: "nowrap" }}>cora cloud login</span>
                </div>
            </Body>
        </>
    );
};

const Close: React.FC = () => null;

export const ONE_CLI: FilmSpec = checkFilm({
    id: "one-cli",
    number: 9,
    title: "One agent-safe CLI",
    accent: AMBER,
    backdrop: "neat",
    palette: "ice",
    endCommand: "pnpm dlx @corabase/cli init",
    script: SCRIPT,
    toCorner: { line: "hook", end: true, plus: 2 },
    close: { line: "close", plus: -2 },
    scenes: [
        { id: "reach", at: { line: "reach", plus: -16 }, render: Reach, roll: 0.24 },
        { id: "proxy", at: { line: "proxy", plus: 2 }, render: Proxy, roll: 0.58 },
        { id: "guard", at: { line: "guard", plus: 2 }, render: Guard, roll: 0.78 },
        { id: "token", at: { line: "token", plus: 2 }, render: Token, roll: 0.36, bright: true },
        { id: "close", at: { line: "close", plus: 24 }, render: Close, roll: 0.5 },
    ],
});
