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
    /** The lockup starts to leave; the ribbon turns back toward the frame. */
    out: 52,
    /** The ribbon fills the frame, and holds there to the last frame, so the
     *  sting can cut straight into a film. */
    full: 64,
} as const;

export const STING_FRAMES = 80;
