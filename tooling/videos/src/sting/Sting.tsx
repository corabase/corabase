import React, { useLayoutEffect, useRef, useState } from "react";
import { AbsoluteFill, Audio, continueRender, delayRender, Easing, interpolate, staticFile, useCurrentFrame, useVideoConfig } from "remotion";
import { ENTER, pop, ramp, SHIFT, SPRING } from "../components/motion";
import { LOGO_FACETS, LOGO_VIEW_BOX } from "../data/logo";
import { NeatCanvas } from "../gradient/NeatCanvas";
import { HERO_TONES, RIBBON_PALETTES } from "../data/neat-config";
import { FONT, GROUND, INK } from "../theme";
import { STING_CUES as CUE, STING_FRAMES } from "./cues";

/** The camera, at the three places it passes through. It ROLLS through both
 *  transitions (rz, radians) and keeps turning slowly while the logo holds
 *  (SPIN), so the ribbon is always rotating. Zoom is how close. yo is Neat's
 *  yOffset — what the site's scroll drives — which reshapes the ribbon's
 *  waves and flow, so the shape itself changes as it turns. */
const RUSH = { zoom: 3, rz: 0.9, x: 0, y: 0, yo: 0 };
const HOLD = { zoom: 4.5, rz: -0.1, x: 0, y: 3, yo: 110 };
const FRONT = { zoom: 7, rz: -1.2, x: 10, y: -1, yo: 250 };
/** Added to the camera over the exit, on a curve that starts at the
 *  travel's own pace and accelerates: the camera rolls back and slides, and
 *  the ribbon is thrown out to the right through its crisp side edge (not
 *  its soft end), so the film ends on black with nothing faded. */
const EXIT = { zoom: 0, rz: 0.4, x: -23, y: 0 };
/** The ribbon's exposure behind the logo, and at the front. */
const DIM = 0.22;
/** Roll added across the hold, so the ribbon never stops turning. */
const SPIN = -0.15;
/** yOffset added across the hold, so the shape keeps changing too. */
const DRIFT = 40;
const FULL = 1;

/**
 * THE LOGO STING — a 3.3-second opener to put in front of a film.
 *
 *   rise    the ribbon rushes across the whole frame, fast
 *   hit     it settles behind the logo, way bigger and dim, and the mark lands
 *           with a ring going out from it and the frame kicking once
 *   chime   the wordmark slides out from behind the mark into the lockup
 *   out     the lockup leaves and the same ribbon comes up to full colour,
 *           pushing toward the camera
 *   exit    the camera speeds up and throws the ribbon out of frame
 *   black   the frame is empty ground to the last frame — reached by the
 *           camera moving, never by a fade
 *
 * It is ONE ribbon on ONE continuous camera move from the first frame to the
 * last: no cut, no mask, no second shape. Every camera value and the
 * ribbon's exposure are smooth functions of the frame.
 *
 * The brand book's rules for the logo (docs/design/BRAND.md §2) hold:
 * the mark moves only as a whole — scale and opacity, never its facets,
 * never rotated or skewed — and has no glow or container. Behind it the
 * ribbon is held dim, so the lockup reads on it. The lockup is mark then wordmark on one line, the gap
 * half the mark's width; the wordmark is "Corabase", Instrument Sans 600,
 * −0.02em, in the strongest ink.
 *
 * The ribbon is the home page's: the `origin` palette in the `lit`
 * register (website NeatBackground).
 *
 * The sound (public/sting/sting.wav) is composed from the same cues by
 * scripts/compose-sting.mjs.
 */

/** The canonical mark, whole: one SVG, every facet as drawn. */
const StaticMark: React.FC<{ size: number }> = ({ size }) => (
    <svg width={size} height={size} viewBox={LOGO_VIEW_BOX} fill="none" xmlns="http://www.w3.org/2000/svg" style={{ display: "block" }}>
        {LOGO_FACETS.map((f, i) => (
            <path key={i} d={f.d} fill={f.fill} opacity={f.opacity} />
        ))}
    </svg>
);

/** The ribbon's clock runs fast while it rushes in, slow while the logo
 *  holds: the integral of a speed that eases from FAST to SLOW, so the
 *  motion never jumps. Neat's own speed is ~0.2, so FAST has to be large. */
function ribbonTime(frame: number, fps: number): number {
    const FAST = 30;
    const SLOW = 1.5;
    const END = 6;
    let t = 0;
    for (let f = 0; f < frame; f++) {
        const settle = ramp(f, CUE.rise, CUE.hit - CUE.rise + 6, SHIFT);
        const front = ramp(f, CUE.out, CUE.full - CUE.out, SHIFT);
        t += (FAST + (SLOW - FAST) * settle + (END - SLOW) * front) / fps;
    }
    return 3 + t;
}

export const Sting: React.FC = () => {
    const frame = useCurrentFrame();
    const { fps, width, height } = useVideoConfig();
    const tall = height > width;

    const MARK = tall ? 150 : 168;
    const WORD = tall ? 124 : 140;
    const GAP = MARK / 2;
    /* The word's own width, measured once the face has loaded, so the
       finished lockup is centred on the frame. */
    const probe = useRef<HTMLSpanElement>(null);
    const [WORD_BOX, setWordBox] = useState<number | null>(null);
    const [handle] = useState(() => delayRender("measure the wordmark"));
    useLayoutEffect(() => {
        let live = true;
        document.fonts.ready.then(() => {
            if (!live || !probe.current) return;
            setWordBox(probe.current.getBoundingClientRect().width);
            continueRender(handle);
        });
        return () => {
            live = false;
        };
    }, [handle]);

    /* ── the ribbon: one shape, one camera move. Full colour while it rushes
       in, dim and close behind the logo, full colour again at the front. ── */
    const rushIn = ramp(frame, CUE.rise, 6);
    const settle = ramp(frame, CUE.rise, CUE.hit - CUE.rise + 4, SHIFT);
    const dimDown = ramp(frame, CUE.hit - 5, 9, SHIFT);
    const front = ramp(frame, CUE.out, CUE.full - CUE.out, SHIFT);
    const exposure = rushIn * (FULL + (DIM - FULL) * dimDown + (FULL - DIM) * front);
    /* The camera's last move is slower than the colour's: it runs from the
       lockup leaving until the frame is black, on a curve that eases in and
       is still moving when the exit throws the ribbon out, so it never
       comes to a stop. */
    const travel = interpolate(frame, [CUE.out, CUE.black], [0, 1], {
        extrapolateLeft: "clamp",
        extrapolateRight: "clamp",
        easing: Easing.bezier(0.4, 0, 0.55, 0.75),
    });
    const thrown = interpolate(frame, [CUE.exit, CUE.black], [0, 1], {
        extrapolateLeft: "clamp",
        extrapolateRight: "clamp",
        easing: Easing.in(Easing.cubic),
    });
    const between = (a: number, b: number, c: number) => a + (b - a) * settle + (c - b) * travel;
    const camera = {
        cameraZoom: between(RUSH.zoom, HOLD.zoom, FRONT.zoom) + EXIT.zoom * thrown,
        cameraRotationZ: between(RUSH.rz, HOLD.rz, FRONT.rz) + SPIN * interpolate(frame, [CUE.hit, STING_FRAMES - 1], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp" }) + EXIT.rz * thrown,
        cameraX: between(RUSH.x, HOLD.x, FRONT.x) + EXIT.x * thrown,
        cameraY: between(RUSH.y, HOLD.y, FRONT.y) + EXIT.y * thrown,
        yOffset: between(RUSH.yo, HOLD.yo, FRONT.yo) + DRIFT * interpolate(frame, [CUE.hit, STING_FRAMES - 1], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp" }),
    };

    /* ── the hit: the mark lands, the ring goes out, the frame kicks ── */
    const land = pop(frame, fps, CUE.hit, SPRING.pop);
    const markScale = frame < CUE.hit ? 0 : 1.6 - 0.6 * land;
    const markOpacity = ramp(frame, CUE.hit, 4);
    const ring = ramp(frame, CUE.hit, 20, ENTER);
    const kick = frame >= CUE.hit && frame < CUE.hit + 6 ? Math.sin((frame - CUE.hit) * 2.4) * (1 - (frame - CUE.hit) / 6) * 7 : 0;
    const lift = interpolate(frame, [CUE.hit, CUE.hit + 1, CUE.hit + 7], [0, 0.06, 0], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });

    /* ── the chime: the wordmark slides out, which slides the mark left ── */
    const open = ramp(frame, CUE.chime, 18, ENTER);
    const word = ramp(frame, CUE.chime + 2, 18, ENTER);

    /* ── out ── */
    const leave = ramp(frame, CUE.out, 7, SHIFT);
    const lockupScale = 1 + 0.06 * leave;
    const lockupOpacity = 1 - leave;

    const wordStyle: React.CSSProperties = {
        whiteSpace: "nowrap",
        fontFamily: FONT.display,
        fontWeight: 600,
        fontSize: WORD,
        letterSpacing: "-0.02em",
        lineHeight: 1,
        color: INK.high,
    };

    return (
        <AbsoluteFill style={{ background: GROUND.base, overflow: "hidden" }}>
            <Audio src={staticFile("sting/sting.wav")} />
            <span ref={probe} style={{ ...wordStyle, position: "absolute", visibility: "hidden", left: -9999 }}>
                Corabase
            </span>
            <AbsoluteFill style={{ transform: kick ? `translateY(${kick}px)` : undefined }}>
                <NeatCanvas
                    framing="hero"
                    tone={{ colorBrightness: HERO_TONES.lit.colorBrightness, colorSaturation: HERO_TONES.lit.colorSaturation }}
                    opacity={HERO_TONES.lit.opacity * exposure}
                    colors={RIBBON_PALETTES.origin}
                    time={ribbonTime(frame, fps)}
                    camera={camera}
                />
                {lift > 0 && <AbsoluteFill style={{ background: "#fff", opacity: lift }} />}

                {/* The ring: on the ground, going out from the mark's centre. */}
                {frame >= CUE.hit && ring < 1 && (
                    <div
                        style={{
                            position: "absolute",
                            left: "50%",
                            top: "50%",
                            width: MARK * (1 + 3.2 * ring),
                            height: MARK * (1 + 3.2 * ring),
                            transform: "translate(-50%, -50%)",
                            borderRadius: "50%",
                            border: `${2 + 2 * (1 - ring)}px solid rgba(255,255,255,${0.5 * (1 - ring)})`,
                        }}
                    />
                )}

                <AbsoluteFill style={{ alignItems: "center", justifyContent: "center" }}>
                    <div
                        style={{
                            display: "flex",
                            alignItems: "center",
                            opacity: lockupOpacity,
                            transform: leave > 0 ? `scale(${lockupScale})` : undefined,
                        }}
                    >
                        <div style={{ opacity: markOpacity, transform: markScale !== 1 ? `scale(${markScale})` : undefined }}>
                            <StaticMark size={MARK} />
                        </div>
                        {/* The word's box grows from nothing, so the flex
                            centring carries the mark left into the lockup. */}
                        <div style={{ width: (GAP + (WORD_BOX ?? 0)) * open, overflow: "hidden", paddingBottom: "0.14em", marginBottom: "-0.14em" }}>
                            <div
                                style={{
                                    ...wordStyle,
                                    paddingLeft: GAP,
                                    opacity: word,
                                    transform: word < 1 ? `translateX(${-(1 - word) * 40}%)` : undefined,
                                }}
                            >
                                Corabase
                            </div>
                        </div>
                    </div>
                </AbsoluteFill>
            </AbsoluteFill>
        </AbsoluteFill>
    );
};
