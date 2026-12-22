"use client";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { TextField, TextFieldProps } from "./TextField";

type TextFieldChangeEvent = React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>;

export function DebouncedTextField<T extends string | number>(props: TextFieldProps<T>) {

    const { value, defaultValue, onChange, name, onKeyDown, onBlur } = props;
    // Read once, as an input reads it.
    const [initialValue] = useState(typeof defaultValue === "string" || typeof defaultValue === "number" ? defaultValue : "");
    // What the field shows for the value it is given: a missing one is empty.
    const shownValue: T | string | number = value === undefined ? initialValue : value ?? "";
    const [internalValue, setInternalValue] = useState<T | string | number>(shownValue);
    const lastSentValueRef = useRef<T | string | number>(shownValue);
    const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

    // Sync state with props.value when it changes externally
    useEffect(() => {
        if (shownValue !== lastSentValueRef.current) {
            setInternalValue(shownValue);
            lastSentValueRef.current = shownValue;
        }
    }, [shownValue]);

    // A value still waiting on the timer when the field unmounts is reported,
    // not dropped: a dialog that closes on Enter unmounts the field it was
    // typed into. Read through a ref — the cleanup runs once, at unmount.
    const pendingFlushRef = useRef<(() => void) | undefined>(undefined);
    useEffect(() => {
        return () => {
            if (timerRef.current) {
                clearTimeout(timerRef.current);
                timerRef.current = undefined;
                pendingFlushRef.current?.();
            }
        };
    }, []);

    const flushChange = useCallback((next: T | string | number, event?: TextFieldChangeEvent) => {
        if (timerRef.current) {
            clearTimeout(timerRef.current);
            timerRef.current = undefined;
        }
        // Against what the owner was last told when it holds no value: the empty
        // box of a missing one is not an edit, and leaving it reported "".
        if (next !== (value ?? lastSentValueRef.current) && onChange) {
            lastSentValueRef.current = next;
            const e = {
                ...event,
                target: {
                    ...event?.target,
                    value: next,
                    name
                }
            } as TextFieldChangeEvent;
            onChange(e);
        }
    }, [value, onChange, name]);

    const internalOnChange = useCallback((event: TextFieldChangeEvent) => {
        const newValue = event.target.value;
        setInternalValue(newValue);

        if (timerRef.current) clearTimeout(timerRef.current);

        const eventCopy = {
            ...event,
            target: {
                ...event?.target,
                name: event?.target?.name
            }
        };

        pendingFlushRef.current = () => flushChange(newValue, eventCopy as TextFieldChangeEvent);
        timerRef.current = setTimeout(() => {
            flushChange(newValue, eventCopy as TextFieldChangeEvent);
        }, 150);
    }, [flushChange]);

    // Enter submits the form around the field without blurring it, so the
    // timer had not fired yet and the form submitted the value from before
    // typing. Report it first: the keydown is handled before the browser's
    // implicit submission, and React renders the change in between.
    const internalOnKeyDown = useCallback((event: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
        if (event.key === "Enter" && timerRef.current) flushChange(internalValue);
        onKeyDown?.(event as React.KeyboardEvent<HTMLInputElement>);
    }, [internalValue, flushChange, onKeyDown]);

    const internalOnBlur = useCallback((event: React.FocusEvent<HTMLInputElement>) => {
        flushChange(internalValue, event as TextFieldChangeEvent);
        onBlur?.(event);
    }, [internalValue, flushChange, onBlur]);

    return <TextField {...props}
        onChange={internalOnChange}
        onKeyDown={internalOnKeyDown}
        onBlur={internalOnBlur}
        value={internalValue as T}/>;
}
