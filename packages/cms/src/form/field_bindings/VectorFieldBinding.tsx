import { useTranslation } from "@corabase/app";
import type { FieldProps } from "@corabase/cms-types";
import type { VectorProperty } from "@corabase/cms-types";
import { Vector } from "@corabase/cms-types";
import React, { useState, useEffect, useCallback, useRef, useId } from "react";
import {
    Button,
    CheckIcon,
    cls,
    defaultBorderMixin,
    EyeIcon,
    EyeOffIcon,
    IconButton,
    PencilIcon,
    TextField,
    Trash2Icon,
    Typography
} from "@corabase/ui";
import { FieldHelperText } from "../components/FieldHelperText";
import { FieldGroup } from "../components/FieldGroup";
import { LabelWithIcon } from "../components/LabelWithIcon";
import { getIconForProperty } from "../../util/property_utils";
import { getIn } from "@corabase/forms";
import { useFormPendingEdits, useFormSettled } from "../form_pending_edits";

/** The entries of a vector typed as text. */
function vectorEntries(text: string): string[] {
    return text.split(",").map(entry => entry.trim()).filter(entry => entry !== "");
}

/** The first entry that is not a number: `-` on the way to `-0.5`, or a typo. */
function notANumber(text: string): string | undefined {
    return vectorEntries(text).find(entry => !Number.isFinite(Number(entry)));
}

/**
 * Custom field binding to render vector fields (e.g. for high-dimensional embeddings).
 * Shows a compact metadata card by default, and lets users expand values or edit them.
 *
 * Automatically parses inputs to number arrays and packages them into the canonical
 * Vector object structure expected by Corabase driver.
 * @group Form fields
 */
export function VectorFieldBinding({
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
}: FieldProps<VectorProperty>) {
    const { t } = useTranslation();
    const isVectorObject = (val: unknown): val is { value: number[] } => {
        return typeof val === "object" && val !== null && "value" in val;
    };

    // Extract array value from the custom { __type: "Vector", value: number[] } wrapper
    const arrayValue = isVectorObject(value)
        ? value.value
        : (Array.isArray(value) ? value : []);

    const [textValue, setTextValue] = useState(() => arrayValue.join(", "));
    const [isEditing, setIsEditing] = useState(false);
    const [showValues, setShowValues] = useState(false);

    // The numbers the text was last written as. The text is the user's while it
    // stands for the value: written back from it, `-0` became `0` on the way
    // to `-0.5`.
    const arrayKey = JSON.stringify(arrayValue);
    const writtenKey = useRef(arrayKey);
    useEffect(() => {
        if (arrayKey === writtenKey.current) return;
        writtenKey.current = arrayKey;
        setTextValue(arrayValue.join(", "));
    }, [arrayKey]);

    // What Cancel goes back to.
    const valueBeforeEdit = useRef(value);
    // A Save made while the numbers are open ends the edit Cancel undoes: it
    // goes back to what was saved, in the render that has it. Not to `value`,
    // which has what was typed while it was being saved.
    const [saves, setSaves] = useState(0);
    useEffect(() => {
        if (saves === 0) return;
        const saved: unknown = getIn(context.formex.initialValues, propertyKey);
        valueBeforeEdit.current = isVectorObject(saved) ? new Vector(saved.value) : null;
        // eslint-disable-next-line react-hooks/exhaustive-deps -- only at a save: the initial values also change under an edit, when the row does
    }, [saves]);

    // The text once it was refused; not said of one still being typed.
    const [refusedText, setRefusedText] = useState<string | undefined>(undefined);
    const invalidEntry = isEditing ? notANumber(textValue) : undefined;
    const isInvalid = invalidEntry !== undefined;
    const errorId = useId();
    const textErrorId = useId();
    const textError = isInvalid && refusedText === textValue
        ? t("vector_not_a_number", { text: invalidEntry })
        : undefined;

    // A Save does not go ahead without the part that could not be written.
    const pendingEdits = useFormPendingEdits();
    const latestPending = { commit: () => setRefusedText(textValue), error: () => textError };
    const pendingRef = useRef(latestPending);
    pendingRef.current = latestPending;
    useEffect(() => {
        if (!isInvalid) return undefined;
        return pendingEdits?.register(propertyKey, {
            commit: () => pendingRef.current.commit(),
            error: () => pendingRef.current.error()
        });
    }, [isInvalid, pendingEdits, propertyKey]);
    useFormSettled((settled) => {
        if (settled === "saved") {
            setSaves(count => count + 1);
            return;
        }
        setIsEditing(false);
        setRefusedText(undefined);
    });

    const startEditing = () => {
        valueBeforeEdit.current = value;
        setTextValue(arrayValue.join(", "));
        setIsEditing(true);
    };

    const cancelEditing = () => {
        setIsEditing(false);
        // Also when only the text differs: the form was marked as edited for it.
        if (value !== valueBeforeEdit.current || isInvalid) setValue(valueBeforeEdit.current ?? null);
    };

    const finishEditing = () => {
        if (isInvalid) setRefusedText(textValue);
        else setIsEditing(false);
    };

    const handleClearClick = useCallback((e: React.MouseEvent) => {
        e.stopPropagation();
        e.preventDefault();
        setValue(null);
        setTextValue("");
    }, [setValue]);

    const onChange = (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
        const raw = event.target.value;
        setTextValue(raw);

        if (notANumber(raw) !== undefined) {
            // No value holds it yet, and it is an edit all the same.
            context.formex.setDirty(true);
            return;
        }
        const numbers = vectorEntries(raw).map(Number);
        writtenKey.current = JSON.stringify(numbers);
        setValue(new Vector(numbers));
    };

    const label = hideLabel ? null : (
        <LabelWithIcon
            icon={getIconForProperty(property, "small")}
            required={property.validation?.required}
            title={property.name ?? propertyKey}
        />
    );

    const isPopulated = arrayValue.length > 0;

    return (
        <div className="flex flex-col gap-2 w-full">
            {/* Only when there is a label to put in it — an empty row still
                spends its `mb-1` and the column's `gap-2`, and the control ends
                up below the one beside it under a label at the same height. */}
            {label && <div className="flex items-center justify-between mb-1">
                {label}
            </div>}

            <FieldGroup name={property.name ?? propertyKey} describedBy={showError && error ? errorId : undefined}>
                <div className="w-full">
                    {!isEditing ? (
                        /* Compact Preview Card */
                        <div className={cls("flex flex-col gap-3 p-4 rounded-xl border bg-surface-field transition-all duration-200", defaultBorderMixin)}>
                            <div className="flex items-center justify-between flex-wrap gap-2">
                                <div className="flex items-center gap-2.5">
                                    {/* Status Dot */}
                                    <div className={`w-2.5 h-2.5 rounded-full ${isPopulated ? "bg-emerald-500 animate-pulse" : "bg-surface-300 dark:bg-surface-600"}`} />
                                    <span className="text-sm font-semibold text-text-primary dark:text-text-primary-dark">
                                        {isPopulated ? t("vector_dimensions", { count: arrayValue.length }) : t("vector_empty")}
                                    </span>
                                    {isPopulated && (
                                        <span className="text-xs text-text-secondary dark:text-text-secondary-dark px-2 py-0.5 rounded-full bg-surface-raised font-medium">
                                            {t("vector_embedding")}
                                        </span>
                                    )}
                                </div>

                                <div className="flex items-center gap-2">
                                    {isPopulated && (
                                        <Button
                                            variant="text"
                                            size="small"
                                            onClick={() => setShowValues(!showValues)}
                                            startIcon={showValues ? <EyeOffIcon size={14} /> : <EyeIcon size={14} />}
                                        >
                                            {showValues ? t("vector_hide_values") : t("vector_show_values")}
                                        </Button>
                                    )}
                                    {!disabled && (
                                        <Button
                                            variant="outlined"
                                            size="small"
                                            onClick={startEditing}
                                            startIcon={<PencilIcon size={14} />}
                                        >
                                            {isPopulated ? t("vector_edit_values") : t("vector_add_values")}
                                        </Button>
                                    )}
                                    {isPopulated && !disabled && (
                                        <IconButton aria-label={t("clear")} size="small" onClick={handleClearClick} className="text-text-secondary dark:text-text-secondary-dark hover:text-red-500 dark:hover:text-red-500">
                                            <Trash2Icon size={14} />
                                        </IconButton>
                                    )}
                                </div>
                            </div>

                            {/* Collapsible scrollable numbers list */}
                            {showValues && isPopulated && (
                                <div className="mt-1 p-3 rounded-lg bg-surface-well border border-hairline max-h-36 overflow-y-auto font-mono text-xs leading-relaxed text-text-secondary dark:text-text-secondary-dark break-all selection:bg-primary/20">
                                    {arrayValue.join(", ")}
                                </div>
                            )}
                        </div>
                    ) : (
                        /* Editing View: Text Input */
                        <div className={cls("flex flex-col gap-2 p-4 rounded-xl border bg-surface-field", defaultBorderMixin)}>
                            <TextField
                                size={size}
                                aria-label={t("vector_values_of", { name: property.name ?? propertyKey })}
                                value={textValue}
                                onChange={onChange}
                                autoFocus={true}
                                placeholder={t("vector_placeholder", { dimensions: property.dimensions })}
                                disabled={disabled}
                                aria-describedby={textError ? textErrorId : (showError && error ? errorId : undefined)}
                                error={textError !== undefined || (showError ? !!error : undefined)}
                                inputClassName={error ? "text-red-500 dark:text-red-600 font-mono text-xs" : "font-mono text-xs"}
                            />
                            {textError && <Typography id={textErrorId} variant="caption" color="error" component="div" role="alert">{textError}</Typography>}
                            <div className="flex justify-end gap-2 mt-2">
                                <Button
                                    variant="outlined"
                                    size="small"
                                    onClick={cancelEditing}
                                >
                                    {t("cancel")}
                                </Button>
                                <Button
                                    variant="filled"
                                    size="small"
                                    onClick={finishEditing}
                                    startIcon={<CheckIcon size={14} />}
                                >
                                    {t("done")}
                                </Button>
                            </div>
                        </div>
                    )}
                </div>
            </FieldGroup>

            <FieldHelperText
                id={errorId}
                includeDescription={includeDescription}
                showError={showError}
                error={error}
                disabled={disabled}
                property={property}
            />
        </div>
    );
}
