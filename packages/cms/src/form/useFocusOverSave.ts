import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";

/**
 * Gives the focus back to the field that had it when a save began.
 *
 * The fields are disabled while the save is under way, and a browser takes the
 * focus from a disabled one: after ⌘S what was typed next went nowhere. It is
 * only given back when nothing else has it by then.
 */
export function useFocusOverSave(formRef: RefObject<HTMLElement | null>, isSaving: boolean): void {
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
        if (!field?.isConnected || (document.activeElement && document.activeElement !== document.body)) return;
        field.focus({ preventScroll: true });
    }, [isSaving]);
}
