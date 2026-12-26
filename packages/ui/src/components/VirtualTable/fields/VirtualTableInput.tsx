import React, { useEffect, useRef, useState } from "react";
import { useDebouncedCallback } from "../../../hooks/useDebouncedCallback";
import { focusedDisabled } from "../../../styles";
import { isInputMethodKey } from "../../../util/keys";
import { TextareaAutosize } from "../../TextareaAutosize";

export function VirtualTableInput(props: {
    /** Names the control for a screen reader: a column header is no name for it. */
    name?: string;
    error?: Error;
    value: string;
    multiline?: boolean;
    focused: boolean;
    disabled: boolean;
    updateValue: (newValue: (string | null)) => void;
    onBlur?: () => void;
}) {
    const ref = React.useRef<HTMLTextAreaElement>(null);
    const { name, disabled, value, multiline = false, updateValue, focused } = props;
    const prevValue = useRef<string | null>(value);
    const [internalValue, setInternalValue] = useState<typeof value>(value);
    const focusedState = useRef<boolean>(false);

    /** What was reported and has not come back as `value` yet, oldest first. */
    const reported = useRef<string[]>([]);

    useEffect(() => {
        // One of the texts reported from here: more may have been typed by the
        // time it is saved and comes back, and it stays.
        const own = reported.current.indexOf(value ?? "");
        if (own !== -1) {
            reported.current = reported.current.slice(own + 1);
            return;
        }
        reported.current = [];
        if (prevValue.current !== value && value !== internalValue)
            setInternalValue(value);
        prevValue.current = value;
    }, [value]);

    /** Escape was pressed on the text: the table leaves the cell on that key, and leaving reports the text. */
    const cancelled = useRef(false);

    const doUpdate = React.useCallback(() => {
        if (cancelled.current) return;
        const text = internalValue ?? "";
        // `value` may still be on its way to what was reported last.
        const known = reported.current.length > 0 ? reported.current[reported.current.length - 1] : value ?? "";
        if (text === known) return;
        prevValue.current = internalValue;
        reported.current.push(text);
        updateValue(internalValue);
    }, [internalValue, updateValue, value]);

    useDebouncedCallback(internalValue, doUpdate, !focused, 400);

    useEffect(() => {
        if (ref.current && focused && !focusedState.current) {
            focusedState.current = true;
            ref.current.focus({ preventScroll: true });
            ref.current.selectionStart = ref.current.value.length;
            ref.current.selectionEnd = ref.current.value.length;
        } else {
            focusedState.current = focused;
        }
    }, [focused, ref]);

    return (
        <TextareaAutosize
            className={focusedDisabled}
            ref={ref}
            aria-label={name}
            // Destructured above and passed to nothing, so a property carrying
            // `admin: { disabled: true }` stayed typeable in the table and the
            // debounced write fired on blur. `readOnly` as well as `disabled`:
            // a disabled textarea is skipped by keyboard navigation, and a cell
            // you cannot tab through is worse than one you cannot edit.
            disabled={disabled}
            readOnly={disabled}
            style={{
                padding: 0,
                margin: 0,
                width: "100%",
                color: "unset",
                fontWeight: "unset",
                fontSize: "unset",
                fontFamily: "unset",
                background: "unset",
                border: "unset",
                resize: "none",
                outline: "none"
            }}
            value={internalValue ?? ""}
            onChange={(evt) => {
                cancelled.current = false;
                const newValue = evt.target.value as string;
                if (multiline || !newValue.endsWith("\n"))
                    setInternalValue(newValue);
            }}
            onKeyDown={(evt) => {
                if (evt.key !== "Escape" || isInputMethodKey(evt.nativeEvent)) return;
                cancelled.current = true;
                setInternalValue(value);
            }}
            onFocus={() => {
                focusedState.current = true;
            }}
            onBlur={() => {
                focusedState.current = false;
                doUpdate();
                if (props.onBlur) props.onBlur();
            }}
        />
    );
}
