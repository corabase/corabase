import type { InferPropertyType, Property } from "./properties";
import type { FormContext } from "./entity_views";

/**
 * The props of a form field: what a custom field component receives
 * (`fields.<name>.Field` in `customizeTable`, a `propertyConfigs` entry, a
 * plugin's field builder) and what every built-in field binding is written
 * against.
 *
 * The one declaration of it. `@corabase/cms` re-exports it, so a project
 * imports it from there.
 *
 * @typeParam P - The property this field is bound to; it types `value`.
 * @typeParam CustomProps - Extra props given through the property's `customProps`.
 * @typeParam M - The row's values, as `context` hands them.
 * @group Form custom fields
 */
export interface FieldProps<
    P extends Property = Property,
    CustomProps = unknown,
    M extends Record<string, unknown> = Record<string, unknown>
> {
    /**
     * Key of the property. A nested field has a nested key, such as
     * `address.street` or `friends[2]`.
     */
    propertyKey: string;

    /** The field's current value, typed by the property. */
    value: InferPropertyType<P> | null;

    /** Set this field's value. */
    setValue: (value: InferPropertyType<P> | null, shouldValidate?: boolean) => void;

    /** Set the value of another field of the same form. */
    setFieldValue: (propertyKey: string, value: unknown, shouldValidate?: boolean) => void;

    /** Is the form submitting. */
    isSubmitting?: boolean;

    /**
     * Should this field show its error. A field can have an error (a required
     * field left empty) that is not shown until the user tries to save.
     */
    showError?: boolean;

    /** This field's error message, absent when it is valid. */
    error?: string;

    /** Has this field been touched. */
    touched?: boolean;

    /** The property this field is bound to. */
    property: P;

    /** Should this field show the property's description. */
    includeDescription?: boolean;

    /**
     * The container is rendering the label and the description itself, so this
     * field should render only its control.
     *
     * This is what the generated form sets: the label belongs to the form, and
     * the binding to the control. A custom field that ignores it still renders
     * its own label, so it degrades to a doubled label rather than losing it.
     */
    hideLabel?: boolean;

    /** The value was changed in the database while the form was open. */
    underlyingValueHasChanged?: boolean;

    /** Is this field an item of an array. */
    partOfArray?: boolean;

    /** Is this field part of a block. */
    partOfBlock?: boolean;

    /**
     * Show the child properties directly, without the expandable panel around
     * them. This also hides the title of this property.
     */
    minimalistView?: boolean;

    /** Should this field take the focus when it mounts. */
    autoFocus?: boolean;

    /** The property's `customProps`. */
    customProps?: CustomProps;

    /** The form and the row it edits. */
    context: FormContext<M>;

    /** Is this field disabled. */
    disabled?: boolean;

    /** Size of the field. */
    size?: "small" | "medium" | "large";

    /**
     * Called when the field changes internal state of its own (an expanded
     * panel), so an array container can keep that state across re-renders.
     */
    onPropertyChange?: (property: Partial<Property>) => void;
}
