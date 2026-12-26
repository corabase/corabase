import type { en } from "@corabase/app";

export type Translate = (key: string, vars?: Record<string, string | number>) => string;

/**
 * The catalogue's own lines, for the modules that fall back to
 * {@link inEnglish}; a test holds them to it. A copy, because the catalogue is
 * one object: reading a line of it here kept all of it in every bundle that
 * validates a form, for apps that never show the rest.
 */
export const IN_ENGLISH = {
    required: "Required",
    latitude_range: "Latitude must be between {{min}} and {{max}}",
    longitude_range: "Longitude must be between {{min}} and {{max}}",
    validation_this_field: "This field",
    validation_vector: "Vector",
    validation_unique: "{{field}} must be unique: another record already has this value",
    validation_unresolved_property: "Invalid property configuration: property builder should be resolved",
    validation_unsupported_type: "Unsupported data type: {{type}}",
    validation_error_with: "Validation error: {{message}}",
    validation_one_of: "Must be one of: {{values}}",
    validation_min_length: "{{field}} must be min {{min}} characters long",
    validation_max_length: "{{field}} must be max {{max}} characters long",
    validation_exact_length: "{{field}} must be exactly {{length}} characters long",
    validation_invalid_format: "Invalid format",
    validation_email: "{{field}} must be an email",
    validation_url: "{{field}} must be a url",
    validation_number: "Must be a number",
    validation_min: "{{field}} must be higher or equal to {{min}}",
    validation_max: "{{field}} must be lower or equal to {{max}}",
    validation_less_than: "{{field}} must be lower than {{bound}}",
    validation_more_than: "{{field}} must be higher than {{bound}}",
    validation_positive: "{{field}} must be positive",
    validation_negative: "{{field}} must be negative",
    validation_integer: "{{field}} must be an integer",
    validation_date: "Expected a Date",
    validation_not_before: "{{field}} must not be before {{bound}}",
    validation_not_after: "{{field}} must not be after {{bound}}",
    validation_unique_in_array: "{{field}} should have unique values within the array",
    validation_min_entries: "{{field}} should be min {{min}} entries long",
    validation_max_entries: "{{field}} should be max {{max}} entries long",
    validation_dimensions: "{{field}} must have exactly {{dimensions}} dimensions",
    import_csv_empty: "The CSV file is empty",
    import_csv_unclosed_quote: "Line {{line}} opens a quote that is never closed. Nothing was read from the file.",
    import_csv_extra_cells: "Line {{line}} has {{cells}} cells and the header {{columns}}. A value holding the separator goes in quotes.",
    import_file_unreadable: "Could not read the file",
    import_json_not_a_list: "JSON file should contain an array of objects",
    import_not_a_workbook: "'{{file}}' is not a readable .xlsx workbook. Export it again as .xlsx, or save it as .csv.",
    import_no_worksheets_readable: "No worksheets found in file — it has no sheets, or none this reader can open.",
    import_no_worksheets: "No worksheets found in file",
    import_spreadsheet_empty: "The spreadsheet is empty",
    import_spreadsheet_no_headers: "The spreadsheet has no column headers in its first row"
} satisfies Partial<Record<keyof typeof en, string>>;

const LINES = new Map<string, string>(Object.entries(IN_ENGLISH));

/** What a message says outside the panel, where no language was chosen. */
export function inEnglish(key: string, vars: Record<string, string | number> = {}): string {
    return (LINES.get(key) ?? key)
        .replace(/{{(\w+)}}/g, (whole: string, name: string) => name in vars ? String(vars[name]) : whole);
}
