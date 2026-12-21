/**
 * Props of the `row.missing-reference` slot.
 * @group Components
 */
export interface MissingReferenceProps {
    /** The path of the collection the reference points to, which is not registered. */
    path: string;
}

/**
 * The built-in part of the `row.missing-reference` slot: nothing. A
 * reference or relation whose collection is not registered shows an error
 * unless an app puts a component in this slot, which is how a caller tells the
 * two apart.
 */
export function DefaultMissingReference(_props: MissingReferenceProps): null {
    return null;
}
