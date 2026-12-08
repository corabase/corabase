#!/usr/bin/env node
/**
 * The logo sting's sound: `public/sting/sting.wav`.
 *
 *   node scripts/compose-sting.mjs
 *
 * Four events, each on a frame of src/sting/Sting.tsx (STING_CUES, 30 fps):
 *   rise    a band-passed noise whoosh that climbs into the hit, left to right
 *   hit     the mark lands: a falling sub, a low thump and a click
 *   chime   the wordmark slides out: a bell chord (E5 B5 E6) and a little air
 *   out     the lockup leaves and the ribbon comes up to full colour: a
 *           whoosh climbing into a soft swell, then an airy wash under the
 *           travel that is gone by black
 *   exit    the ribbon is thrown out of frame to the right: a whoosh that
 *           follows it left to right and stops dead on black, leaving only
 *           the room's tail over the empty frame
 *
 * Synthesis only, on the launch music's engine (scripts/launch-music); nothing
 * is sampled and every noise source is seeded, so it renders the same bytes
 * every time. It prints its loudness and peak, as the launch tracks do.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Biquad, Sine, SR, TAU, fdnReverb, hz, limit, loudness, noise, normalise, resetSeeds, toDb, wav } from "./launch-music/engine.mjs";
import { STING_CUES, STING_FPS, STING_FRAMES } from "../src/sting/cues.ts";

const here = dirname(fileURLToPath(import.meta.url));
const OUT = join(here, "..", "public", "sting");

const sec = (frame) => frame / STING_FPS;
const SECONDS = sec(STING_FRAMES);
const N = Math.round(SECONDS * SR);

resetSeeds();
const dryL = new Float32Array(N);
const dryR = new Float32Array(N);
/* What goes to the reverb: the hit and the chime, not the whooshes. */
const sendL = new Float32Array(N);
const sendR = new Float32Array(N);

/** Equal-power pan, -1 left … 1 right. */
const pan = (p) => [Math.cos(((p + 1) * Math.PI) / 4), Math.sin(((p + 1) * Math.PI) / 4)];

function put(i, v, p = 0, send = 0) {
    if (i < 0 || i >= N) return;
    const [l, r] = pan(p);
    dryL[i] += v * l;
    dryR[i] += v * r;
    sendL[i] += v * l * send;
    sendR[i] += v * r * send;
}

/* ── rise: noise through a band-pass that climbs 250 Hz → 5 kHz ─────── */
{
    const start = sec(STING_CUES.rise);
    const end = sec(STING_CUES.hit);
    const len = end - start;
    const src = noise();
    const body = noise();
    const bp = new Biquad("bp", 250, 1.4);
    const lp = new Biquad("lp", 400);
    const i0 = Math.round(start * SR);
    const n = Math.round(len * SR);
    for (let k = 0; k < n; k++) {
        const x = k / n;
        bp.set(250 * (5000 / 250) ** (x ** 1.4), 1.4);
        lp.set(300 + 1500 * x);
        const env = x ** 2.2;
        const v = bp.run(src()) * 1.6 + lp.run(body()) * 0.35;
        put(i0 + k, v * env * 0.9, -0.7 + 1.4 * x);
    }
}

/* ── hit: a sub that falls 130 → 42 Hz, a thump and a click ─────────── */
{
    const i0 = Math.round(sec(STING_CUES.hit) * SR);
    const sub = new Sine();
    const thumpSrc = noise();
    const clickSrc = noise();
    const thump = new Biquad("lp", 900);
    const click = new Biquad("hp", 3200);
    const n = Math.round(1.4 * SR);
    for (let k = 0; k < n; k++) {
        const t = k / SR;
        const s = sub.next(42 + 88 * Math.exp(-t * 9)) * Math.exp(-t * 4.2) * Math.min(1, t / 0.002);
        const th = thump.run(thumpSrc()) * Math.exp(-t * 38);
        const cl = click.run(clickSrc()) * Math.exp(-t * 140);
        put(i0 + k, s * 1.0 + th * 0.9 + cl * 0.5, 0, 0.25);
    }
}

/* ── chime: a bell chord, each note with inharmonic partials ────────── */
{
    const i0 = Math.round(sec(STING_CUES.chime) * SR);
    const notes = [
        { midi: 76, amp: 0.5, pan: -0.25, at: 0 },
        { midi: 83, amp: 0.38, pan: 0.25, at: 0.035 },
        { midi: 88, amp: 0.3, pan: 0, at: 0.07 },
    ];
    /* Ratio, relative level, decay per second: a struck bar, roughly. */
    const PARTIALS = [
        [1, 1, 2.2],
        [2.76, 0.42, 4.5],
        [5.4, 0.2, 8],
        [8.93, 0.09, 13],
    ];
    const n = Math.round(1.8 * SR);
    for (const note of notes) {
        const f0 = hz(note.midi);
        const j0 = i0 + Math.round(note.at * SR);
        const phases = PARTIALS.map(() => 0);
        for (let k = 0; k < n; k++) {
            const t = k / SR;
            let v = 0;
            PARTIALS.forEach(([ratio, level, decay], p) => {
                phases[p] += (f0 * ratio) / SR;
                v += Math.sin(TAU * phases[p]) * level * Math.exp(-t * decay);
            });
            put(j0 + k, v * note.amp * Math.min(1, t / 0.003) * 0.55, note.pan, 0.45);
        }
    }
    /* Air on top: a breath of high noise as the word arrives. */
    const air = noise();
    const hp = new Biquad("hp", 7000);
    const m = Math.round(0.35 * SR);
    for (let k = 0; k < m; k++) {
        const t = k / SR;
        put(i0 + k, hp.run(air()) * Math.min(1, t / 0.02) * Math.exp(-t * 12) * 0.22, 0.3, 0.3);
    }
}

/* ── out: a whoosh climbing 300 Hz → 4.5 kHz, right to left, into a swell ─ */
{
    const start = sec(STING_CUES.out);
    const len = sec(STING_CUES.full) - start;
    const src = noise();
    const bp = new Biquad("bp", 300, 1.3);
    const i0 = Math.round(start * SR);
    const n = Math.round(len * SR);
    for (let k = 0; k < n; k++) {
        const x = k / n;
        bp.set(300 * (4500 / 300) ** (x ** 1.3), 1.3);
        put(i0 + k, bp.run(src()) * x ** 2 * 1.1, 0.6 - 1.2 * x);
    }
    /* The swell: a lighter cousin of the hit, a sub and a low thump. */
    const j0 = Math.round(sec(STING_CUES.full) * SR);
    const sub = new Sine();
    const thumpSrc = noise();
    const thump = new Biquad("lp", 600);
    const m = Math.round(1.0 * SR);
    for (let k = 0; k < m; k++) {
        const t = k / SR;
        const v = sub.next(45 + 40 * Math.exp(-t * 7)) * Math.exp(-t * 3.5) * Math.min(1, t / 0.004) * 0.7 + thump.run(thumpSrc()) * Math.exp(-t * 24) * 0.5;
        put(j0 + k, v, 0, 0.3);
    }
    /* The wash under the travel: band-passed air, drifting, gone by black. */
    const air = noise();
    const wash = new Biquad("bp", 2400, 0.8);
    const w = Math.round(sec(STING_CUES.black) * SR) - j0;
    for (let k = 0; k < w; k++) {
        const x = k / w;
        wash.set(2400 - 1200 * x, 0.8);
        put(j0 + k, wash.run(air()) * (1 - x) ** 1.5 * 0.45, -0.4 + 0.3 * Math.sin(x * 3), 0.2);
    }
}

/* ── exit: a whoosh after the ribbon, left to right, cut on black ──── */
{
    const start = sec(STING_CUES.exit);
    const len = sec(STING_CUES.black) - start;
    const src = noise();
    const body = noise();
    const bp = new Biquad("bp", 600, 1.2);
    const lp = new Biquad("lp", 300);
    const i0 = Math.round(start * SR);
    const n = Math.round(len * SR);
    for (let k = 0; k < n; k++) {
        const x = k / n;
        bp.set(600 * (6000 / 600) ** (x ** 1.6), 1.2);
        /* It builds with the camera's acceleration and is cut in the last
           4 ms, so it stops on the black frame without a click. */
        const cut = Math.min(1, (n - k) / (0.004 * SR));
        const v = (bp.run(src()) * 1.0 + lp.run(body()) * 0.5) * x ** 2.2 * cut;
        put(i0 + k, v, -0.7 + 1.4 * x, 0.25);
    }
}

/* ── mix: a short room on the hit and chime, then loudness and a limit ─ */
const wet = fdnReverb(sendL, sendR, { rt60: 1.6, damp: 0.45, predelay: 0.012, size: 0.8 });
const L = new Float32Array(N);
const R = new Float32Array(N);
for (let i = 0; i < N; i++) {
    L[i] = dryL[i] + wet.L[i] * 0.6;
    R[i] = dryR[i] + wet.R[i] * 0.6;
}
/* The last 120 ms fade, so the file never ends on a click. */
const fade = Math.round(0.12 * SR);
for (let k = 0; k < fade; k++) {
    const g = 1 - k / fade;
    L[N - fade + k] *= g;
    R[N - fade + k] *= g;
}
normalise(L, R, -14);
limit(L, R, { ceiling: -1 });

let peak = 0;
for (let i = 0; i < N; i++) peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
mkdirSync(OUT, { recursive: true });
writeFileSync(join(OUT, "sting.wav"), wav(L, R));
console.log(`sting      ${loudness(L, R).toFixed(1)} LUFS  peak ${toDb(peak).toFixed(1)} dBFS  ${SECONDS.toFixed(2)}s → public/sting/sting.wav`);
