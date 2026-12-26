import type { Property } from "@corabase/cms-types";

/**
 * What an emptied text field holds: NULL, or the blank itself on a required
 * column whose own default is `""`, as a database made elsewhere often has it.
 * There a blank is a value; the server accepts it, and NULL is refused.
 */
export function blankTextOf(property: Property): "" | null {
    return property.type === "string" && !property.isId && property.validation?.required && property.defaultValue === "" ? "" : null;
}

/** Whether the field asks for input: required, and a blank is not enough. */
export function asksForInput(property: Property | undefined): boolean {
    return Boolean(property?.validation?.required) && !(property && blankTextOf(property) === "");
}
