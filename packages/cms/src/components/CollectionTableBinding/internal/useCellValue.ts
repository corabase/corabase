import { useCallback, useEffect, useRef, useState } from "react";
import { deepEqual as equal } from "fast-equals";
import { RowReference, RowRelation } from "@corabase/cms-types";
import { trackUnsavedWrite } from "../../../util/unsaved_writes";

/**
 * Whether two values are the same choice. A relation comes back with more of
 * the related record than the picker had, and is the same relation.
 */
function same(a: unknown, b: unknown): boolean {
    if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((item, index) => same(item, b[index]));
    if ((a instanceof RowRelation && b instanceof RowRelation) || (a instanceof RowReference && b instanceof RowReference))
        return String(a.id) === String(b.id) && a.path === b.path;
    return equal(a, b);
}

/** A write of the cell the table has not shown back yet. */
interface CellWrite {
    /** What the editor holds. */
    typed: unknown;
    /** What was sent: `typed` with the column's transforms applied. */
    written: unknown;
    /** What the server stored, once it answered and said so. */
    stored?: unknown;
}

export interface CellValue {
    /** What the cell shows and its editor edits. */
    internalValue: unknown;
    /** A value somebody else saved while the cell was being edited, which the cell does not show. */
    updatedElsewhere: { value: unknown } | undefined;
    /** Whether `value` is what is stored, or on its way there. */
    isCurrent: (value: unknown) => boolean;
    /** Something was typed the editor has not reported yet. */
    onTyping: () => void;
    /** The editor's value, with nothing written yet. */
    edit: (typed: unknown) => void;
    /**
     * Keeps what a pause in the typing reports until the cell is left, where
     * `edit` and a save would leave Escape nothing to go back to. False when
     * nothing was typed: a value picked is saved at once.
     */
    hold: (typed: unknown, canBePutBack: (entered: unknown) => boolean) => boolean;
    /**
     * Escape: the edit is given up. Answers the value to write back when what
     * was typed is stored already, as it is after every pause.
     */
    cancel: () => { value: unknown } | undefined;
    /** `written` is being saved for `typed`. */
    startWrite: (typed: unknown, written: unknown) => {
        /** `stored` is undefined when whoever saved it did not say. */
        landed: (stored?: unknown) => void;
        failed: () => void;
    };
}

/**
 * The value of a table cell while the cell is edited and saves itself.
 *
 * A cell saves when the typing pauses, and what it saved comes back later with
 * the row. By then more may have been typed, and saved again: the value coming
 * back is an earlier one of the cell's own, and shown it erased the words typed
 * since. So the cell remembers what it sent, and takes only what it did not
 * send for news.
 *
 * News is followed at once by a cell nobody is typing in. One being edited
 * keeps the edit and says the value was updated elsewhere, as a field of the
 * record's form does.
 */
export function useCellValue({ value, selected, onFollow, onLeave }: {
    /** The value the row has. */
    value: unknown;
    selected: boolean;
    /** The cell took over a value it had not written itself. */
    onFollow: () => void;
    /** The cell is left with a value it held back. */
    onLeave: (typed: unknown) => void;
}): CellValue {

    const [internalValue, setInternalValue] = useState<unknown>(value);
    const [updatedElsewhere, setUpdatedElsewhere] = useState<{ value: unknown }>();
    // What to show once the cell is left, when that is not what was typed:
    // changed under the cursor, the space before the next word would go.
    const [shownWhenLeft, setShownWhenLeft] = useState<{ typed: unknown; value: unknown }>();

    const state = useRef({
        /** The value the row last had. */
        row: value,
        /** What is stored, or on its way there. */
        current: value,
        typing: false,
        inFlight: 0,
        /** The writes not shown back yet, oldest first. */
        writes: [] as CellWrite[],
        elsewhere: undefined as { value: unknown } | undefined,
        /** The cell wrote its own value after the one from elsewhere. */
        overwritten: false,
        /** What the cell held when it was selected. */
        entered: value,
        /** Something typed since then was saved. */
        typedSaved: false,
        /** What was typed, and waits for the cell to be left. */
        held: undefined as { typed: unknown } | undefined,
        /** Lets the page close again, while something typed is not sent. */
        sent: undefined as (() => void) | undefined
    }).current;
    const onLeaveRef = useRef(onLeave);
    onLeaveRef.current = onLeave;
    const selectedRef = useRef(selected);
    selectedRef.current = selected;

    const setTyping = useCallback((typing: boolean) => {
        state.typing = typing;
        if (typing) {
            state.sent ??= trackUnsavedWrite();
        } else {
            state.held = undefined;
            state.sent?.();
            state.sent = undefined;
        }
    }, [state]);

    const leave = useCallback(() => {
        const { held } = state;
        setTyping(false);
        if (held) onLeaveRef.current(held.typed);
    }, [state, setTyping]);

    useEffect(() => leave, [leave]);

    const setElsewhere = useCallback((elsewhere: { value: unknown } | undefined) => {
        state.elsewhere = elsewhere;
        state.overwritten = false;
        setUpdatedElsewhere(elsewhere);
    }, [state]);

    const follow = useCallback((next: unknown) => {
        state.writes = [];
        state.current = next;
        state.entered = next;
        setElsewhere(undefined);
        setShownWhenLeft(undefined);
        setInternalValue(next);
        onFollow();
    }, [state, setElsewhere, onFollow]);

    /** The row shows the write at `index`, as `stored`. */
    const seen = useCallback((index: number, stored: unknown) => {
        const write = state.writes[index];
        state.writes = state.writes.slice(index + 1);
        state.overwritten = true;
        if (!selectedRef.current) setElsewhere(undefined);
        if (state.writes.length > 0) return;
        state.current = stored;
        if (state.typing) return;
        if (!selectedRef.current) setInternalValue(stored);
        else if (!equal(stored, write.typed)) setShownWhenLeft({ typed: write.typed, value: stored });
    }, [state, setElsewhere]);

    useEffect(() => {
        if (equal(value, state.row)) return;
        state.row = value;
        const own = state.writes.findIndex(write => same(value, write.stored === undefined ? write.written : write.stored));
        if (own !== -1) {
            seen(own, value);
        } else if (!equal(value, state.current)) {
            if (state.typing || state.inFlight > 0) setElsewhere({ value });
            else follow(value);
        }
    }, [value, state, seen, follow, setElsewhere]);

    useEffect(() => {
        if (selected) {
            state.entered = state.current;
            state.typedSaved = false;
            return;
        }
        // The editor has reported what it held as it went: nothing is typed.
        leave();
        // One in flight decides when it lands.
        if (!state.elsewhere || state.inFlight > 0) return;
        if (state.overwritten) setElsewhere(undefined);
        else follow(state.elsewhere.value);
    }, [selected, state, follow, setElsewhere, leave]);

    useEffect(() => {
        if (selected || !shownWhenLeft) return;
        if (equal(internalValue, shownWhenLeft.typed)) setInternalValue(shownWhenLeft.value);
        setShownWhenLeft(undefined);
    }, [selected, shownWhenLeft, internalValue]);

    const isCurrent = useCallback((candidate: unknown) => equal(candidate, state.current), [state]);

    const onTyping = useCallback(() => setTyping(true), [setTyping]);

    const edit = useCallback((typed: unknown) => {
        // A value picked is an act of its own, which Escape does not undo.
        if (state.typing) state.typedSaved = true;
        setTyping(false);
        setInternalValue(typed);
    }, [state, setTyping]);

    const hold = useCallback((typed: unknown, canBePutBack: (entered: unknown) => boolean) => {
        if (!selectedRef.current || !state.typing || canBePutBack(state.entered)) return false;
        state.held = { typed };
        setInternalValue(typed);
        return true;
    }, [state]);

    const cancel = useCallback(() => {
        const wasHeld = state.held !== undefined;
        setTyping(false);
        if (wasHeld) setInternalValue(state.current);
        if (!state.typedSaved) return undefined;
        state.typedSaved = false;
        const before = state.elsewhere ? state.elsewhere.value : state.entered;
        setShownWhenLeft(undefined);
        setInternalValue(before);
        return { value: before };
    }, [state, setTyping]);

    const startWrite = useCallback((typed: unknown, written: unknown) => {
        const write: CellWrite = { typed, written };
        state.writes.push(write);
        const answered = trackUnsavedWrite();
        state.current = written;
        state.inFlight++;
        state.overwritten = true;
        if (!equal(typed, written)) setShownWhenLeft({ typed, value: written });
        return {
            landed: (stored?: unknown) => {
                answered();
                state.inFlight--;
                write.stored = stored;
                const { elsewhere } = state;
                const index = state.writes.indexOf(write);
                const known = index !== -1 && stored !== undefined;
                if (known && elsewhere && same(elsewhere.value, stored)) {
                    // It was this write coming back, changed by the server.
                    setElsewhere(undefined);
                    seen(index, stored);
                } else if (known && index === 0 && equal(stored, state.row)) {
                    // Stored as the row already is: nothing will come back.
                    seen(index, stored);
                } else if (elsewhere && state.inFlight === 0 && !selectedRef.current) {
                    if (state.overwritten) setElsewhere(undefined);
                    else follow(elsewhere.value);
                }
            },
            failed: () => {
                answered();
                state.inFlight--;
                state.writes = state.writes.filter(other => other !== write);
                // The refused value is not on its way any more: typed again, it is sent again.
                const last = state.writes[state.writes.length - 1];
                state.current = !last ? state.row : last.stored === undefined ? last.written : last.stored;
            }
        };
    }, [state, setElsewhere, follow, seen]);

    return { internalValue, updatedElsewhere, isCurrent, onTyping, edit, hold, cancel, startWrite };
}
