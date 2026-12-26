import type React from "react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "@corabase/app";
import { useFormPendingEdits, useFormSettled } from "./form_pending_edits";

/**
 * Text in a number input that is no number: `-` or `12e` half typed, and in
 * Firefox and Safari any text, `1,5` with an English browser included.
 *
 * The browser hands such a text over as an empty one, so writing what it hands
 * over erased the stored number. The value stays as it was, and a Save is
 * refused until the text is a number or gone. Outside a record form (a filter,
 * an import) nothing is refused, and the text is said to be no number.
 */
export function useTextThatIsNoNumber(fieldKey: string, value: unknown, onEmptied: () => void) {
    const { t } = useTranslation();
    // With the value it was typed over: one that arrives later is shown.
    const [typedOver, setTypedOver] = useState<{ value: unknown; isLeft: boolean } | undefined>(undefined);
    const held = typedOver !== undefined && Object.is(typedOver.value, value);
    const error = held && typedOver.isLeft ? t("validation_number") : undefined;
    const leave = () => setTypedOver(current => current && { ...current, isLeft: true });

    const pendingEdits = useFormPendingEdits();
    const errorRef = useRef(error);
    errorRef.current = error;
    useEffect(() => {
        if (!held) return undefined;
        return pendingEdits?.register(fieldKey, { commit: leave, error: () => errorRef.current });
    }, [held, pendingEdits, fieldKey]);
    useFormSettled((settled) => {
        if (settled === "discarded") setTypedOver(undefined);
    });

    // `onInput`, as React has no `onChange` for a text that goes from empty to
    // one the browser hands over as empty, or back.
    const onNumberInput = (event: React.FormEvent<HTMLInputElement>) => {
        const input = event.currentTarget;
        if (input.validity.badInput) {
            setTypedOver({ value, isLeft: false });
            return;
        }
        setTypedOver(undefined);
        if (held && input.value === "") onEmptied();
    };
    return { notANumber: { held, error }, onNumberInput, onNumberBlur: leave };
}
