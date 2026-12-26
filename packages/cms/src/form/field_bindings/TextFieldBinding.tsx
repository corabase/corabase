import { useTranslation } from "@corabase/app";
import { numericKeyPart } from "@corabase/common";
import { getIn } from "@corabase/forms";
import type { FieldProps } from "@corabase/cms-types";
import type { NumberProperty, StringProperty } from "@corabase/cms-types";
import React, { useCallback, useEffect, useId, useRef, useState } from "react";

import {
    cls,
    Collapse,
    fieldBackgroundHoverMixin,
    fieldBackgroundMixin,
    IconButton,
    InputLabel,
    TextareaAutosize,
    TextField,
    XIcon
} from "@corabase/ui";
import { PreviewType } from "@corabase/cms-types";
import { FieldHelperText } from "../components/FieldHelperText";
import { LabelWithIcon } from "../components/LabelWithIcon";
import { useFormPendingEdits, useFormSettled } from "../form_pending_edits";
import { PropertyPreview } from "../../preview";
import { asksForInput, blankTextOf } from "../../util/blank_text";
import { getIconForProperty } from "../../util/property_utils";

/**
 * Generic text field.
 * This is one of the internal components that get mapped natively inside forms
 * and tables to the specified properties.
 * @group Form fields
 */
export function TextFieldBinding<T extends string | number>({
                                                                propertyKey,
                                                                value,
                                                                setValue,
                                                                error,
                                                                showError,
                                                                disabled,
                                                                autoFocus,
                                                                property,
                                                                includeDescription,
                                                                hideLabel,
                                                                context,
                                                                size = "large"
                                                            }: FieldProps<StringProperty | NumberProperty>) {
    const { t } = useTranslation();

    let multiline: boolean | undefined;
    let url: boolean | PreviewType | undefined;
    if (property.type === "string") {
        multiline = property.admin?.multiline;
        // `url: true` alone earns the preview. A form field holding a URL that
        // renders as plain text is one you have to select and copy to follow,
        // and the property has already said what it is.
        url = property.admin?.urlPreview ?? property.url;
    }

    const displayValue = (value !== undefined && value !== null) ? String(value) : "";
    // A number goes to the input as a number. React leaves a number input
    // alone while its text reads as the value (`"1.0" == 1`); handed `"1"`, it
    // compares strings and rewrites `"1.0"` to `"1"` as the zero is typed, so
    // `1.05` could not be entered.
    // Over text that is no number it is handed the empty text the browser
    // reads there: the stored number would be written over what is typed.
    const { notANumber, onNumberInput, onNumberBlur } = useTextThatIsNoNumber(propertyKey, value, () => setValue(null));
    const inputValue: string | number = notANumber.held ? "" : typeof value === "number" ? value : displayValue;

    const errorId = useId();

    const blank = blankTextOf(property);
    const handleClearClick = useCallback((e: React.MouseEvent) => {
        e.stopPropagation();
        e.preventDefault();
        setValue(blank as T | null);
    }, [setValue, blank]);

    const onChange = (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
        if (inputType === "number") {
            // Empty to the browser, and not emptied: see `onNumberInput`.
            if (event.target.validity.badInput) return;
            // The stored number's own text, typed again, is that number. One
            // past 2^53 arrives rounded, and its digits are not equal to it.
            const stored: unknown = getIn(context.formex.initialValues, propertyKey);
            if (typeof stored === "number" && String(stored) === event.target.value) {
                setValue(stored);
                return;
            }
            // An integer past 2^53 stays the digits typed: as a number it is its neighbour.
            const numberValue = event.target.value ? numericKeyPart(event.target.value) ?? parseFloat(event.target.value) : undefined;
            if (numberValue !== undefined && Number.isNaN(numberValue)) {
                setValue(null);
            } else if (numberValue !== undefined && numberValue !== null) {
                setValue(numberValue as T);
            } else {
                setValue(null);
            }
        } else {
            // Emptied is NULL, unless the column's own default is `""`.
            // Writing `""` over a NULL the user only typed into and deleted made `isNull` filters stop matching the row,
            // and collided on an optional unique column; `required` already
            // reads `""` as missing.
            setValue((event.target.value === "" ? blank : event.target.value) as T | null);
        }
    };

    const isMultiline = Boolean(multiline);

    // The star is not part of the field's name: a screen reader has this instead.
    const required = asksForInput(property) || property.isId === true;

    let inputType: "number" | "email" | "url" | undefined = undefined;
    if (property.type === "number") {
        inputType = "number";
    } else if (property.type === "string") {
        if (property.email) inputType = "email";
        else if (property.admin?.urlPreview || property.url) inputType = "url";
    }

    // `undefined` rather than an empty element: TextField and the multiline box
    // both reserve a label row whenever `label` is truthy, so a null-rendering
    // element would leave the gap behind without the text.
    const label = hideLabel
        ? undefined
        : (
            <LabelWithIcon
                icon={getIconForProperty(property, "small")}
                required={required}
                title={property.name ?? propertyKey}/>
        );

    // A value under a label inside the box is set at 16px, the FireCMS field:
    // the 64px box is sized for a 24px line. Everywhere a text field stands
    // without its label — a table cell, a dense dialog — it keeps the kit's 14.
    const valueText = label && size === "large" ? "text-base" : undefined;

    // The control needs a name of its own in two cases, and between them they
    // cover every text field in an entity form:
    //
    //  - `hideLabel`, which the form sets for anything FieldBlock labels for it
    //    (`hideLabel: !selfLabelling`). FieldBlock draws the name in a <span>
    //    inside a <div> — not a <label>, and pointing at nothing — so suppressing
    //    the field's own label left the input with no accessible name at all and
    //    a screen reader fell back to reading its value back to you.
    //  - the multiline branch below, which never associated anything: its label
    //    is a decorative absolutely-positioned <div>, so it is unnamed whether or
    //    not the form also drew one.
    //
    // The single-line TextField is already handled by the kit when a label is
    // present — it wires `aria-labelledby` — so it only needs this as a fallback.
    const accessibleName = property.name ?? propertyKey;
    const shownError = showError && error ? error : notANumber.error;
    const describedBy = shownError ? errorId : undefined;
    return (<>
            {isMultiline ? (
                <div className={cls(
                    "rounded-lg relative max-w-full min-h-[64px]",
                    fieldBackgroundMixin,
                    fieldBackgroundHoverMixin,
                    showError && error ? "border border-red-500 dark:border-red-600" : ""
                )}>
                    {/* The single-line field's shrunk label, at the same spot:
                        this was its own 14px label pinned to the top, a size up
                        from the label of the field above it. Always shrunk —
                        the box is tall, and a label resting in its middle would
                        sit on the text. */}
                    {label && <InputLabel shrink
                        className={cls(
                            "pointer-events-none absolute top-1",
                            showError && error
                                ? "text-red-500 dark:text-red-600"
                                : "text-text-secondary dark:text-text-secondary-dark"
                        )}>
                        {label}
                    </InputLabel>}
                    <TextareaAutosize
                        value={displayValue}
                        onChange={onChange}
                        autoFocus={autoFocus}
                        disabled={disabled}
                        aria-label={accessibleName}
                        aria-required={required || undefined}
                        aria-invalid={describedBy ? true : undefined}
                        aria-describedby={describedBy}
                        className={cls(
                            "rounded-md resize-none w-full outline-none text-sm bg-transparent min-h-[64px] px-3",
                            valueText,
                            label ? "pt-8 pb-2" : "py-2",
                            disabled && "outline-none opacity-50 text-surface-accent-600 dark:text-surface-accent-500",
                            showError && error ? "text-red-500 dark:text-red-600" : ""
                        )}
                    />
                    {property.admin?.clearable && (
                        <div
                            className="flex flex-row justify-center items-center absolute h-full right-0 top-0 mr-4">
                            <IconButton aria-label={t("clear")} onClick={handleClearClick}>
                                <XIcon/>
                            </IconButton>
                        </div>
                    )}
                </div>
            ) : (
                <TextField
                    size={size}
                    value={inputValue}
                    onChange={onChange}
                    autoFocus={autoFocus}
                    label={label}
                    aria-label={label ? undefined : accessibleName}
                    aria-required={required || undefined}
                    aria-describedby={describedBy}
                    type={inputType}
                    onInput={inputType === "number" ? onNumberInput : undefined}
                    onBlur={inputType === "number" ? onNumberBlur : undefined}
                    disabled={disabled}
                    endAdornment={
                        property.admin?.clearable && <IconButton aria-label={t("clear")}
                            onClick={handleClearClick}>
                            <XIcon/>
                        </IconButton>
                    }
                    error={shownError ? true : showError ? !!error : undefined}
                    inputClassName={cls(valueText, (error || shownError) && "text-red-500 dark:text-red-600")}/>
            )}
            <FieldHelperText id={errorId}
                             includeDescription={includeDescription}
                             showError={showError || Boolean(shownError)}
                             error={shownError ?? error}
                             disabled={disabled}
                             property={property}/>

            {url && <Collapse
                className="mt-1 ml-1"
                in={Boolean(value)}>
                <PropertyPreview
                    value={value}
                    property={property}
                    size={size}/>
            </Collapse>}

        </>
    );

}

/**
 * Text in a number input that is no number: `-` or `12e` half typed, and in
 * Firefox and Safari any text, `1,5` with an English browser included.
 *
 * The browser hands such a text over as an empty one, so writing what it hands
 * over erased the stored number. The value stays as it was, and a Save is
 * refused until the text is a number or gone.
 */
function useTextThatIsNoNumber(fieldKey: string, value: unknown, onEmptied: () => void) {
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
