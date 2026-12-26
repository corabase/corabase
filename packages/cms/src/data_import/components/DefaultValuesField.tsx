import { useId } from "react";
import { Property } from "@corabase/cms-types";
import { BooleanSwitchWithLabel, DateTimeField, TextField, Typography } from "@corabase/ui";
import { useTranslation } from "@corabase/app";
import { numericKeyPart } from "@corabase/common";
import { useTextThatIsNoNumber } from "../../form/useTextThatIsNoNumber";

/** The value an import gives a column of the table that the file has none for. */
export function DefaultValuesField({
    property,
    onValueChange,
    defaultValue
}: { property: Property, onValueChange: (value: any) => void, defaultValue?: any }) {
    const { t } = useTranslation();
    const defaultValueLabel = t("default_value");
    // Named fields stay distinguishable from each other — several of these sit
    // in one table, and an aria-label repeated verbatim tells a screen reader
    // nothing about which row it is on.
    //
    // Composed with a separator rather than a phrase: there is no key for the
    // possessive form, and `t` returns the key itself for one that does not
    // exist, so inventing `default_value_for` here would read out the literal
    // string "default_value_for" in every locale, English included.
    const ariaLabel = property.name
        ? `${defaultValueLabel}: ${property.name}`
        : defaultValueLabel;
    if (property.type === "string") {
        return <TextField size={"medium"}
            aria-label={ariaLabel}
            placeholder={defaultValueLabel}
            value={defaultValue ?? ""}
            onChange={(event) => onValueChange(event.target.value || undefined)}/>;
    } else if (property.type === "number") {
        return <DefaultNumberField label={ariaLabel} name={property.name ?? ""} placeholder={defaultValueLabel}
            value={defaultValue} onValueChange={onValueChange}/>;
    } else if (property.type === "boolean") {
        return <BooleanSwitchWithLabel
            value={defaultValue ?? null}
            allowIndeterminate={true}
            size={"small"}
            onValueChange={(v: boolean | null) => onValueChange(v === null ? undefined : v)}
            label={defaultValue === undefined
                ? t("do_not_set_value")
                : defaultValue === true
                    ? t("set_value_to_true")
                    : t("set_value_to_false")}
        />
    } else if (property.type === "date") {
        return <DateTimeField
            mode={property.mode ?? "date"}
            aria-label={ariaLabel}
            size={"medium"}
            value={defaultValue ?? undefined}
            onChange={(dateValue: Date | null) => {
                onValueChange(dateValue ?? undefined);
            }}
            clearable={true}
        />
    }

    return null;
}

function DefaultNumberField({ label, name, placeholder, value, onValueChange }: {
    label: string,
    name: string,
    placeholder: string,
    value: unknown,
    onValueChange: (value: string | number | undefined) => void
}) {
    const errorId = useId();
    const { notANumber, onNumberInput, onNumberBlur } = useTextThatIsNoNumber(name, value, () => onValueChange(undefined));
    return <>
        <TextField size={"medium"}
            type={"number"}
            aria-label={label}
            aria-describedby={notANumber.error ? errorId : undefined}
            error={notANumber.error !== undefined}
            // A number as a number: handed "1", React rewrites the "1.0" being typed.
            value={notANumber.held ? "" : typeof value === "number" ? value : String(value ?? "")}
            placeholder={placeholder}
            onInput={onNumberInput}
            onBlur={onNumberBlur}
            onChange={(event) => {
                if (event.target.validity.badInput) return;
                const text = event.target.value;
                // An integer past 2^53 stays the digits typed: as a number it is its neighbour.
                onValueChange(text === "" ? undefined : numericKeyPart(text) ?? parseFloat(text));
            }}/>
        {notANumber.error && <Typography id={errorId} variant="caption" color="error" component="div" role="alert">{notANumber.error}</Typography>}
    </>;
}
