import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";

/**
 * Whether nothing the user could be in has the focus: nothing has, or what is
 * around the form. A panel or a dialog takes a focus that is lost inside it.
 */
export function isFocusLost(form: HTMLElement | null): boolean {
    const focused = document.activeElement;
    return !focused || focused === document.body || (form !== null && focused.contains(form));
}

/**
 * Gives the focus back to the field that had it when a save began.
 *
 * The fields are disabled while the save is under way, and a browser takes the
 * focus from a disabled one: after ⌘S what was typed next went nowhere. It is
 * only given back when nothing else has it by then.
 *
 * Returns the field a save under way has taken it from.
 */
export function useFocusOverSave(formRef: RefObject<HTMLElement | null>, isSaving: boolean): RefObject<HTMLElement | undefined> {
    const heldFocus = useRef<HTMLElement | undefined>(undefined);
    // In the commit that disables the field, which is before the browser takes the focus.
    useLayoutEffect(() => {
        if (!isSaving) return;
        const focused = document.activeElement;
        heldFocus.current = focused instanceof HTMLElement && formRef.current?.contains(focused) ? focused : undefined;
    }, [isSaving, formRef]);
    useEffect(() => {
        if (isSaving) return;
        const field = heldFocus.current;
        heldFocus.current = undefined;
        if (!field?.isConnected || !isFocusLost(formRef.current)) return;
        field.focus({ preventScroll: true });
    }, [isSaving, formRef]);
    return heldFocus;
}
