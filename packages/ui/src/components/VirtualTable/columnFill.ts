/**
 * Which cells of a row are drawn at once, and when the others are.
 *
 * A table of thirty columns shows seven of them, and drew all thirty for every
 * row a scroll brought in: three quarters of the work of a fast scroll was for
 * cells nobody saw. A row now first draws the cells in the window, and the
 * table fills the others in, a row at a time, once it rests. At rest every row
 * holds every cell, so what a browser finds in the page, what Tab goes through
 * and what a screen reader reads are what they were.
 *
 * A row only ever gains cells: one that is drawn is never taken away because
 * the table scrolled, so nothing being typed in it is lost.
 */

import { VirtualTableColumn } from "./VirtualTableProps";

/** The pixels of the table's width a row draws cells for. */
export type ColumnSpan = { left: number; right: number };

/** The cells a row has drawn while it has not drawn them all: every one in `span`, and maybe others. */
export type DrawnColumns = { span: ColumnSpan; keys: ReadonlySet<string> };

/** Drawn on each side of the window, so that a sideways scroll finds its cells there. */
const MARGIN = 300;

/** The table rests when it has not scrolled for this long. */
const REST_MS = 120;

/** A browser that is never idle still fills the rows in, one every so often. */
const IDLE_TIMEOUT_MS = 200;

/** What a row has drawn once it also draws the cells in `span`. `undefined`: every cell. */
export function drawnColumns(
    columns: VirtualTableColumn[],
    span: ColumnSpan | undefined,
    before?: DrawnColumns
): DrawnColumns | undefined {
    if (!span) return undefined;
    const keys = new Set(before?.keys);
    let left = 0;
    for (const column of columns) {
        const right = left + column.width;
        // A frozen column is in the window wherever that is.
        if (column.frozen || (right > span.left && left < span.right)) keys.add(column.key);
        left = right;
    }
    if (columns.every((column) => keys.has(column.key))) return undefined;
    return {
        // Two that do not touch leave cells between them that are not drawn.
        span: before && span.left <= before.span.right && before.span.left <= span.right
            ? { left: Math.min(before.span.left, span.left), right: Math.max(before.span.right, span.right) }
            : span,
        keys
    };
}

/** `undefined` asks the row for every cell. */
type Update = (span: ColumnSpan | undefined) => void;
type Pending = { span: ColumnSpan; update: Update };

export class ColumnFill {
    private width = 0;
    private scrollLeft = 0;
    private lastScroll = 0;
    private readonly pending = new Set<Pending>();
    private cancel: (() => void) | undefined;

    /** What a row mounted now draws first. `undefined`: every cell. */
    span(): ColumnSpan | undefined {
        // Not measured yet, or laid out right to left: draw everything.
        if (this.width <= 0 || this.scrollLeft < 0) return undefined;
        return { left: this.scrollLeft - MARGIN, right: this.scrollLeft + this.width + MARGIN };
    }

    /**
     * Follows a row that has drawn the cells of `span` only: it is asked for
     * more when the window leaves that, and for the rest once the table rests.
     * Returns how to stop.
     */
    track(span: ColumnSpan, update: Update): () => void {
        const row = { span, update };
        this.pending.add(row);
        this.follow(row);
        this.schedule();
        return () => {
            this.pending.delete(row);
        };
    }

    /** Before the rows are drawn, so that the first of them know it. */
    setWidth(width: number) {
        this.width = width;
    }

    /** Where the table's window is, told whenever it may have moved. */
    moveTo(scrollLeft: number) {
        this.scrollLeft = scrollLeft;
        for (const row of [...this.pending]) this.follow(row);
    }

    private follow(row: Pending) {
        const span = this.span();
        if (!span) {
            row.update(undefined);
        } else if (span.left + MARGIN < row.span.left || span.right - MARGIN > row.span.right) {
            row.update(span);
        }
    }

    scrolled() {
        this.lastScroll = Date.now();
    }

    /** Draws every missing cell now. */
    fillAll() {
        for (const row of [...this.pending]) row.update(undefined);
    }

    dispose() {
        this.cancel?.();
        this.cancel = undefined;
    }

    get unfilled(): boolean {
        return this.pending.size > 0;
    }

    private schedule() {
        if (this.cancel || this.pending.size === 0) return;
        const rest = this.lastScroll + REST_MS - Date.now();
        const step = () => {
            this.cancel = undefined;
            const [row] = this.pending;
            if (row && this.lastScroll + REST_MS <= Date.now()) {
                // One row, so that no frame waits for more than its cells. The
                // row stops being followed when it has drawn them.
                this.pending.delete(row);
                row.update(undefined);
            }
            this.schedule();
        };
        if (rest > 0) {
            const timer = setTimeout(step, rest);
            this.cancel = () => clearTimeout(timer);
        } else if (typeof requestIdleCallback === "function") {
            const idle = requestIdleCallback(step, { timeout: IDLE_TIMEOUT_MS });
            this.cancel = () => cancelIdleCallback(idle);
        } else {
            const timer = setTimeout(step, 16);
            this.cancel = () => clearTimeout(timer);
        }
    }
}
