import React, { useContext } from "react";
import { flushSync } from "react-dom";

/**
 * An edit a field holds back until it is complete: the key of a key-value
 * entry, which names nothing while it is half typed, or a vector's text while
 * part of it is not a number.
 */
export interface PendingEdit {
    /** Write it into the form's values, if it can be. */
    commit(): void;
    /** Why it cannot be written, once `commit` has refused it. */
    error(): string | undefined;
}

/**
 * The edits a record form's fields hold back.
 *
 * A Save from the keyboard does not take the focus from the field, so the
 * field has not written what it holds. The form asks for it before it reads
 * the values, and does not save over one that was refused.
 */
export interface FormPendingEdits {
    /** Hold back `edit` of the field at `fieldKey`; the returned function lets it go. */
    register(fieldKey: string, edit: PendingEdit): () => void;
}

export const FormPendingEditsContext = React.createContext<FormPendingEdits | undefined>(undefined);

/** The enclosing record form's held-back edits; `undefined` outside a form (a table cell). */
export function useFormPendingEdits(): FormPendingEdits | undefined {
    return useContext(FormPendingEditsContext);
}

export function createFormPendingEdits(): FormPendingEdits & {
    /** Write every one that can be. */
    commit(): void;
    /** The refused ones, by field. */
    errors(): Record<string, string>;
} {
    const edits = new Map<PendingEdit, string>();
    return {
        register(fieldKey, edit) {
            edits.set(edit, fieldKey);
            return () => { edits.delete(edit); };
        },
        commit() {
            // Rendered one by one: the next is written over the values this
            // one leaves, and a refusal is known when `errors` is read.
            for (const edit of [...edits.keys()]) flushSync(() => { edit.commit(); });
        },
        errors() {
            const errors: Record<string, string> = {};
            for (const [edit, fieldKey] of edits) {
                const error = edit.error();
                if (error) errors[fieldKey] = error;
            }
            return errors;
        }
    };
}
