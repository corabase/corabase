import type { FieldProps, FormContext, Property } from "@corabase/cms-types";

// One declaration of each, in the types package, which the entity views,
// actions and plugins read too.
export type { FieldProps, FormContext };

export type DefaultFieldConfig =
    | "text_field"
    | "multiline"
    | "markdown"
    | "url"
    | "email"
    | "switch"
    | "select"
    | "multi_select"
    | "user_select"
    | "number_input"
    | "number_select"
    | "multi_number_select"
    | "file_upload"
    | "multi_file_upload"
    | "reference"
    | "multi_references"
    | "relation"
    | "date_time"
    | "group"
    | "key_value"
    | "repeat"
    | "custom_array"
    | "block"
    | "vector_input"
    | "geopoint"
    | "binary";

/**
 * In case you need to render a field bound to a Property inside your
 * custom field you can use {@link PropertyFieldBinding} with these props.
 * @group Form custom fields
 */
export interface PropertyFieldBindingProps<M extends Record<string, unknown> = Record<string, unknown>> {

    /**
     * The key/path of the property, such as `age`. You can use nested and array
     * indexed such as `address.street` or `people[3]`
     */
    propertyKey: string;

    /**
     * The admin property you are binding this field to
     */
    property: Property;

    /**
     * The context where this field is being rendered. You get a context as a
     * prop when creating a custom field.
     */
    context: FormContext<M>;

    /**
     * Should the description be included in this field
     */
    includeDescription?: boolean;

    /**
     * The container renders the label and description; render only the control.
     * See the note on {@link FieldProps.hideLabel}.
     */
    hideLabel?: boolean;

    /**
     * Has the value of this property been updated in the database while this
     * field is being edited
     */
    underlyingValueHasChanged?: boolean;

    /**
     * Is this field part of an array
     */
    partOfArray?: boolean;

    /**
     * Is this field part of a block
     */
    partOfBlock?: boolean;

    /**
     * Display the child properties directly, without being wrapped in an
     * extendable panel. Note that this will also hide the title of this property.
     */
    minimalistView?: boolean;

    /**
     * Should the field take focus when rendered. When opening the popup view
     * in table mode, it makes sense to put the focus on the only field rendered.
     */
    autoFocus?: boolean;

    /**
     * Should this field be disabled
     */
    disabled?: boolean;

    /**
     * Index of the field in the array.
     * Only used when the field is part of an array.
     */
    index?: number;

    /**
     * The size of the field
     */
    size?: "small" | "medium" | "large",

    /**
     * Some properties might change internal state (like expanding a panel).
     * This function should be called when the internal state changes.
     * This is used to preserve state in array containers.
     *
     * @param property
     */
    onPropertyChange?: (property: Partial<Property>) => void;
}
