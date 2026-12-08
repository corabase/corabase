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
    /** The ribbon has pulled back behind the logo and the mark lands. */
    hit: 16,
    /** The wordmark slides out from behind the mark. */
    chime: 27,
    /** The lockup leaves; the ribbon starts up to full colour. */
    out: 56,
    /** The ribbon is at full colour, the camera still travelling. */
    full: 68,
    /** The camera picks up speed and carries the ribbon out of frame. */
    exit: 82,
    /** The ribbon is gone: black, held to the last frame. Nothing fades —
     *  the frame empties because the camera moved, not because it dimmed. */
    black: 95,
} as const;

export const STING_FRAMES = 100;
