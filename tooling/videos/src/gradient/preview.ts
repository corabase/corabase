/**
 * How finely the ribbon is drawn on a live page (the recording page), as a
 * share of the film's own size. Renders never touch this: they keep the
 * canvas's supersampling.
 *
 * Why: the ribbon is a WebGL canvas redrawn on every screen refresh. At the
 * render's 2x supersampling (3840x2160 for a 1080p film) it kept the GPU
 * so busy on the recording page that the camera's frames, which live on the
 * GPU too, were starved: on 12-09 a Pixel over USB froze every few frames
 * there, while the same camera in a plain tab ran at 30 fps. The ribbon is
 * a soft gradient, so half the size on each side cannot be told apart in a
 * preview.
 */
let scale: number | null = null;

/** Called once by a live page, before it renders. */
export function drawRibbonForPreview(share: number): void {
    scale = share;
}

/** The canvas scale to draw at: the preview's, else the render's supersampling. */
export function ribbonScale(supersample: number): number {
    return scale ?? Math.max(1, supersample);
}
