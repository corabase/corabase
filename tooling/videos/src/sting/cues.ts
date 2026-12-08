/**
 * The logo sting's timeline, in frames at 30 fps. The picture
 * (src/sting/Sting.tsx) and the sound (scripts/compose-sting.mjs) both read
 * these, so a hit cannot drift off its frame: change a cue, then run
 * `pnpm sting` to compose the sound again and render.
 */
export const STING_FPS = 30;

export const STING_CUES = {
    /** The ribbon rushes in; the whoosh starts to climb. */
    rise: 0,
    /** The ribbon has pulled back to its corner and the mark lands. */
    hit: 14,
    /** The wordmark slides out from behind the mark. */
    chime: 24,
    /** The lockup leaves; the ribbon starts up to full colour. */
    out: 52,
    /** The ribbon is at full colour. The camera keeps travelling into the
     *  closing framing until the last frame, still moving when it ends. */
    full: 64,
} as const;

export const STING_FRAMES = 80;
