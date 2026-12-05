import React from "react";
import { interpolate, useCurrentFrame } from "remotion";
import { ENTER, ramp, SHIFT } from "../../components/motion";
import { Dot } from "../../components/Type";
import { CHROMA, FONT, GROUND, INK, PRIMARY, PRIMARY_LIGHT, RADIUS, SURFACE, TRACKING } from "../../theme";
import { Body, checkFilm, Headline, lines, Log, Prompt, Swap, tint, useBodyFor, useCue, Window, type FilmSpec } from "../kit";

/**
 * 01 — ZERO-ACCOUNT AGENT PROVISIONING (`claim`).
 *
 * A coding agent deploys a live backend with Postgres and a public URL before
 * anyone creates an account: `cora cloud init --claim`. Until claimed, mail
 * ports stay closed, secrets stay redacted, and the stack self-destructs after
 * 72 hours. Clicking the single-use claim link moves the project into an org,
 * revokes the agent's bootstrap token, and rotates `CORABASE_SERVICE_KEY` with
 * one restart.
 *
 * Proof: website/src/content/docs/docs/deployment/cloud-agents.md ("A backend
 * with no account"), packages/cli/src/commands/cloud/init.ts (what the command
 * prints) and the console's claim page (saas/frontend ClaimProject.tsx).
 */

const ACCENT = CHROMA.cyan;
const CORAL = CHROMA.coral;
const GREEN = "#34D399";
const AMBER = "#F59E0B";

const SCRIPT = lines([
    ["hook", "My coding agent just deployed a live backend, and I haven't created an account yet."],
    ["run", "One Corabase Cloud command spins up Postgres, pushes the schema, and puts the API on a real public address."],
    ["locked", "Until a human claims the project, mail ports remain shut, secrets stay hidden, and the whole stack deletes itself after seventy-two hours."],
    ["handover", "When the app works, my agent hands me a single-use link. I click it, and the backend moves into my org."],
    ["rotate", "Claiming revokes the agent's bootstrap token and rotates the service key, with one restart."],
    ["close", "Let agents build at full speed, then take the keys back. Corabase Cloud."],
]);

/* ── shared pieces ──────────────────────────────────────────────────── */

/** The project `init --claim` makes: `<name>-<8 characters>` (the control
 *  plane's slug), on a Cloud project's address, `<slug>.corabase.net`. */
const SLUG = "shop-4k9a2m7x";
const LIVE_URL = `https://${SLUG}.corabase.net`;
/** A claim URL is `https://app.corabase.dev/claim/rcl_` and 48 hex digits. */
const CLAIM_URL = "https://app.corabase.dev/claim/rcl_9f2c…";

/** Arrival: up 14px and in, on ENTER (BRAND.md §9). */
function arrive(t: number): React.CSSProperties {
    return { opacity: t, transform: t < 1 ? `translateY(${(1 - t) * 14}px)` : undefined };
}

const LockIcon: React.FC<{ size: number; color: string; locked: number }> = ({ size, color, locked }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <rect x="4" y="11" width="16" height="10" rx="2" />
        <path d="M8 11V7a4 4 0 0 1 8 0v4" style={{ transform: `translateY(${(1 - locked) * -3}px)` }} />
        <circle cx="12" cy="16" r="1.2" fill={color} stroke="none" />
    </svg>
);

const ShieldIcon: React.FC<{ size: number; color: string }> = ({ size, color }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M12 3l7 3v5c0 4.5-3 8.2-7 10-4-1.8-7-5.5-7-10V6l7-3z" />
        <path d="M9 12h6" />
    </svg>
);

const HourglassIcon: React.FC<{ size: number; color: string }> = ({ size, color }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M6 3h12M6 21h12" />
        <path d="M7 3v4l5 5 5-5V3" />
        <path d="M7 21v-4l5-5 5 5v4" />
    </svg>
);

const RotateIcon: React.FC<{ size: number; color: string; angle: number }> = ({ size, color, angle }) => (
    <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke={color}
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
        style={{ transform: `rotate(${angle}deg)` }}
    >
        <path d="M21 12a9 9 0 1 1-2.64-6.36" />
        <path d="M21 4v5h-5" />
    </svg>
);

const PointerCursor: React.FC<{ size: number }> = ({ size }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" fill={INK.high} stroke={GROUND.base} strokeWidth="1.5">
        <path d="M4 3l7.2 17 2.5-6.2L20 11.2 4 3z" />
    </svg>
);

/** A status chip whose value changes on a word: the colour eases with
 *  `tint`, the words change with `Swap`, over one SHIFT. */
const StatusChip: React.FC<{ at: number; from: string; to: string; fromColor: string; toColor: string; size: number }> = ({
    at,
    from,
    to,
    fromColor,
    toColor,
    size,
}) => {
    const frame = useCurrentFrame();
    const t = ramp(frame, at, 12, SHIFT);
    const c = tint(t, fromColor, toColor);
    return (
        <span
            style={{
                fontFamily: FONT.mono,
                fontWeight: 600,
                fontSize: size,
                letterSpacing: "0.06em",
                padding: "6px 14px",
                borderRadius: RADIUS.md,
                border: `1px solid ${c}`,
                color: c,
                flexShrink: 0,
            }}
        >
            <Swap at={at} from={from} to={to} align="center" />
        </span>
    );
};

/* ── scenes ─────────────────────────────────────────────────────────── */

const RUN_HEADLINE = "Live backend, zero account.";

/**
 * The command and what it prints, as `cloud/init.ts` prints it: the
 * progress note on "Postgres", the bundle deploy on "schema", the success
 * line and the addresses (keyValues: keys padded to the longest, "Admin
 * panel:") on "public address". The template's admin app mounts its CMS at
 * "/", so the admin panel URL is the project's own origin.
 */
const Run: React.FC = () => {
    const frame = useCurrentFrame();
    const { x, y, w, format } = useBodyFor(RUN_HEADLINE);
    const tall = format === "tall";
    const typeAt = useCue({ line: "run", word: "Corabase", plus: -6 }) ?? 9999;
    const pgAt = useCue({ line: "run", word: "Postgres", plus: -4 }) ?? 9999;
    const schemaAt = useCue({ line: "run", word: "schema", plus: -4 }) ?? 9999;
    const addrAt = useCue({ line: "run", word: "public", plus: -4 }) ?? 9999;
    const size = tall ? 22 : 24;
    const rows: { key: string; value: string; color: string; at: number }[] = [
        { key: "Live URL:   ", value: LIVE_URL, color: ACCENT, at: addrAt + 6 },
        { key: "Admin panel:", value: `${LIVE_URL}/`, color: INK.high, at: addrAt + 12 },
        { key: "Claim URL:  ", value: CLAIM_URL, color: AMBER, at: addrAt + 18 },
    ];

    return (
        <>
            <Headline text={RUN_HEADLINE} at={2} accent={ACCENT} mark={["zero", "account"]} />
            <Body x={x} y={y} w={w}>
                <Window title="zsh · ~/shop" at={0} well={false} accent={ACCENT} pad={tall ? "20px 22px" : "26px 32px"}>
                    <Prompt command="cora cloud init --claim" at={typeAt} size={tall ? 24 : 28} rate={0.45} />
                    <div style={{ height: 8 }} />
                    <Log
                        size={size}
                        lines={[
                            { text: "  Provisioning a project on https://app.corabase.dev…", at: pgAt, color: INK.copy },
                            { text: "  Pushing the local tables (cora cloud deploy --bundle)…", at: schemaAt, color: INK.copy },
                            { text: "  ✓ Provisioned shop and deployed it", at: addrAt, color: GREEN },
                        ]}
                    />
                    <div style={{ fontFamily: FONT.mono, fontSize: size, lineHeight: 1.6, marginTop: 6 }}>
                        {rows.map((r) => {
                            const t = ramp(frame, r.at, 16, ENTER);
                            if (t <= 0) return <div key={r.key} style={{ visibility: "hidden" }}>&nbsp;</div>;
                            return (
                                <div key={r.key} style={{ whiteSpace: "pre", ...arrive(t) }}>
                                    <span style={{ color: INK.muted }}>{`  ${r.key} `}</span>
                                    <span style={{ color: r.color }}>{r.value}</span>
                                </div>
                            );
                        })}
                    </div>
                </Window>
            </Body>
        </>
    );
};

const LOCKED_HEADLINE = "Locked down until claimed.";

interface GuardCardSpec {
    eyebrow: string;
    title: string;
    badge: string;
    detail: string;
    accent: string;
    kind: "lock" | "shield" | "ttl";
}

/* cloud-agents.md, "A backend with no account": ports 80 and 443 only until
   the claim, mail ports 465/587/993 open on it; the token reads no variable
   value and not the database password; nobody claims it within 72 hours and
   it is deleted, database included. */
const GUARD_CARDS: readonly GuardCardSpec[] = [
    { eyebrow: "MAIL PORTS", title: "465 · 587 · 993", badge: "SHUT", detail: "Only 80 and 443 until the claim", accent: CORAL, kind: "lock" },
    { eyebrow: "AGENT'S TOKEN", title: "Reads no secrets", badge: "HIDDEN", detail: "Not even the database password", accent: ACCENT, kind: "shield" },
    { eyebrow: "IF UNCLAIMED", title: "Deleted after 72 h", badge: "72 H", detail: "Database included", accent: AMBER, kind: "ttl" },
];

const Locked: React.FC = () => {
    const frame = useCurrentFrame();
    const { x, y, w, format } = useBodyFor(LOCKED_HEADLINE);
    const tall = format === "tall";
    const mailAt = useCue({ line: "locked", word: "mail", plus: -4 }) ?? 9999;
    const secretsAt = useCue({ line: "locked", word: "secrets", plus: -4 }) ?? 9999;
    const ttlAt = useCue({ line: "locked", word: "deletes", plus: -4 }) ?? 9999;
    const shutAt = useCue({ line: "locked", word: "shut", plus: -4 }) ?? 9999;
    const hoursAt = useCue({ line: "locked", word: "seventy-two", plus: -4 }) ?? 9999;
    const cues = [mailAt, secretsAt, ttlAt];

    return (
        <>
            <Headline text={LOCKED_HEADLINE} at={2} accent={ACCENT} mark={["Locked", "down"]} />
            <Body x={x} y={y} w={w}>
                {/* "Until a human claims the project": the project, unclaimed, from the cut. */}
                <div
                    style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 14,
                        marginBottom: tall ? 18 : 24,
                        fontFamily: FONT.mono,
                        fontSize: tall ? 24 : 26,
                        color: INK.high,
                    }}
                >
                    <Dot color={AMBER} size={10} />
                    <span>{SLUG}</span>
                    <span style={{ color: AMBER, fontSize: tall ? 22 : 22, letterSpacing: "0.06em", padding: "4px 12px", border: `1px solid ${AMBER}`, borderRadius: RADIUS.md }}>
                        UNCLAIMED
                    </span>
                </div>
                <div style={{ display: "grid", gridTemplateColumns: tall ? "1fr" : "repeat(3, 1fr)", gap: tall ? 18 : 24 }}>
                    {GUARD_CARDS.map((card, i) => {
                        const t = ramp(frame, cues[i], 18, ENTER);
                        /* The shackle drops on "shut": the one change in the scene. */
                        const locked = ramp(frame, Math.max(shutAt, cues[i] + 6), 12, SHIFT);
                        const iconSize = tall ? 30 : 36;
                        /* The clock's badge waits for "seventy-two hours"; the others come with their card. */
                        const b = card.kind === "ttl" ? ramp(frame, hoursAt, 16, ENTER) : t;
                        const badge = (
                            <span
                                style={{
                                    ...arrive(b),
                                    fontFamily: FONT.mono,
                                    fontWeight: 600,
                                    fontSize: tall ? 22 : 20,
                                    letterSpacing: "0.08em",
                                    padding: "6px 14px",
                                    borderRadius: RADIUS.md,
                                    border: `1px solid ${card.accent}`,
                                    color: card.accent,
                                    flexShrink: 0,
                                }}
                            >
                                {card.badge}
                            </span>
                        );
                        return (
                            <div
                                key={card.title}
                                style={{
                                    borderRadius: RADIUS.xl,
                                    border: `1px solid ${SURFACE.hairlineStrong}`,
                                    borderLeft: `2px solid ${tint(t, SURFACE.hairlineStrong, card.accent)}`,
                                    background: SURFACE.sheet,
                                    padding: tall ? "22px 24px" : "34px 32px",
                                    display: "flex",
                                    flexDirection: tall ? "row" : "column",
                                    alignItems: tall ? "center" : "flex-start",
                                    justifyContent: "space-between",
                                    minHeight: tall ? undefined : 340,
                                    gap: 20,
                                }}
                            >
                                <div style={{ display: "flex", alignItems: "center", width: tall ? undefined : "100%", justifyContent: "space-between", ...arrive(t) }}>
                                    <div
                                        style={{
                                            width: tall ? 60 : 76,
                                            height: tall ? 60 : 76,
                                            borderRadius: RADIUS.lg,
                                            border: `1px solid ${card.accent}`,
                                            background: SURFACE.well,
                                            display: "flex",
                                            alignItems: "center",
                                            justifyContent: "center",
                                            flexShrink: 0,
                                        }}
                                    >
                                        {card.kind === "lock" && <LockIcon size={iconSize} color={card.accent} locked={locked} />}
                                        {card.kind === "shield" && <ShieldIcon size={iconSize} color={card.accent} />}
                                        {card.kind === "ttl" && <HourglassIcon size={iconSize} color={card.accent} />}
                                    </div>
                                    {!tall && badge}
                                </div>

                                <div style={{ flex: tall ? 1 : undefined, ...arrive(t) }}>
                                    <div style={{ fontFamily: FONT.mono, fontSize: tall ? 18 : 16, letterSpacing: TRACKING.eyebrow, color: INK.muted, marginBottom: tall ? 6 : 12 }}>
                                        {card.eyebrow}
                                    </div>
                                    <div style={{ fontFamily: FONT.mono, fontWeight: 600, fontSize: tall ? 28 : 32, color: INK.high, lineHeight: 1.2 }}>{card.title}</div>
                                    <div style={{ fontFamily: FONT.body, fontSize: tall ? 22 : 24, color: INK.copy, marginTop: tall ? 6 : 12, lineHeight: 1.35, textWrap: "balance" }}>
                                        {card.detail}
                                    </div>
                                </div>

                                {tall && badge}
                            </div>
                        );
                    })}
                </div>
            </Body>
        </>
    );
};

const HANDOVER_HEADLINE = "One link moves it to your org.";

/**
 * The console's claim page as it is (saas ClaimProject.tsx, its en strings):
 * "Claim this project", the Project and Organization fields, one "Claim
 * project" button. A claim lands on `/o/<org>/p/<slug>`, which is what the
 * address bar changes to on "moves".
 */
const Handover: React.FC = () => {
    const frame = useCurrentFrame();
    const { x, y, w, format } = useBodyFor(HANDOVER_HEADLINE);
    const tall = format === "tall";
    const linkAt = useCue({ line: "handover", word: "link", plus: -4 }) ?? 9999;
    const clickAt = useCue({ line: "handover", word: "click", plus: -2 }) ?? 9999;
    const handsAt = useCue({ line: "handover", word: "hands", plus: -4 }) ?? 9999;
    const movesAt = useCue({ line: "handover", word: "moves", plus: -4 }) ?? 9999;
    const orgAt = useCue({ line: "handover", word: "org", plus: -4 }) ?? 9999;

    const page = ramp(frame, linkAt, 18, ENTER);
    const cursorIn = ramp(frame, clickAt - 16, 16, SHIFT);
    const press = ramp(frame, clickAt, 4, SHIFT) * (1 - ramp(frame, clickAt + 4, 6, SHIFT));
    const claimed = ramp(frame, clickAt + 4, 12, SHIFT);
    const url = ramp(frame, handsAt, 16, ENTER);
    const inOrg = ramp(frame, orgAt, 12, SHIFT);
    const cursorOut = 1 - ramp(frame, clickAt + 14, 10, SHIFT);
    const content = tall ? 22 : 22;
    const label: React.CSSProperties = { fontFamily: FONT.mono, fontSize: tall ? 18 : 16, letterSpacing: TRACKING.eyebrow, color: INK.muted, marginBottom: 8 };
    const field: React.CSSProperties = {
        padding: tall ? "12px 18px" : "14px 20px",
        borderRadius: RADIUS.lg,
        background: SURFACE.well,
        fontFamily: FONT.body,
        fontSize: tall ? 24 : 24,
        color: INK.high,
    };

    return (
        <>
            <Headline text={HANDOVER_HEADLINE} at={2} accent={GREEN} mark={["your", "org"]} />
            <Body x={x} y={y} w={w}>
                <div
                    style={{
                        width: tall ? "100%" : 1000,
                        borderRadius: RADIUS.xl,
                        border: `1px solid ${SURFACE.hairlineStrong}`,
                        background: SURFACE.sheet,
                        overflow: "hidden",
                    }}
                >
                    {/* The address bar: the single-use link, then the project in the org. */}
                    <div style={{ display: "flex", alignItems: "center", gap: 14, padding: tall ? "12px 18px" : "13px 22px", borderBottom: `1px solid ${SURFACE.hairline}` }}>
                        <Dot color={tint(inOrg, AMBER, GREEN)} size={8} />
                        <div
                            style={{
                                flex: 1,
                                padding: "8px 16px",
                                borderRadius: RADIUS.md,
                                background: SURFACE.well,
                                border: `1px solid ${SURFACE.hairline}`,
                                fontFamily: FONT.mono,
                                fontSize: tall ? 22 : 20,
                                color: INK.copy,
                                whiteSpace: "nowrap",
                                overflow: "hidden",
                            }}
                        >
                            <span style={{ display: "inline-block", ...arrive(url) }}>
                                <Swap
                                    at={movesAt}
                                    from={CLAIM_URL.replace("https://", "")}
                                    to={<span style={{ color: INK.high }}>{`app.corabase.dev/o/acme/p/${SLUG}`}</span>}
                                />
                            </span>
                        </div>
                    </div>

                    <div style={{ padding: tall ? "24px 26px" : "30px 36px", display: "flex", flexDirection: "column", gap: tall ? 18 : 20 }}>
                        <div style={arrive(page)}>
                            <div style={{ fontFamily: FONT.body, fontWeight: 600, fontSize: tall ? 32 : 34, color: INK.high }}>Claim this project</div>
                            <div style={{ fontFamily: FONT.body, fontSize: content, color: INK.copy, marginTop: 6, lineHeight: 1.4 }}>
                                An agent created this project for you without an account.
                            </div>
                        </div>

                        <div style={{ display: "grid", gridTemplateColumns: tall ? "1fr" : "1fr 1fr", gap: tall ? 16 : 20, ...arrive(ramp(frame, linkAt + 4, 18, ENTER)) }}>
                            <div>
                                <div style={label}>PROJECT</div>
                                <div style={{ ...field, border: `1px solid ${SURFACE.hairline}` }}>
                                    shop <span style={{ fontFamily: FONT.mono, color: INK.muted }}>({SLUG})</span>
                                </div>
                            </div>
                            <div>
                                <div style={label}>ORGANIZATION</div>
                                <div style={{ ...field, border: `1px solid ${tint(inOrg, SURFACE.hairlineStrong, GREEN)}`, display: "flex", justifyContent: "space-between" }}>
                                    <span>Acme</span>
                                    <span style={{ color: INK.muted }}>▾</span>
                                </div>
                            </div>
                        </div>

                        {/* The button, and the cursor that presses it on "click". */}
                        <div style={{ position: "relative", ...arrive(ramp(frame, linkAt + 8, 18, ENTER)) }}>
                            <div
                                style={{
                                    padding: tall ? "14px 26px" : "16px 32px",
                                    borderRadius: RADIUS.lg,
                                    background: tint(claimed, PRIMARY, GREEN),
                                    color: tint(claimed, "#FFFFFF", GROUND.base),
                                    fontFamily: FONT.body,
                                    fontWeight: 600,
                                    fontSize: tall ? 24 : 24,
                                    textAlign: "center",
                                    transform: press > 0 ? `scale(${1 - press * 0.02})` : undefined,
                                }}
                            >
                                <Swap at={clickAt + 4} from="Claim project" to="✓ Claimed" align="center" />
                            </div>
                            {cursorIn > 0 && cursorOut > 0 && (
                                <div
                                    style={{
                                        position: "absolute",
                                        left: `${interpolate(cursorIn, [0, 1], [78, 54])}%`,
                                        top: interpolate(cursorIn, [0, 1], [90, 26]),
                                        opacity: Math.min(cursorIn * 2, 1) * cursorOut,
                                    }}
                                >
                                    <PointerCursor size={34} />
                                </div>
                            )}
                        </div>
                    </div>
                </div>
            </Body>
        </>
    );
};

const ROTATE_HEADLINE = "Old keys die on claim.";

/**
 * cloud-agents.md: claiming revokes the agent's token (an `rk_live_` key,
 * as ephemeral-projects.test.ts asserts) and replaces the project's
 * CORABASE_SERVICE_KEY; the app restarts once and the agent's copy stops
 * working (the claim page's own words). Key values are never shown.
 */
const Rotate: React.FC = () => {
    const frame = useCurrentFrame();
    const { x, y, w, format } = useBodyFor(ROTATE_HEADLINE);
    const tall = format === "tall";
    const revokeAt = useCue({ line: "rotate", word: "token", plus: -4 }) ?? 9999;
    const laneAt = useCue({ line: "rotate", word: "rotates", plus: -4 }) ?? 9999;
    const rotateAt = useCue({ line: "rotate", word: "key", plus: -4 }) ?? 9999;
    const restartAt = useCue({ line: "rotate", word: "restart", plus: -4 }) ?? 9999;

    const strike = ramp(frame, revokeAt, 12, SHIFT);
    const lane2 = ramp(frame, laneAt, 18, ENTER);
    const turn = ramp(frame, rotateAt, 14, SHIFT);
    const strip = ramp(frame, restartAt, 18, ENTER);
    const eyebrow: React.CSSProperties = { fontFamily: FONT.mono, fontSize: tall ? 18 : 16, letterSpacing: TRACKING.eyebrow, color: INK.muted };
    const chip = tall ? 22 : 20;
    const value = tall ? 28 : 32;
    const lane: React.CSSProperties = {
        borderRadius: RADIUS.xl,
        border: `1px solid ${SURFACE.hairlineStrong}`,
        background: SURFACE.sheet,
        padding: tall ? "22px 24px" : "28px 32px",
        display: "flex",
        flexDirection: "column",
        gap: tall ? 14 : 18,
    };

    return (
        <>
            <Headline text={ROTATE_HEADLINE} at={2} accent={ACCENT} mark={["die"]} />
            <Body x={x} y={y} w={w}>
                <div style={{ display: "flex", flexDirection: "column", gap: tall ? 18 : 22 }}>
                    {/* The agent's token: revoked on "token". */}
                    <div style={{ ...lane, borderLeft: `2px solid ${tint(strike, SURFACE.hairlineStrong, CORAL)}` }}>
                        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
                            <span style={eyebrow}>AGENT'S BOOTSTRAP TOKEN</span>
                            <StatusChip at={revokeAt} from="ACTIVE" to="REVOKED" fromColor={INK.copy} toColor={CORAL} size={chip} />
                        </div>
                        <div style={{ position: "relative", alignSelf: "flex-start", lineHeight: 1.2 }}>
                            <span style={{ fontFamily: FONT.mono, fontWeight: 600, fontSize: value, color: tint(strike, INK.high, INK.muted) }}>rk_live_••••••••</span>
                            <div style={{ position: "absolute", left: 0, top: "calc(50% - 1px)", height: 3, width: `${strike * 100}%`, background: CORAL, borderRadius: 2 }} />
                        </div>
                    </div>

                    {/* The service key: arrives on "rotates", turns over on "key". */}
                    <div
                        style={{
                            ...lane,
                            borderLeft: `2px solid ${tint(turn, SURFACE.hairlineStrong, GREEN)}`,
                            visibility: lane2 <= 0 ? "hidden" : undefined,
                            ...arrive(lane2),
                        }}
                    >
                        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
                            <span style={eyebrow}>SERVICE KEY</span>
                            <StatusChip at={rotateAt} from="CURRENT" to="REPLACED" fromColor={AMBER} toColor={GREEN} size={chip} />
                        </div>
                        <div style={{ display: "flex", alignItems: "center", gap: 18 }}>
                            <RotateIcon size={tall ? 30 : 34} color={tint(turn, PRIMARY_LIGHT, GREEN)} angle={turn * 360} />
                            <span style={{ fontFamily: FONT.mono, fontWeight: 600, fontSize: value, color: INK.high }}>CORABASE_SERVICE_KEY</span>
                        </div>
                    </div>

                    {/* One restart, on "restart". */}
                    <div
                        style={{
                            ...lane,
                            flexDirection: "row",
                            alignItems: "center",
                            flexWrap: "wrap",
                            gap: tall ? "6px 14px" : 16,
                            padding: tall ? "18px 24px" : "22px 32px",
                            fontFamily: FONT.mono,
                            fontSize: tall ? 22 : 24,
                            visibility: strip <= 0 ? "hidden" : undefined,
                            ...arrive(strip),
                        }}
                    >
                        <span style={{ color: GREEN, fontWeight: 600 }}>✓ The app restarts once</span>
                        <span style={{ color: INK.muted }}>·</span>
                        <span style={{ color: INK.copy }}>the agent's copy stops working</span>
                    </div>
                </div>
            </Body>
        </>
    );
};

const Close: React.FC = () => null;

export const CLAIM: FilmSpec = checkFilm({
    id: "claim",
    number: 1,
    title: "Zero-account agent provisioning",
    accent: ACCENT,
    backdrop: "neat",
    palette: "ice",
    endCommand: "cora cloud init --claim",
    script: SCRIPT,
    toCorner: { line: "hook", end: true, plus: 2 },
    close: { line: "close", plus: -2 },
    scenes: [
        { id: "run", at: { line: "run", plus: -26 }, render: Run, roll: 0.32 },
        { id: "locked", at: { line: "locked", plus: 0 }, render: Locked, roll: 0.56 },
        { id: "handover", at: { line: "handover", plus: 0 }, render: Handover, roll: 0.72 },
        { id: "rotate", at: { line: "rotate", plus: 0 }, render: Rotate, roll: 0.16, bright: true },
        { id: "close", at: { line: "close", plus: 24 }, render: Close, roll: 0.5 },
    ],
});
