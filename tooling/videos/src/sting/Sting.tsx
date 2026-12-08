import React, { useLayoutEffect, useRef, useState } from "react";
import { AbsoluteFill, Audio, continueRender, delayRender, interpolate, staticFile, useCurrentFrame, useVideoConfig } from "remotion";
import { ENTER, pop, ramp, SHIFT, SPRING } from "../components/motion";
import { LOGO_FACETS, LOGO_VIEW_BOX } from "../data/logo";
import { NeatCanvas } from "../gradient/NeatCanvas";
import { HERO_TONES, RIBBON_PALETTES } from "../data/neat-config";
import { FONT, GROUND, INK } from "../theme";
import { STING_CUES as CUE, STING_FRAMES } from "./cues";

/** The closing framing: close in on the ribbon, so its facets are big. */
const END = { zoom: 10.5, rz: -0.5, y: -1 };

/**
 * THE LOGO STING — a 2.7-second opener to put in front of a film.
 *
 *   rise    the ribbon rushes across the whole frame, fast
 *   hit     it pulls back to its corner, and the mark lands on clear ground
 *           with a ring going out from it and the frame kicking once
 *   chime   the wordmark slides out from behind the mark into the lockup
 *   out     the lockup and the corner ribbon leave together; the ribbon
 *           comes back big and dim over the whole frame, unmasked, drifts,
 *           and fades to black: the last frame is all black
 *
 * The brand book's rules for the logo (docs/design/BRAND.md §2) hold:
 * the mark moves only as a whole — scale and opacity, never its facets,
 * never rotated or skewed — has no glow or container, and sits on ground,
 * not on the ribbon. The lockup is mark then wordmark on one line, the gap
 * half the mark's width; the wordmark is "Corabase", Instrument Sans 600,
 * −0.02em, in the strongest ink.
 *
 * The ribbon is the home page's: the `origin` palette in the `lit`
 * register, settling on the home hero's camera (website NeatBackground,
 * homePose).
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
    const SLOW = 1.2;
    const HOLD = 5;
    let t = 0;
    for (let f = 0; f < frame; f++) {
        const settle = ramp(f, CUE.rise, CUE.hit - CUE.rise + 6, SHIFT);
        const back = ramp(f, CUE.out, CUE.full - CUE.out, SHIFT);
        const rest = ramp(f, CUE.full, 10, SHIFT);
        const speed = FAST + (SLOW - FAST) * settle + (FAST - SLOW) * back + (HOLD - FAST) * rest;
        t += speed / fps;
    }
    return 3 + t;
}

/** A radial mask held to the top-right corner, whose reach shrinks from
 *  covering the frame (r = 3) to the film's corner (r = 1). */
const cornerMask = (r: number) =>
    `radial-gradient(${52 * r}% ${58 * r}% at 100% 0%, #000 0%, #000 ${22 * r}%, rgb(0 0 0 / 0.45) ${52 * r}%, transparent ${82 * r}%)`;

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

    /* ── the ribbon: rushes in close and turned, pulls back to the hero's
       camera and retreats to its corner before the mark lands, so the mark
       sits on ground. On the way out it flares in the corner only. ── */
    const rushIn = ramp(frame, CUE.rise, 6);
    const pullBack = ramp(frame, CUE.rise, CUE.hit - CUE.rise, SHIFT);
    const retreat = ramp(frame, CUE.hit - 9, 9, SHIFT);
    /* Out: the corner ribbon leaves with the lockup. Behind black, the camera
       cuts to a big close framing and the mask comes off; the ribbon fades
       back in dim over the whole frame, drifts, and fades to black. */
    const away = ramp(frame, CUE.out, CUE.full - CUE.out, SHIFT);
    const big = frame >= CUE.full;
    const DIM = 0.4;
    const swell = ramp(frame, CUE.full, 8, SHIFT);
    const dark = ramp(frame, CUE.dark, STING_FRAMES - 1 - CUE.dark, SHIFT);
    const exposure = big
        ? DIM * swell * (1 - dark)
        : rushIn * (1 - 0.5 * retreat) * (1 - away);
    const reach = 3 - 2 * retreat;
    /* The home page's hero camera (website NeatBackground homePose, lit). */
    const HOME_Y = -10.6;
    const drift = big ? (frame - CUE.full) / (STING_FRAMES - CUE.full) : 0;
    const camera = big
        ? { cameraZoom: END.zoom + 0.6 * drift, cameraRotationZ: END.rz - 0.08 * drift, cameraY: END.y }
        : {
              cameraZoom: 5.5 - 3.2 * pullBack,
              cameraRotationZ: 1.1 * (1 - pullBack),
              cameraY: 6 + (HOME_Y - 6) * pullBack,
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
                {exposure > 0 && (
                    <NeatCanvas
                        framing="hero"
                        tone={{ colorBrightness: HERO_TONES.lit.colorBrightness, colorSaturation: HERO_TONES.lit.colorSaturation }}
                        opacity={HERO_TONES.lit.opacity * exposure}
                        colors={RIBBON_PALETTES.origin}
                        time={ribbonTime(frame, fps)}
                        camera={camera}
                        style={big ? undefined : { WebkitMaskImage: cornerMask(reach), maskImage: cornerMask(reach) }}
                    />
                )}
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
