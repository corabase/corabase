import React, { useId, useState } from "react";
import { EnumValuesChip } from "../../../preview";
import {
    IconButton,
    MultiSelect,
    MultiSelectItem,
    Select,
    SelectItem,
    TextField,
    Typography,
    VirtualTableWhereFilterOp,
    XIcon
} from "@corabase/ui";
import { EnumValueConfig } from "@corabase/cms-types";
import { useTranslation } from "@corabase/app";
import { numericKeyPart } from "@corabase/common";
import { filterOperatorLabel } from "./operator_labels";
import { useTextThatIsNoNumber } from "../../../form/useTextThatIsNoNumber";

interface StringNumberFilterFieldProps {
    name: string,
    type: "string" | "number";
    value?: [op: VirtualTableWhereFilterOp, fieldValue: unknown];
    setValue: (value?: [op: VirtualTableWhereFilterOp, newValue: unknown]) => void;
    isArray?: boolean;
    enumValues?: EnumValueConfig[];
    title?: string;
    /**
     * Restrict the offered operators (already resolved against engine
     * capabilities and property config). When omitted, all operators this
     * field can render are offered.
     */
    operators?: readonly VirtualTableWhereFilterOp[];
}

const LABEL_KEYS = { "array-contains-any": "filter_op_any" };

const multipleSelectOperations = ["array-contains-any", "in", "not-in"];

/** Operators that match a substring, wrapped in SQL wildcards (`%value%`). */
const containsOperations = ["ilike", "not-ilike"];

/** Strip the surrounding `%` wildcards a contains-filter adds, for display. */
function unwrapContains(value: unknown): string {
    if (typeof value !== "string") return "";
    return value.replace(/^%/, "").replace(/%$/, "");
}

export function StringNumberFilterField({
                                            name,
                                            value,
                                            setValue,
                                            type,
                                            isArray,
                                            enumValues,
                                            title,
                                            operators
                                        }: StringNumberFilterFieldProps) {
    const { t } = useTranslation();

    let possibleOperations: VirtualTableWhereFilterOp[] = isArray
        ? ["array-contains"]
        : ["==", "!=", ">", "<", ">=", "<=", "is-null", "is-not-null"];

    // Case-insensitive substring matching is only meaningful for free-text
    // string columns (not numbers, arrays, or enums).
    if (!isArray && !enumValues && type === "string") {
        possibleOperations.push("ilike", "not-ilike");
    }

    if (enumValues) {
        if (isArray) {
            possibleOperations.push("array-contains-any");
        } else {
            possibleOperations.push("in", "not-in");
        }
    }

    if (operators) {
        possibleOperations = possibleOperations.filter(op => (operators as readonly string[]).includes(op));
    }

    const [fieldOperation, fieldValue] = value || [possibleOperations[0], undefined];
    // Read back both the canonical null operators and the legacy `["==", null]` /
    // `["!=", null]` form saved by older filter presets.
    const [operation, setOperation] = useState<VirtualTableWhereFilterOp>(
        fieldOperation === "==" && fieldValue === null ? "is-null"
            : fieldOperation === "!=" && fieldValue === null ? "is-not-null"
                : fieldOperation
    );
    const [internalValue, setInternalValue] = useState<string | number | string[] | number[] | null | undefined>(
        containsOperations.includes(fieldOperation) ? unwrapContains(fieldValue) : (fieldValue as string | number | string[] | number[] | null | undefined)
    );

    // Over text that is no number the filter stays, and the field says so: read
    // as emptied, the list came back unfiltered under a filter still on screen.
    const errorId = useId();
    const { notANumber, onNumberInput, onNumberBlur } = useTextThatIsNoNumber(name, internalValue, () => updateFilter(operation, undefined));

    const isNullOperation = operation === "is-null" || operation === "is-not-null";

    // A single picked value, `0` included: a truthiness check dropped a zero
    // id's clear button and rendered a stray "0" where it should have been.
    const hasSingleValue = internalValue !== undefined && internalValue !== null && !Array.isArray(internalValue);

    // All renderable operators were filtered out (engine/property narrowing).
    if (possibleOperations.length === 0) return null;

    function updateFilter(op: VirtualTableWhereFilterOp, val: string | number | string[] | number[] | null | undefined) {
        // Null-testing operators ignore their value.
        if (op === "is-null" || op === "is-not-null") {
            setOperation(op);
            setInternalValue(null);
            setValue([op, null]);
            return;
        }

        // Substring matching: keep the raw text in the field, emit it wrapped
        // in SQL wildcards so the backend runs `column ILIKE '%value%'`.
        if (op === "ilike" || op === "not-ilike") {
            const raw = typeof val === "string" ? val : "";
            setOperation(op);
            setInternalValue(raw);
            if (raw.length > 0) {
                setValue([op, `%${raw}%`]);
            } else {
                setValue(undefined);
            }
            return;
        }

        let newValue = val;
        const prevOpIsArray = multipleSelectOperations.includes(operation);
        const newOpIsArray = multipleSelectOperations.includes(op);
        if (prevOpIsArray !== newOpIsArray) {
            if (newOpIsArray) {
                if (typeof val === "string") newValue = [val];
                else if (typeof val === "number") newValue = [val];
                else newValue = [];
            } else {
                newValue = undefined;
            }
        }

        if (typeof newValue === "number" && isNaN(newValue))
            newValue = undefined;

        setOperation(op);
        setInternalValue(newValue);

        const hasNewValue = newValue !== null && Array.isArray(newValue)
            ? newValue.length > 0
            : newValue !== undefined;
        if (op && hasNewValue) {
            setValue(
                [op, newValue]
            );
        } else {
            setValue(
                undefined
            );
        }
    }

    const multiple = multipleSelectOperations.includes(operation);

    return (

        <div className="flex w-full">
            <div className={"w-[100px]"}>
                <Select value={operation}
                        aria-label={`${title ?? name}: ${t("filter_operator")}`}
                        size={"medium"}
                        fullWidth={true}
                        position={"item-aligned"}
                        onValueChange={(value) => {
                            updateFilter(value as VirtualTableWhereFilterOp, internalValue);
                        }}
                        renderValue={(op) => filterOperatorLabel(String(op), t, LABEL_KEYS)}>
                    {possibleOperations.map((op) => (
                        <SelectItem key={op} value={op}>
                            {filterOperatorLabel(op, t, LABEL_KEYS)}
                        </SelectItem>
                    ))}
                </Select>
            </div>

            <div className="grow ml-2 flex flex-col gap-2">

                {!enumValues && <div><TextField
                    size={"medium"}
                    aria-label={t("filter_value_of", { name: title ?? name })}
                    type={type === "number" ? "number" : undefined}
                    // A number stays a number: handed "1", React compares
                    // strings and rewrites "1.0" to "1" as the zero is typed,
                    // so 1.05 could not be entered.
                    value={notANumber.held ? "" : typeof internalValue === "number" ? internalValue : String(internalValue ?? "")}
                    disabled={isNullOperation}
                    placeholder={isNullOperation ? "null" : undefined}
                    error={notANumber.error !== undefined}
                    aria-describedby={notANumber.error ? errorId : undefined}
                    onInput={type === "number" ? onNumberInput : undefined}
                    onBlur={type === "number" ? onNumberBlur : undefined}
                    onChange={(evt) => {
                        if (evt.target.validity.badInput) return;
                        // Text typed and deleted again is no filter, not a
                        // filter for the empty string.
                        const val = evt.target.value === ""
                            ? undefined
                            : type === "number"
                                // An integer past 2^53 stays the digits typed: as a
                                // number it is its neighbour.
                                ? numericKeyPart(evt.target.value) ?? parseFloat(evt.target.value)
                                : evt.target.value;
                        updateFilter(operation, val);
                    }}
                    endAdornment={internalValue !== undefined && internalValue != null && <IconButton aria-label={t("clear")}
                        onClick={(e) => updateFilter(operation, undefined)}>
                        <XIcon/>
                    </IconButton>}
                />
                {notANumber.error && <Typography id={errorId} variant="caption" color="error" component="div" role="alert">{notANumber.error}</Typography>}
                </div>}

                {enumValues && !multiple &&
                    <Select
                        aria-label={title ?? name}
                        size={"medium"}
                        position={"item-aligned"}
                        fullWidth={true}
                        disabled={isNullOperation}
                        // As a string whatever the enum's type: a number enum
                        // holds the picked id as a number, which the select
                        // read as no value at all and showed blank.
                        value={hasSingleValue ? String(internalValue) : ""}
                        onValueChange={(value) => {
                            if (value !== "")
                                updateFilter(operation, type === "number" ? parseFloat(value as string) : value as string)
                        }}
                        endAdornment={hasSingleValue && <IconButton aria-label={t("clear")}
                            onClick={(e) => updateFilter(operation, undefined)}>
                            <XIcon/>
                        </IconButton>}
                        renderValue={(enumKey) => {
                            if (enumKey === null)
                                return t("filter_for_null_values");
                            if (enumKey === undefined)
                                return null;

                            return <EnumValuesChip
                                key={`select_value_${name}_${enumKey}`}
                                enumKey={enumKey}
                                enumValues={enumValues}
                                size={"small"}/>;
                        }}>
                        {enumValues.map((enumConfig) => (
                            <SelectItem key={`select_item_${name}_${enumConfig.id}`}
                                        value={String(enumConfig.id)}
                                        textValue={enumConfig.label}>
                                <EnumValuesChip
                                    enumKey={String(enumConfig.id)}
                                    enumValues={enumValues}
                                    size={"small"}/>
                            </SelectItem>
                        ))}
                    </Select>
                }

                {enumValues && multiple &&
                    <MultiSelect
                        aria-label={title ?? name}
                        size={"medium"}
                        value={Array.isArray(internalValue) ? internalValue.map(e => String(e)) : []}
                        disabled={isNullOperation}
                        onValueChange={(value) => {
                            updateFilter(operation, type === "number" ? (value ?? []).map(v => parseFloat(v)) : value)
                        }}
                    >
                        {enumValues.map((enumConfig) => (
                            <MultiSelectItem key={`select_value_${name}_${enumConfig.id}`}
                                             value={String(enumConfig.id)}>
                                <EnumValuesChip
                                    enumKey={String(enumConfig.id)}
                                    enumValues={enumValues}
                                    size={"small"}/>
                            </MultiSelectItem>
                        ))}
                    </MultiSelect>
                }

            </div>

        </div>
    );

}
