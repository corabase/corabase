import React from "react";
import { useCurrentFrame } from "remotion";
import { ENTER, ramp, SHIFT, window_ } from "../../components/motion";
import { CHROMA, FONT, FRAME, GROUND, INK, PRIMARY, PRIMARY_LIGHT, RADIUS, SURFACE } from "../../theme";
import { Body, checkFilm, Headline, lines, tint, useBodyFor, useCue, type FilmSpec } from "../kit";

/**
 * 10 — BILLED FOR PHYSICS.
 *
 * Corabase Cloud (private beta, request access at corabase.dev) refuses two
 * cloud conventions: "reserved" database tiers on a shared cluster (Postgres
 * has no per-database CPU or memory quota — saas/OFFERING.md §1) and per-seat
 * pricing. Every project gets its own CloudNativePG instance, sized with the
 * dials the pricing page names and itemised from cloud-prices.json; owners
 * open the CMS signed in from the console; a cross-provider placement is
 * warned about before saving (OFFERING.md's crossBoundaryWarning text); and
 * leaving is a backup download plus docker compose on the same MIT image.
 *
 * Every euro amount here is the Falkenstein (fsn1) default project in
 * website/src/data/cloud-prices.json, itemised the way cloud-offer.ts
 * `projectLines` does it: app 100m/384Mi, database 160m/1Gi, 10 GiB disk,
 * €24.63 a month. The per-line split (CPU vs memory) is the unit rates
 * `cloud-unit-rates.mjs` derives: €0.0235 per millicore, €0.0122 per MiB,
 * €0.1351 per GiB of disk.
 */

const CORAL = CHROMA.coral;
const EMERALD = "#34D399";
const AMBER = "#F59E0B";
const CYAN = CHROMA.cyan;

const SCRIPT = lines([
    ["hook", "Two habits in cloud pricing need to end: charging per seat for an admin panel, and selling reserved compute on a database that can't reserve anything."],
    ["physics", "Postgres has no per-database CPU quota, so a shared cluster can't guarantee you anything. On Corabase Cloud, every project gets a dedicated Postgres instance."],
    ["dials", "Size the app, the database, and its disk with dials, read the itemized price, and invite fifty teammates to Corabase CMS at no extra cost."],
    ["signin", "Owners click Open CMS in the console and land in their panel already signed in. No bootstrap password."],
    ["region", "Put an app in Germany and an external Postgres in Belgium, and the form warns you up front: slower queries, and egress billed on both sides."],
    ["close", "Cloud runs the same MIT image you can pull yourself, so leaving is a database dump and docker compose. It's in private beta: request access at corabase dot dev."],
]);

/** An arrival: absent, then up a few pixels and in. */
function arrive(t: number, distance = 12): React.CSSProperties {
    return { opacity: t, transform: t < 1 ? `translateY(${(1 - t) * distance}px)` : undefined };
}

/* ── shared inline icons (clean 1.5-stroke SVGs, zero emojis) ───────── */

const DatabaseIcon: React.FC<{ color: string; size?: number }> = ({ color, size = 22 }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" style={{ flexShrink: 0 }}>
        <ellipse cx="12" cy="6" rx="7.5" ry="3" stroke={color} strokeWidth="1.6" />
        <path d="M4.5 6v6c0 1.66 3.36 3 7.5 3s7.5-1.34 7.5-3V6" stroke={color} strokeWidth="1.6" />
        <path d="M4.5 12v6c0 1.66 3.36 3 7.5 3s7.5-1.34 7.5-3v-6" stroke={color} strokeWidth="1.6" />
    </svg>
);

const WarningTriangleIcon: React.FC<{ color: string; size?: number }> = ({ color, size = 22 }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" style={{ flexShrink: 0 }}>
        <path
            d="M10.4 4.2L2.8 17.6A1.8 1.8 0 004.4 20.3h15.2a1.8 1.8 0 001.6-2.7L13.6 4.2a1.8 1.8 0 00-3.2 0z"
            stroke={color}
            strokeWidth="1.6"
            strokeLinejoin="round"
        />
        <path d="M12 9.5v4.5" stroke={color} strokeWidth="1.8" strokeLinecap="round" />
        <circle cx="12" cy="17" r="1" fill={color} />
    </svg>
);

const KeyTokenIcon: React.FC<{ color: string; size?: number }> = ({ color, size = 18 }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" style={{ flexShrink: 0 }}>
        <circle cx="8" cy="12" r="4" stroke={color} strokeWidth="1.6" />
        <path d="M12 12h8.5M17.5 12v3.5M20 12v2.5" stroke={color} strokeWidth="1.6" strokeLinecap="round" />
    </svg>
);

const GlobeNodeIcon: React.FC<{ color: string; size?: number }> = ({ color, size = 20 }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" style={{ flexShrink: 0 }}>
        <circle cx="12" cy="12" r="8.5" stroke={color} strokeWidth="1.6" />
        <ellipse cx="12" cy="12" rx="3.8" ry="8.5" stroke={color} strokeWidth="1.4" />
        <path d="M3.8 12h16.4" stroke={color} strokeWidth="1.4" />
    </svg>
);

const CursorIcon: React.FC<{ size?: number }> = ({ size = 24 }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" style={{ flexShrink: 0 }}>
        <path
            d="M5 3.5l13 7.5-5.6 1.8-2.4 5.7L5 3.5z"
            fill={INK.high}
            stroke={GROUND.base}
            strokeWidth="1.4"
            strokeLinejoin="round"
        />
    </svg>
);

/** A tracked uppercase eyebrow (chrome size). */
const Eyebrow: React.FC<{ children: React.ReactNode; color?: string; size: number }> = ({ children, color = INK.muted, size }) => (
    <span style={{ fontFamily: FONT.mono, fontSize: size, letterSpacing: "0.12em", color, whiteSpace: "nowrap" }}>{children}</span>
);

/* ── scene 1: physics — a shared cluster's "reserved" vs a project's own instance ── */

interface Segment {
    label: string;
    flex: number;
    bg: string;
}

const SHARED: readonly Segment[] = [
    { label: "db_a", flex: 2.3, bg: "rgba(251,80,102,0.42)" },
    { label: "db_b", flex: 1.8, bg: "rgba(251,80,102,0.28)" },
    { label: "db_c", flex: 1.5, bg: "rgba(255,255,255,0.12)" },
    { label: "yours", flex: 1.1, bg: "rgba(245,158,11,0.35)" },
];

const Physics: React.FC = () => {
    const frame = useCurrentFrame();
    const headline = "Every database is dedicated.";
    const { x, y, w, format } = useBodyFor(headline);
    const tall = format === "tall";
    const f = tall ? { eyebrow: 18, title: 30, row: 22, sub: 22, bar: 40 } : { eyebrow: 16, title: 32, row: 20, sub: 18, bar: 36 };

    const quotaAt = useCue({ line: "physics", word: "no", plus: -4 }) ?? 9999;
    const sharedAt = useCue({ line: "physics", word: "shared", plus: -4 }) ?? 9999;
    const strikeAt = useCue({ line: "physics", word: "can't", plus: -4 }) ?? 9999;
    const rightAt = useCue({ line: "physics", word: "Corabase", plus: -4 }) ?? 9999;
    const dedicatedAt = useCue({ line: "physics", word: "dedicated", plus: -4 }) ?? 9999;

    /* The scene opens as the presenter leaves for the corner, on the hook's
       last words ("selling reserved compute on a database that can't reserve
       anything"): the "Reserved" Postgres card is what those words name. */
    const leftIn = ramp(frame, 0, 16, ENTER);
    const quotaIn = ramp(frame, quotaAt, 14, ENTER);
    const sharedIn = ramp(frame, sharedAt, 14, ENTER);
    const strike = ramp(frame, strikeAt, 12, ENTER);
    const rightIn = ramp(frame, rightAt, 16, ENTER);
    const lit = ramp(frame, dedicatedAt, 14, ENTER);

    const pad = tall ? "18px 22px" : "24px 28px";
    const gap = tall ? 14 : 18;

    const card = (border: string, bg: string, t: number): React.CSSProperties => ({
        padding: pad,
        borderRadius: FRAME.radius,
        background: bg,
        border: `1.5px solid ${border}`,
        display: "flex",
        flexDirection: "column",
        gap,
        ...arrive(t, 10),
    });

    const fact = (color: string, t: number, title: string, sub: string) => (
        <div
            style={{
                padding: tall ? "12px 16px" : "14px 18px",
                borderRadius: RADIUS.lg,
                background: `${color}1F`,
                border: `1px solid ${color}73`,
                ...arrive(t, 8),
            }}
        >
            <div style={{ fontFamily: FONT.body, fontWeight: 600, fontSize: f.row, color }}>{title}</div>
            <div style={{ fontFamily: FONT.body, fontSize: f.sub, color: INK.copy, marginTop: 4 }}>{sub}</div>
        </div>
    );

    return (
        <>
            <Headline text={headline} at={0} accent={EMERALD} mark={["dedicated."]} />
            <Body x={x} y={y} w={w}>
                <div style={{ display: "grid", gridTemplateColumns: tall ? "1fr" : "1fr 1fr", gap: tall ? 16 : 26 }}>
                    {/* Left: a shared cluster selling "reserved" */}
                    <div style={card(tint(strike, SURFACE.hairlineStrong, CORAL), "rgba(28, 13, 17, 0.88)", leftIn)}>
                        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                            <Eyebrow size={f.eyebrow}>SHARED CLUSTER</Eyebrow>
                            <span
                                style={{
                                    fontFamily: FONT.mono,
                                    fontWeight: 600,
                                    fontSize: f.eyebrow,
                                    color: CORAL,
                                    padding: "4px 12px",
                                    borderRadius: 99,
                                    background: "rgba(251,80,102,0.16)",
                                    border: `1px solid ${CORAL}66`,
                                    whiteSpace: "nowrap",
                                    ...arrive(strike, 6),
                                }}
                            >
                                A PROMISE THE ENGINE CAN&apos;T KEEP
                            </span>
                        </div>

                        <div style={{ fontFamily: FONT.body, fontWeight: 600, fontSize: f.title, color: INK.high }}>
                            <span style={{ color: CORAL, position: "relative", display: "inline-block" }}>
                                &ldquo;Reserved&rdquo;
                                <span
                                    style={{
                                        position: "absolute",
                                        left: -4,
                                        right: -4,
                                        top: "52%",
                                        height: 3,
                                        background: CORAL,
                                        transformOrigin: "left center",
                                        transform: `scaleX(${strike}) rotate(-2deg)`,
                                    }}
                                />
                            </span>
                            <span> Postgres</span>
                        </div>

                        {fact(CORAL, quotaIn, "No per-database CPU or memory quota", "Only a connection limit and two timeouts")}

                        <div style={arrive(sharedIn, 8)}>
                            <div style={{ marginBottom: 8 }}>
                                <Eyebrow size={f.eyebrow}>ONE ENGINE · FOUR DATABASES</Eyebrow>
                            </div>
                            <div style={{ display: "flex", gap: 6, height: f.bar }}>
                                {SHARED.map((seg) => (
                                    <div
                                        key={seg.label}
                                        style={{
                                            flex: seg.flex,
                                            borderRadius: RADIUS.md,
                                            background: seg.bg,
                                            display: "flex",
                                            alignItems: "center",
                                            justifyContent: "center",
                                            fontFamily: FONT.mono,
                                            fontSize: f.row,
                                            color: INK.high,
                                            overflow: "hidden",
                                        }}
                                    >
                                        {seg.label}
                                    </div>
                                ))}
                            </div>
                        </div>
                    </div>

                    {/* Right: Corabase Cloud — the project's own CloudNativePG instance */}
                    <div style={card(tint(lit, SURFACE.hairlineStrong, EMERALD), tint(lit, SURFACE.sheet, "rgba(10, 28, 22, 0.92)"), rightIn)}>
                        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                            <Eyebrow size={f.eyebrow} color={EMERALD}>
                                CORABASE CLOUD
                            </Eyebrow>
                            <span
                                style={{
                                    fontFamily: FONT.mono,
                                    fontWeight: 600,
                                    fontSize: f.eyebrow,
                                    color: GROUND.base,
                                    background: EMERALD,
                                    padding: "4px 12px",
                                    borderRadius: 99,
                                    whiteSpace: "nowrap",
                                    ...arrive(lit, 6),
                                }}
                            >
                                ONE PER PROJECT
                            </span>
                        </div>

                        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                            <DatabaseIcon color={EMERALD} size={f.title} />
                            <span style={{ fontFamily: FONT.body, fontWeight: 600, fontSize: f.title, color: INK.high }}>Dedicated Postgres</span>
                        </div>

                        {fact(EMERALD, lit, "Never a shared database", "Its own CloudNativePG instance")}

                        <div style={arrive(lit, 8)}>
                            <div style={{ marginBottom: 8 }}>
                                <Eyebrow size={f.eyebrow}>ONE PROJECT · ONE INSTANCE</Eyebrow>
                            </div>
                            <div style={{ display: "flex", height: f.bar }}>
                                <div
                                    style={{
                                        flex: 1,
                                        borderRadius: RADIUS.md,
                                        background: "rgba(52,211,153,0.32)",
                                        display: "flex",
                                        alignItems: "center",
                                        justifyContent: "center",
                                        fontFamily: FONT.mono,
                                        fontSize: f.row,
                                        color: INK.high,
                                        transformOrigin: "left center",
                                        transform: lit < 1 ? `scaleX(${0.2 + 0.8 * lit})` : undefined,
                                    }}
                                >
                                    yours
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
            </Body>
        </>
    );
};

/* ── scene 2: dials — the create-project dials, itemised, and the team at no charge ── */

interface DialRow {
    label: string;
    value: string;
    /** The line's monthly price: fsn1 default, see the header. */
    eur: string;
    fill: number;
    color: string;
    /** The spoken word the row arrives on, and a few frames' stagger after it. */
    word: string;
    lag: number;
}

const DIALS: readonly DialRow[] = [
    { label: "App CPU, reserved", value: "0.1 vCPU", eur: "€2.35", fill: 0.18, color: PRIMARY_LIGHT, word: "app", lag: 0 },
    { label: "App memory", value: "384 MB", eur: "€4.68", fill: 0.24, color: PRIMARY_LIGHT, word: "app", lag: 6 },
    { label: "Database CPU, reserved", value: "0.16 vCPU", eur: "€3.76", fill: 0.26, color: CYAN, word: "database", lag: 0 },
    { label: "Database memory", value: "1 GB", eur: "€12.49", fill: 0.4, color: CYAN, word: "database", lag: 6 },
    { label: "Database disk", value: "10 GB", eur: "€1.35", fill: 0.22, color: EMERALD, word: "disk", lag: 0 },
];

const Dials: React.FC = () => {
    const frame = useCurrentFrame();
    const headline = "Pay for resources, not seats.";
    const { x, y, w, format } = useBodyFor(headline);
    const tall = format === "tall";
    const f = tall ? { chrome: 18, row: 22, value: 22, total: 44, big: 30 } : { chrome: 16, row: 20, value: 20, total: 56, big: 34 };

    const at = {
        app: useCue({ line: "dials", word: "app", plus: -4 }) ?? 9999,
        database: useCue({ line: "dials", word: "database", plus: -4 }) ?? 9999,
        disk: useCue({ line: "dials", word: "disk", plus: -4 }) ?? 9999,
    };
    const startAt = useCue({ line: "dials", word: "Size", plus: -4 }) ?? 9999;
    const copyAt = useCue({ line: "dials", word: "dials", plus: -4 }) ?? 9999;
    const itemAt = useCue({ line: "dials", word: "itemized", plus: -4 }) ?? 9999;
    const priceAt = useCue({ line: "dials", word: "price", plus: -4 }) ?? 9999;
    const fiftyAt = useCue({ line: "dials", word: "fifty", plus: -4 }) ?? 9999;
    const noCostAt = useCue({ line: "dials", word: "no", plus: -4 }) ?? 9999;

    const cardIn = ramp(frame, startAt, 14, ENTER);
    const copyIn = ramp(frame, copyAt, 14, ENTER);
    const totalIn = ramp(frame, priceAt, 16, ENTER);
    const teamIn = ramp(frame, fiftyAt, 16, ENTER);
    const freeIn = ramp(frame, noCostAt, 14, ENTER);

    const rowPad = tall ? "9px 16px" : "11px 20px";
    const amountW = tall ? 104 : 96;

    const rowHead = (label: string, value: React.ReactNode, valueColor: string, amount: React.ReactNode, amountT: number) => (
        <div style={{ display: "flex", alignItems: "baseline", gap: 14 }}>
            <span style={{ flex: 1, fontFamily: FONT.body, fontWeight: 600, fontSize: f.row, color: INK.high, whiteSpace: "nowrap" }}>{label}</span>
            <span style={{ fontFamily: FONT.mono, fontSize: f.value, color: valueColor, whiteSpace: "nowrap" }}>{value}</span>
            <span style={{ width: amountW, textAlign: "right", fontFamily: FONT.mono, fontSize: f.value, color: INK.high, whiteSpace: "nowrap", ...arrive(amountT, 6) }}>
                {amount}
            </span>
        </div>
    );

    const dials = (
        <div
            style={{
                borderRadius: FRAME.radius,
                border: `1px solid ${SURFACE.hairlineStrong}`,
                background: SURFACE.sheet,
                overflow: "hidden",
                ...arrive(cardIn, 10),
            }}
        >
            <div
                style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    padding: tall ? "10px 16px" : "12px 20px",
                    background: SURFACE.well,
                    borderBottom: `1px solid ${SURFACE.hairline}`,
                }}
            >
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    <span style={{ width: 6, height: 6, borderRadius: 99, background: EMERALD }} />
                    <Eyebrow size={f.chrome} color={INK.copy}>
                        NEW PROJECT
                    </Eyebrow>
                </div>
                <Eyebrow size={f.chrome}>FALKENSTEIN, GERMANY</Eyebrow>
            </div>

            <div style={{ display: "flex", flexDirection: "column" }}>
                {DIALS.map((d, i) => {
                    const rowAt = at[d.word as keyof typeof at] + d.lag;
                    const rowIn = ramp(frame, rowAt, 14, ENTER);
                    const sweep = ramp(frame, rowAt + 2, 16, ENTER);
                    const amountT = ramp(frame, itemAt + i * 3, 12, ENTER);
                    return (
                        <div
                            key={d.label}
                            style={{
                                padding: rowPad,
                                borderTop: i === 0 ? undefined : `1px solid ${SURFACE.hairline}`,
                                ...arrive(rowIn, 8),
                            }}
                        >
                            {rowHead(d.label, d.value, d.color, d.eur, amountT)}
                            <div style={{ marginTop: tall ? 8 : 9, position: "relative", height: 12, display: "flex", alignItems: "center", marginRight: amountW + 14 }}>
                                <div style={{ width: "100%", height: 5, borderRadius: 99, background: "rgba(255,255,255,0.10)", overflow: "hidden" }}>
                                    <div style={{ width: `${d.fill * sweep * 100}%`, height: "100%", borderRadius: 99, background: d.color }} />
                                </div>
                                <div
                                    style={{
                                        position: "absolute",
                                        left: `calc(${d.fill * sweep * 100}% - 7px)`,
                                        width: 14,
                                        height: 14,
                                        borderRadius: 99,
                                        background: INK.high,
                                        border: `3px solid ${d.color}`,
                                    }}
                                />
                            </div>
                        </div>
                    );
                })}
                {/* The optional sixth line: a standby copy of the database, off by default. */}
                <div style={{ padding: rowPad, borderTop: `1px solid ${SURFACE.hairline}`, ...arrive(copyIn, 8) }}>
                    {rowHead(
                        "Second database copy",
                        <span style={{ display: "inline-flex", alignItems: "center", gap: 10 }}>
                            <span style={{ width: 34, height: 18, borderRadius: 99, background: "rgba(255,255,255,0.14)", position: "relative", display: "inline-block" }}>
                                <span style={{ position: "absolute", left: 3, top: 3, width: 12, height: 12, borderRadius: 99, background: INK.copy }} />
                            </span>
                            Off
                        </span>,
                        INK.copy,
                        "—",
                        ramp(frame, itemAt + DIALS.length * 3, 12, ENTER),
                    )}
                </div>
            </div>
        </div>
    );

    const total = (
        <div
            style={{
                padding: tall ? "14px 18px" : "20px 24px",
                borderRadius: FRAME.radius,
                background: SURFACE.sheet,
                border: `1px solid ${SURFACE.hairlineStrong}`,
                ...arrive(totalIn, 10),
            }}
        >
            <Eyebrow size={f.chrome}>A MONTH, ITEMISED</Eyebrow>
            <div style={{ fontFamily: FONT.mono, fontWeight: 600, fontSize: f.total, color: INK.high, lineHeight: 1.1, marginTop: tall ? 6 : 10 }}>€24.63</div>
            <div style={{ fontFamily: FONT.body, fontSize: f.row, color: INK.copy, marginTop: 6 }}>Prices exclude VAT.</div>
        </div>
    );

    const team = (
        <div
            style={{
                padding: tall ? "14px 18px" : "20px 24px",
                borderRadius: FRAME.radius,
                background: tint(freeIn, SURFACE.sheet, "rgba(12, 34, 26, 0.96)"),
                border: `1.5px solid ${tint(freeIn, SURFACE.hairlineStrong, EMERALD)}`,
                ...arrive(teamIn, 10),
            }}
        >
            <Eyebrow size={f.chrome}>CORABASE CMS</Eyebrow>
            <div style={{ fontFamily: FONT.body, fontWeight: 600, fontSize: f.big, color: INK.high, lineHeight: 1.15, marginTop: tall ? 6 : 10 }}>50 teammates</div>
            <div style={{ fontFamily: FONT.body, fontWeight: 600, fontSize: f.row, color: EMERALD, marginTop: 6, ...arrive(freeIn, 6) }}>
                Priced per resource, not per seat
            </div>
        </div>
    );

    return (
        <>
            <Headline text={headline} at={0} accent={EMERALD} mark={["not", "seats."]} />
            <Body x={x} y={y} w={w}>
                {tall ? (
                    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                        {dials}
                        <div style={{ display: "grid", gridTemplateColumns: "1fr 1.25fr", gap: 14 }}>
                            {total}
                            {team}
                        </div>
                    </div>
                ) : (
                    <div style={{ display: "grid", gridTemplateColumns: "1.55fr 1fr", gap: 24, alignItems: "start" }}>
                        {dials}
                        <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
                            {total}
                            {team}
                        </div>
                    </div>
                )}
            </Body>
        </>
    );
};

/* ── scene 3: signin — Open CMS, signed in on the way ───────────────── */

const SignIn: React.FC = () => {
    const frame = useCurrentFrame();
    const headline = "One click into your CMS.";
    const { x, y, w, format } = useBodyFor(headline);
    const tall = format === "tall";
    const f = tall ? { chrome: 18, row: 22, title: 24, button: 24 } : { chrome: 16, row: 20, title: 22, button: 22 };

    const barAt = useCue({ line: "signin", word: "Owners", plus: -4 }) ?? 9999;
    const clickAt = useCue({ line: "signin", word: "click", plus: -2 }) ?? 9999;
    const tokenAt = useCue({ line: "signin", word: "console", plus: -4 }) ?? 9999;
    const landAt = useCue({ line: "signin", word: "land", plus: -4 }) ?? 9999;
    const signedAt = useCue({ line: "signin", word: "signed", plus: -4 }) ?? 9999;
    const noAt = useCue({ line: "signin", word: "No", plus: -4 }) ?? 9999;

    const barIn = ramp(frame, barAt, 14, ENTER);
    const cursor = ramp(frame, clickAt, 12, ENTER);
    /* One press: in on the cursor's arrival, out again, over a dozen frames. */
    const press = window_(frame, clickAt + 10, clickAt + 16, 4, 8);
    const tokenIn = ramp(frame, tokenAt, 14, ENTER);
    const cmsIn = ramp(frame, landAt, 16, ENTER);
    const signedIn = ramp(frame, signedAt, 12, ENTER);
    const noIn = ramp(frame, noAt, 14, ENTER);

    return (
        <>
            <Headline text={headline} at={0} accent={CYAN} mark={["One", "click"]} />
            <Body x={x} y={y} w={w}>
                {/* 1. The console's project bar */}
                <div
                    style={{
                        borderRadius: FRAME.radius,
                        background: SURFACE.sheet,
                        border: `1px solid ${SURFACE.hairlineStrong}`,
                        padding: tall ? "14px 18px" : "16px 24px",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 16,
                        ...arrive(barIn, 10),
                    }}
                >
                    <div>
                        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                            <span style={{ width: 6, height: 6, borderRadius: 99, background: EMERALD, flexShrink: 0 }} />
                            <span style={{ fontFamily: FONT.mono, fontWeight: 600, fontSize: f.title, color: INK.high }}>acme / shop</span>
                        </div>
                        <div style={{ fontFamily: FONT.mono, fontSize: f.chrome, color: INK.muted, marginTop: 4 }}>app.corabase.dev</div>
                    </div>

                    <div style={{ position: "relative" }}>
                        <div
                            style={{
                                fontFamily: FONT.body,
                                fontWeight: 600,
                                fontSize: f.button,
                                color: "#FFFFFF",
                                background: tint(press, PRIMARY, PRIMARY_LIGHT),
                                padding: tall ? "10px 20px" : "11px 24px",
                                borderRadius: RADIUS.lg,
                                transform: press > 0 ? `scale(${1 - 0.04 * press})` : undefined,
                                whiteSpace: "nowrap",
                            }}
                        >
                            Open CMS
                        </div>
                        <div
                            style={{
                                position: "absolute",
                                right: -10,
                                bottom: -14,
                                opacity: cursor,
                                transform: `translate(${(1 - cursor) * 28}px, ${(1 - cursor) * 22}px)`,
                            }}
                        >
                            <CursorIcon size={tall ? 30 : 26} />
                        </div>
                    </div>
                </div>

                {/* 2. The one-minute sign-in token the console asks for */}
                <div style={{ display: "flex", justifyContent: "center", margin: tall ? "14px 0" : "16px 0", ...arrive(tokenIn, 8) }}>
                    <div
                        style={{
                            display: "flex",
                            alignItems: "center",
                            gap: 12,
                            padding: tall ? "9px 18px" : "9px 22px",
                            borderRadius: 99,
                            background: SURFACE.well,
                            border: `1px solid ${SURFACE.hairlineStrong}`,
                        }}
                    >
                        <KeyTokenIcon color={CYAN} size={tall ? 22 : 20} />
                        <span style={{ fontFamily: FONT.mono, fontSize: f.row, color: CYAN, whiteSpace: "nowrap" }}>one-minute, single-use sign-in token</span>
                    </div>
                </div>

                {/* 3. The project's own CMS, signed in */}
                <div
                    style={{
                        borderRadius: FRAME.radius,
                        background: SURFACE.sheet,
                        border: `1px solid ${SURFACE.hairlineStrong}`,
                        overflow: "hidden",
                        ...arrive(cmsIn, 14),
                    }}
                >
                    <div
                        style={{
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 12,
                            padding: tall ? "11px 18px" : "12px 22px",
                            background: SURFACE.well,
                            borderBottom: `1px solid ${SURFACE.hairline}`,
                        }}
                    >
                        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                            <span style={{ width: 6, height: 6, borderRadius: 99, background: EMERALD, flexShrink: 0 }} />
                            <span style={{ fontFamily: FONT.mono, fontSize: f.chrome, color: INK.copy, whiteSpace: "nowrap" }}>shop.corabase.net/admin</span>
                        </div>
                        <div
                            style={{
                                display: "flex",
                                alignItems: "center",
                                gap: 8,
                                padding: "4px 12px",
                                borderRadius: 99,
                                border: `1px solid rgba(52,211,153,0.45)`,
                                fontFamily: FONT.mono,
                                fontWeight: 600,
                                fontSize: f.row,
                                color: EMERALD,
                                whiteSpace: "nowrap",
                                ...arrive(signedIn, 6),
                            }}
                        >
                            ✓ signed in · owner
                        </div>
                    </div>

                    <div style={{ display: "grid", gridTemplateColumns: tall ? "1fr" : "220px 1fr" }}>
                        {!tall && (
                            <div style={{ padding: "14px 16px", borderRight: `1px solid ${SURFACE.hairline}`, display: "flex", flexDirection: "column", gap: 6 }}>
                                {["Orders", "Customers", "Products"].map((item, idx) => (
                                    <div
                                        key={item}
                                        style={{
                                            padding: "7px 12px",
                                            borderRadius: RADIUS.md,
                                            background: idx === 0 ? "rgba(255,255,255,0.07)" : "transparent",
                                            color: idx === 0 ? INK.high : INK.copy,
                                            fontFamily: FONT.body,
                                            fontWeight: idx === 0 ? 600 : 400,
                                            fontSize: f.row,
                                        }}
                                    >
                                        {item}
                                    </div>
                                ))}
                            </div>
                        )}

                        <div style={{ padding: tall ? "14px 18px" : "16px 22px", display: "flex", flexDirection: "column", gap: tall ? 12 : 14 }}>
                            <div style={{ fontFamily: FONT.body, fontWeight: 600, fontSize: f.title, color: INK.high }}>Orders</div>
                            {[
                                ["ord_9412", "paid"],
                                ["ord_9411", "shipped"],
                            ].map(([id, status]) => (
                                <div key={id} style={{ display: "flex", justifyContent: "space-between", fontFamily: FONT.mono, fontSize: f.row, color: INK.copy }}>
                                    <span>{id}</span>
                                    <span>{status}</span>
                                </div>
                            ))}

                            <div
                                style={{
                                    display: "flex",
                                    alignItems: "center",
                                    gap: 12,
                                    padding: tall ? "10px 14px" : "10px 16px",
                                    borderRadius: RADIUS.lg,
                                    background: "rgba(52,211,153,0.10)",
                                    border: `1px solid rgba(52,211,153,0.42)`,
                                    ...arrive(noIn, 8),
                                }}
                            >
                                <span style={{ fontFamily: FONT.body, fontWeight: 600, fontSize: f.row, color: EMERALD, whiteSpace: "nowrap" }}>No bootstrap password</span>
                                {!tall && (
                                    <span style={{ fontFamily: FONT.mono, fontSize: f.row - 2, color: INK.copy, whiteSpace: "nowrap" }}>no CORABASE_ADMIN_PASSWORD to set</span>
                                )}
                            </div>
                        </div>
                    </div>
                </div>
            </Body>
        </>
    );
};

/* ── scene 4: region — the cross-boundary warning, before saving ─────── */

/** The public-internet link, M24 44 Q120 -12 216 44, as dashes: drawn one by
 *  one as the link is said. (A clipPath would be duplicated by Body's frozen
 *  sizing copy, and the hidden copy's id wins.) */
const ARC_DASHES: readonly string[] = (() => {
    const at = (t: number) => {
        const u = 1 - t;
        return { x: u * u * 24 + 2 * u * t * 120 + t * t * 216, y: u * u * 44 + 2 * u * t * -12 + t * t * 44 };
    };
    const n = 16;
    return Array.from({ length: n }, (_, i) => {
        const a = at(i / n);
        const b = at((i + 0.55) / n);
        return `M${a.x.toFixed(1)} ${a.y.toFixed(1)} L${b.x.toFixed(1)} ${b.y.toFixed(1)}`;
    });
})();

const Region: React.FC = () => {
    const frame = useCurrentFrame();
    const headline = "Warned before you save.";
    const { x, y, w, format } = useBodyFor(headline);
    const tall = format === "tall";
    const f = tall ? { chrome: 18, place: 26, quote: 22, title: 22 } : { chrome: 16, place: 26, quote: 22, title: 20 };

    const startAt = useCue({ line: "region", word: "Put", plus: -4 }) ?? 9999;
    const germanyAt = useCue({ line: "region", word: "Germany", plus: -4 }) ?? 9999;
    const belgiumAt = useCue({ line: "region", word: "Belgium", plus: -4 }) ?? 9999;
    const warnAt = useCue({ line: "region", word: "warns", plus: -4 }) ?? 9999;
    const slowerAt = useCue({ line: "region", word: "slower", plus: -4 }) ?? 9999;
    const egressAt = useCue({ line: "region", word: "egress", plus: -4 }) ?? 9999;

    const cardIn = ramp(frame, startAt, 14, ENTER);
    const appIn = ramp(frame, germanyAt, 14, ENTER);
    const dbIn = ramp(frame, belgiumAt, 14, ENTER);
    /* The link draws from the app to the database as Belgium is said. */
    const arc = ramp(frame, belgiumAt + 4, 18, SHIFT);
    const warnIn = ramp(frame, warnAt, 14, ENTER);
    const slow = ramp(frame, slowerAt, 12, ENTER);
    const egress = ramp(frame, egressAt, 12, ENTER);

    const mark = (t: number, children: React.ReactNode) => (
        <span
            style={{
                color: tint(t, INK.high, AMBER),
                background: tint(t, "rgba(245,158,11,0)", "rgba(245,158,11,0.16)"),
                borderRadius: 4,
                padding: "0 3px",
            }}
        >
            {children}
        </span>
    );

    const node = (t: number, color: string, icon: React.ReactNode, eyebrow: string, place: string) => (
        <div style={{ padding: tall ? "14px 16px" : "16px 20px", borderRadius: RADIUS.lg, background: SURFACE.well, border: `1px solid ${color}77`, ...arrive(t, 8) }}>
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                {icon}
                <Eyebrow size={f.chrome} color={color}>
                    {eyebrow}
                </Eyebrow>
            </div>
            <div style={{ fontFamily: FONT.body, fontWeight: 600, fontSize: f.place, color: INK.high, marginTop: 8 }}>{place}</div>
        </div>
    );

    return (
        <>
            <Headline text={headline} at={0} accent={AMBER} mark={["Warned"]} />
            <Body x={x} y={y} w={w}>
                {/* 1. The placement: app in Falkenstein, an external Postgres in Belgium */}
                <div
                    style={{
                        borderRadius: FRAME.radius,
                        border: `1px solid ${SURFACE.hairlineStrong}`,
                        background: SURFACE.sheet,
                        padding: tall ? "16px 18px" : "20px 28px",
                        ...arrive(cardIn, 10),
                    }}
                >
                    <div style={{ marginBottom: tall ? 12 : 14 }}>
                        <Eyebrow size={f.chrome}>PLACEMENT</Eyebrow>
                    </div>
                    <div style={{ display: "grid", gridTemplateColumns: tall ? "1fr 190px 1fr" : "1fr 260px 1fr", alignItems: "center", gap: tall ? 8 : 16 }}>
                        {node(appIn, PRIMARY_LIGHT, <GlobeNodeIcon color={PRIMARY_LIGHT} size={tall ? 22 : 20} />, "APP · HETZNER", "Falkenstein")}

                        <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 4 }}>
                            <svg width={tall ? 180 : 240} height={60} viewBox="0 0 240 60" fill="none" style={{ overflow: "visible" }}>
                                {ARC_DASHES.map((d, i) =>
                                    i < arc * ARC_DASHES.length ? <path key={i} d={d} stroke={AMBER} strokeWidth="2.4" strokeLinecap="round" fill="none" /> : null,
                                )}
                                <circle cx="24" cy="44" r="4.5" fill={PRIMARY_LIGHT} opacity={appIn} />
                                <circle cx="216" cy="44" r="4.5" fill={AMBER} opacity={dbIn} />
                            </svg>
                            <span style={{ fontFamily: FONT.mono, fontWeight: 600, fontSize: f.chrome, color: AMBER, whiteSpace: "nowrap", opacity: arc }}>PUBLIC INTERNET</span>
                        </div>

                        {node(dbIn, AMBER, <DatabaseIcon color={AMBER} size={tall ? 22 : 20} />, "EXTERNAL DB", "Belgium")}
                    </div>
                </div>

                {/* 2. The warning, as the form shows it (saas/OFFERING.md, crossBoundaryWarning) */}
                <div
                    style={{
                        marginTop: tall ? 16 : 20,
                        borderRadius: FRAME.radius,
                        background: "rgba(38, 26, 8, 0.94)",
                        border: `2px solid ${AMBER}`,
                        padding: tall ? "16px 20px" : "20px 26px",
                        ...arrive(warnIn, 12),
                    }}
                >
                    <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                        <WarningTriangleIcon color={AMBER} size={tall ? 26 : 24} />
                        <span style={{ fontFamily: FONT.body, fontWeight: 600, fontSize: f.title, color: AMBER }}>Before you save</span>
                    </div>
                    <div style={{ marginTop: 10, fontFamily: FONT.body, fontSize: f.quote, lineHeight: 1.45, color: INK.high }}>
                        &ldquo;Your app is in Falkenstein and your database is in Belgium. Every query will cross the public internet instead of staying
                        inside one cluster: expect {mark(slow, "tens of milliseconds per round trip")} rather than under one, {mark(egress, "egress billed on both sides")}
                        &hellip;&rdquo;
                    </div>
                </div>
            </Body>
        </>
    );
};

/* ── scene 5: leave — the same MIT image, a dump and docker compose ──── */

/** A command typed a character at a time, without a blinking cursor. */
const Typed: React.FC<{ command: string; at: number; size: number }> = ({ command, at, size }) => {
    const frame = useCurrentFrame();
    if (frame < at) return null;
    const n = Math.round(ramp(frame, at, command.length * 0.55, (t) => t) * command.length);
    return (
        <div style={{ fontFamily: FONT.mono, fontSize: size, lineHeight: 1.6, color: INK.high, whiteSpace: "pre" }}>
            <span style={{ color: EMERALD, marginRight: size * 0.6 }}>$</span>
            {command.slice(0, n)}
        </div>
    );
};

const Leave: React.FC = () => {
    const frame = useCurrentFrame();
    const headline = "Same image. Leave anytime.";
    const { x, y, w, format } = useBodyFor(headline);
    const tall = format === "tall";
    const f = tall ? { chrome: 18, code: 22, place: 24 } : { chrome: 16, code: 20, place: 24 };

    const cloudAt = useCue({ line: "close", word: "Cloud", plus: -4 }) ?? 9999;
    const mitAt = useCue({ line: "close", word: "MIT", plus: -4 }) ?? 9999;
    const pullAt = useCue({ line: "close", word: "pull", plus: -4 }) ?? 9999;
    const dumpAt = useCue({ line: "close", word: "database", plus: -4 }) ?? 9999;
    const composeAt = useCue({ line: "close", word: "docker", plus: -4 }) ?? 9999;

    const cloudIn = ramp(frame, cloudAt, 14, ENTER);
    const mitIn = ramp(frame, mitAt, 12, ENTER);
    const pullIn = ramp(frame, pullAt, 14, ENTER);
    const termIn = ramp(frame, dumpAt, 12, ENTER);
    const dumpCmd = "cora cloud db backup download <filename>";
    const dumpOut = ramp(frame, dumpAt + Math.round(dumpCmd.length * 0.55) + 2, 8, ENTER);
    const composeIn = ramp(frame, composeAt, 14, ENTER);

    const host = (t: number, color: string, eyebrow: string, place: string) => (
        <div
            style={{
                padding: tall ? "14px 16px" : "18px 22px",
                borderRadius: FRAME.radius,
                background: SURFACE.sheet,
                border: `1px solid ${color}77`,
                display: "flex",
                flexDirection: "column",
                gap: 10,
                ...arrive(t, 10),
            }}
        >
            <Eyebrow size={f.chrome} color={color}>
                {eyebrow}
            </Eyebrow>
            <div style={{ fontFamily: FONT.body, fontWeight: 600, fontSize: f.place, color: INK.high }}>{place}</div>
            <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", ...arrive(mitIn, 6) }}>
                <span
                    style={{
                        fontFamily: FONT.mono,
                        fontSize: f.code,
                        color: INK.high,
                        padding: "4px 10px",
                        borderRadius: RADIUS.md,
                        background: SURFACE.well,
                        border: `1px solid ${SURFACE.hairlineStrong}`,
                        whiteSpace: "nowrap",
                    }}
                >
                    same image
                </span>
                <span style={{ fontFamily: FONT.mono, fontWeight: 600, fontSize: f.code, color: EMERALD }}>MIT</span>
            </div>
        </div>
    );

    const terminal = (
        <div style={{ borderRadius: FRAME.radius, border: `1px solid ${SURFACE.hairlineStrong}`, background: SURFACE.well, overflow: "hidden", ...arrive(termIn, 12) }}>
            <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "10px 18px", background: SURFACE.sheet, borderBottom: `1px solid ${SURFACE.hairline}` }}>
                <span style={{ width: 6, height: 6, borderRadius: 99, background: EMERALD }} />
                <Eyebrow size={f.chrome} color={INK.copy}>
                    TERMINAL
                </Eyebrow>
            </div>
            <div style={{ padding: tall ? "14px 18px" : "16px 22px" }}>
                <Typed command={dumpCmd} at={dumpAt} size={f.code} />
                <div style={{ fontFamily: FONT.mono, fontSize: f.code, lineHeight: 1.6, color: INK.copy, opacity: dumpOut }}>
                    {"  "}Short-lived signed URL — fetch it with curl/wget.
                </div>
                <Typed command="docker compose up -d" at={composeAt} size={f.code} />
            </div>
        </div>
    );

    const compose = (
        <div style={{ borderRadius: FRAME.radius, border: `1px solid ${SURFACE.hairlineStrong}`, background: SURFACE.well, overflow: "hidden", ...arrive(composeIn, 12) }}>
            <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "10px 18px", background: SURFACE.sheet, borderBottom: `1px solid ${SURFACE.hairline}` }}>
                <span style={{ width: 6, height: 6, borderRadius: 99, background: CYAN }} />
                <Eyebrow size={f.chrome} color={INK.copy}>
                    docker-compose.yml
                </Eyebrow>
            </div>
            <div style={{ padding: tall ? "14px 18px" : "16px 22px", fontFamily: FONT.mono, fontSize: f.code, lineHeight: 1.6, whiteSpace: "pre" }}>
                {/* The template's own two services. The image is not named: its
                    registry name is still the old one. */}
                <div style={{ color: INK.copy }}>services:</div>
                <div style={{ color: INK.high }}>{"  db:"}</div>
                <div style={{ color: CYAN }}>{"  api:"}</div>
            </div>
        </div>
    );

    return (
        <>
            <Headline text={headline} at={0} accent={EMERALD} mark={["Leave", "anytime."]} />
            <Body x={x} y={y} w={w}>
                <div style={{ display: "grid", gridTemplateColumns: "1fr auto 1fr", alignItems: "center", gap: tall ? 12 : 20 }}>
                    {host(cloudIn, EMERALD, "CORABASE CLOUD", "Runs it for you")}
                    <span style={{ fontFamily: FONT.mono, fontSize: tall ? 30 : 32, color: INK.muted, opacity: pullIn }}>=</span>
                    {host(pullIn, CYAN, "YOUR SERVER", "You pull it")}
                </div>
                <div
                    style={{
                        marginTop: tall ? 16 : 22,
                        display: "grid",
                        gridTemplateColumns: tall ? "1fr" : "1.7fr 1fr",
                        gap: tall ? 16 : 22,
                        alignItems: "stretch",
                    }}
                >
                    {terminal}
                    {compose}
                </div>
            </Body>
        </>
    );
};

const Close: React.FC = () => null;

export const HONEST_CLOUD: FilmSpec = checkFilm({
    id: "honest-cloud",
    number: 10,
    title: "Billed for physics",
    accent: CORAL,
    backdrop: "neat",
    palette: "tide",
    endCommand: null,
    script: SCRIPT,
    toCorner: { line: "hook", end: true, plus: 2 },
    /* The close's first sentence (the exit) is shown, with the presenter in the
       corner; the presenter grows back and the end card lands on the second,
       "It's in private beta", so corabase.dev rises as it is said. */
    close: { line: "close", word: "It's", plus: -2 },
    scenes: [
        { id: "physics", at: { line: "hook", end: true, plus: 12 }, render: Physics, roll: 0.22 },
        { id: "dials", at: { line: "dials", plus: 2 }, render: Dials, roll: 0.48 },
        { id: "signin", at: { line: "signin", plus: 2 }, render: SignIn, roll: 0.72 },
        { id: "region", at: { line: "region", plus: 2 }, render: Region, roll: 0.34, bright: true },
        { id: "leave", at: { line: "close", plus: 2 }, render: Leave, roll: 0.6 },
        { id: "close", at: { line: "close", word: "It's", plus: 24 }, render: Close, roll: 0.5 },
    ],
});
