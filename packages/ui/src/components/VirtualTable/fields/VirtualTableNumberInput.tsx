import React, { useEffect, useRef, useState } from "react";
import { useDebouncedCallback } from "../../../hooks/useDebouncedCallback";
import { cls } from "../../../util";
import { focusedDisabled } from "../../../styles";

/**
 * The number a text stands for: `null` when it is empty, `NaN` when it is not a
 * number yet (`-`), `Infinity` past the largest one (`1e999`), and the digits
 * themselves for an integer past 2^53, which a number would round to its neighbour.
 */
function parseText(text: string | null): number | string | null {
    if (!text) return null;
    return /^-?\d+$/.test(text) && !Number.isSafeInteger(Number(text)) ? text : parseFloat(text);
}

/**
 * Whether a number may stand for another one: a numeric with more digits than
 * a double holds comes here rounded.
 */
function mayBeRounded(value: number | string | null): boolean {
    if (typeof value !== "number") return false;
    const digits = String(value).replace(/e.*$/, "").replace(/\D/g, "").replace(/^0+/, "");
    return digits.length > 15;
}

/** Typing is saved when it pauses for this long. */
const PAUSE = 400;
/** The longest a timer waits: saved only as the cell is left. */
const NO_PAUSE = 2 ** 31 - 1;

export function VirtualTableNumberInput(props: {
    /** Names the control for a screen reader: a column header is no name for it. */
    name?: string;
    error?: Error;
    /** A number, or the digits of an integer a number cannot hold. */
    value: number | string;
    align?: "right" | "left" | "center";
    /** `digits` comes with an integer past 2^53, which `newValue` only approximates. */
    updateValue: (newValue: (number | null), digits?: string) => void;
    focused: boolean;
    disabled: boolean;
    /** The keyboard a phone opens. An iPhone's number keyboards have no minus. */
    inputMode?: "numeric" | "decimal";
}) {
    const { name, align = "left", value, updateValue, focused, disabled, inputMode } = props;
    // Not `value && …`: 0 is a value, and it used to render as an empty cell.
    const propValue = typeof value === "number" || typeof value === "string" ? value : null;
    const propStringValue = propValue?.toString() ?? "";
    const [internalValue, setInternalValue] = useState<string | null>(propStringValue);
    const prevValue = useRef<number | string | null>(value);

    /** What was reported and has not come back as `value` yet, oldest first. */
    const reported = useRef<(number | string | null)[]>([]);

    useEffect(() => {
        // One of the numbers reported from here: more may have been typed by
        // the time it is saved and comes back, and it stays.
        const own = reported.current.indexOf(propValue);
        if (own !== -1) {
            reported.current = reported.current.slice(own + 1);
            return;
        }
        reported.current = [];
        // The text is left alone while it reads as the value: `1.` saves 1, and
        // writing `1` back over it turned the 5 typed next into 15.
        if (prevValue.current !== value && parseText(internalValue) !== propValue)
            setInternalValue(value !== undefined && value !== null ? value.toString() : null);
        prevValue.current = value;
    }, [value]);

    /** Escape was pressed on the text: the table leaves the cell on that key, and leaving reports the text. */
    const cancelled = useRef(false);

    const doUpdate = React.useCallback(() => {
        if (cancelled.current) return;
        // `propValue` may still be on its way to what was reported last.
        const known = reported.current.length > 0 ? reported.current[reported.current.length - 1] : propValue;
        // The text decides whether anything was edited. A numeric or a double
        // past 2^53 comes here rounded, and its text read back as digits is not
        // the number again: one click on the cell stored the rounded value.
        if ((internalValue ?? "") === (known?.toString() ?? "")) return;
        const typed = parseText(internalValue);
        if (typed === known || (typeof typed === "number" && !Number.isFinite(typed))) return;
        // The value coming back is this one: more may have been typed by then.
        prevValue.current = typed;
        reported.current.push(typed);
        if (typeof typed === "string") updateValue(Number(typed), typed);
        else updateValue(typed);
    }, [internalValue, value, updateValue]);

    // Escape writes back what a pause has saved over, and a rounded number
    // cannot be written back: it is saved over only as the cell is left.
    useDebouncedCallback(internalValue, doUpdate, !focused, mayBeRounded(propValue) ? NO_PAUSE : PAUSE);

    useEffect(() => {
        if (!focused && propStringValue !== internalValue)
            setInternalValue(value !== undefined && value !== null ? value.toString() : null);
    }, [value, focused]);

    const inputRef = React.useRef<HTMLInputElement>(null);

    useEffect(() => {
        if (inputRef.current && focused) {
            inputRef.current.focus({ preventScroll: true });
        }
    }, [focused, inputRef]);

    // A number as far as it is typed: `-`, `.`, `5.` and `1e` are on their way to one.
    const regexp = /^-?([0-9]*\.?[0-9]*|([0-9]+\.?[0-9]*|\.[0-9]+)e[-+]?[0-9]*)$/i;

    // A bare input, not a `TextField`: the cell frames it, and a field's box
    // is taller than a row's line, so the value jumped as the cell was
    // selected. The number at rest is a line of mono, tabular figures in the
    // cell's type; this is that same line, so selecting the cell moves nothing.
    return (
        <input
            ref={inputRef}
            aria-label={name}
            disabled={disabled}
            inputMode={inputMode}
            className={cls("w-full p-0 m-0 bg-transparent border-none outline-none font-mono tabular-nums", focusedDisabled)}
            style={{ textAlign: align }}
            value={internalValue ?? ""}
            onKeyDown={(evt) => {
                if (evt.key !== "Escape") return;
                cancelled.current = true;
                setInternalValue(propStringValue);
            }}
            onChange={(evt) => {
                cancelled.current = false;
                const newValue = evt.target.value.replace(",", ".");
                if (newValue.length === 0) setInternalValue(null);
                else if (regexp.test(newValue)) setInternalValue(newValue);
            }}
        />
    );
}
