import React, { useContext, useEffect, useRef } from "react";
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
    /**
     * `report` writes at once what the field would write in a moment, as the
     * rich text editor does when the typing pauses. Asked for before the values
     * are read; the returned function stops it.
     */
    onFlush(report: () => void): () => void;
    /** Hear of every {@link FormSettled}; the returned function stops it. */
    subscribe(listener: (settled: FormSettled) => void): () => void;
}

/**
 * The form went back to its stored values (`discarded`), or the user's Save
 * stored the ones it has (`saved`). What a field holds outside the values is
 * left over from an edit that is over.
 *
 * Not said of an autosave: it lands while the user types.
 */
export type FormSettled = "discarded" | "saved";

export const FormPendingEditsContext = React.createContext<FormPendingEdits | undefined>(undefined);

/** The enclosing record form's held-back edits; `undefined` outside a form (a table cell). */
export function useFormPendingEdits(): FormPendingEdits | undefined {
    return useContext(FormPendingEditsContext);
}

/** Call `listener` when the edit of the enclosing record form is over. See {@link FormSettled}. */
export function useFormSettled(listener: (settled: FormSettled) => void): void {
    const pendingEdits = useFormPendingEdits();
    const listenerRef = useRef(listener);
    listenerRef.current = listener;
    useEffect(() => pendingEdits?.subscribe(settled => listenerRef.current(settled)), [pendingEdits]);
}

/** `onHeldChange`: whether any edit is held back, each time that changes. */
export function createFormPendingEdits(onHeldChange?: (held: boolean) => void): FormPendingEdits & {
    /** Have the fields write what they would write in a moment. */
    flush(): void;
    /** Write every one that can be. */
    commit(): void;
    /** The refused ones, by field. */
    errors(): Record<string, string>;
    /** Whether any is held back. */
    isHolding(): boolean;
    /** Tell the fields that the edit is over. */
    settle(settled: FormSettled): void;
} {
    const edits = new Map<PendingEdit, string>();
    const listeners = new Set<(settled: FormSettled) => void>();
    const reports = new Set<() => void>();
    const flush = () => {
        for (const report of [...reports]) flushSync(report);
    };
    return {
        register(fieldKey, edit) {
            edits.set(edit, fieldKey);
            if (edits.size === 1) onHeldChange?.(true);
            return () => {
                if (edits.delete(edit) && edits.size === 0) onHeldChange?.(false);
            };
        },
        onFlush(report) {
            reports.add(report);
            return () => { reports.delete(report); };
        },
        flush,
        subscribe(listener) {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
        isHolding: () => edits.size > 0,
        settle(settled) {
            for (const listener of [...listeners]) listener(settled);
        },
        commit() {
            flush();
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
