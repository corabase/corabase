import { useCallback, useLayoutEffect, useRef, type RefObject } from "react";
import { fieldSelector } from "./form_dom_ids";
import { isFocusLost } from "./useFocusOverSave";

/** Where the user was in the form of a new record that is stored and left. */
interface LeftFocus {
    path: string;
    id: string;
    fieldKey: string;
    /** Which of the field's controls: a list has one per entry. */
    index: number;
    /** `null` in a control that has none to read, as a number input. */
    selection: [number, number] | null;
}

const CONTROLS = "input, textarea, select, button, [contenteditable]";

// One user, one focus. Forgotten as soon as anything else is focused or pressed.
let left: LeftFocus | undefined;

function forget() {
    left = undefined;
    document.removeEventListener("focusin", forgetUnlessPanel, true);
    document.removeEventListener("pointerdown", forget, true);
}

/** Not for a panel or a dialog, which takes the focus that is lost inside it. */
function forgetUnlessPanel(event: FocusEvent) {
    if (event.target instanceof HTMLElement && event.target.getAttribute("tabindex") === "-1") return;
    forget();
}

function remember(focus: LeftFocus) {
    left = focus;
    document.addEventListener("focusin", forgetUnlessPanel, true);
    document.addEventListener("pointerdown", forget, true);
}

/**
 * Gives the focus to the same field of the record's own form after a new record
 * is saved, with its caret.
 *
 * Its page is another one, with another form, and the focused field is removed
 * with the first: what was typed after ⌘S went nowhere. A form that stays on
 * the page keeps its focus by `useFocusOverSave`.
 *
 * `heldFocus`: the field the save under way has taken the focus from.
 * Returns what to call when this form has stored a new record.
 */
export function useFocusOverCreate(
    formRef: RefObject<HTMLElement | null>,
    heldFocus: RefObject<HTMLElement | undefined>,
    path: string,
    id: string | number | undefined
): (createdId: string) => void {
    const created = useRef<{ path: string, id: string } | undefined>(undefined);

    // Its clean-up runs while the fields are still on the page.
    useLayoutEffect(() => {
        const form = formRef.current;
        return () => {
            // It can be left with the save still under way, and an app's own field disabled by it.
            // eslint-disable-next-line react-hooks/exhaustive-deps -- what the ref holds then is the one asked for: a save sets it later than this effect runs
            const focused = isFocusLost(form) ? heldFocus.current : document.activeElement;
            if (!created.current || !(focused instanceof HTMLElement) || !form?.contains(focused)) return;
            const field = focused.closest<HTMLElement>("[data-form-field]");
            const fieldKey = field?.dataset.formField;
            if (!field || fieldKey === undefined) return;
            remember({
                ...created.current,
                fieldKey,
                index: [...field.querySelectorAll(CONTROLS)].indexOf(focused),
                selection: selectionIn(focused)
            });
        };
    }, [formRef, heldFocus]);

    // After every render: a field can be drawn, or enabled, later than the form.
    // And before the browser hands on the next key, which can come right after.
    useLayoutEffect(() => {
        if (!left || id === undefined || left.id !== String(id) || left.path !== path) return;
        const { fieldKey, index, selection } = left;
        const control = formRef.current?.querySelector(fieldSelector(fieldKey))?.querySelectorAll<HTMLElement>(CONTROLS)[index];
        if (!control || control.matches(":disabled, [contenteditable='false']")) return;
        forget();
        if (!isFocusLost(formRef.current)) return;
        control.focus({ preventScroll: true });
        if (selection) select(control, selection);
    });

    return useCallback((createdId: string) => {
        created.current = { path, id: createdId };
    }, [path]);
}

function selectionIn(control: HTMLElement): [number, number] | null {
    if (control instanceof HTMLInputElement || control instanceof HTMLTextAreaElement) {
        return control.selectionStart === null || control.selectionEnd === null ? null : [control.selectionStart, control.selectionEnd];
    }
    const selection = document.getSelection();
    if (!control.hasAttribute("contenteditable") || !selection?.rangeCount || !control.contains(selection.anchorNode)) return null;
    const { startContainer, startOffset, endContainer, endOffset } = selection.getRangeAt(0);
    const textBefore = (node: Node, offset: number) => {
        const range = document.createRange();
        range.setStart(control, 0);
        range.setEnd(node, offset);
        return range.toString().length;
    };
    return [textBefore(startContainer, startOffset), textBefore(endContainer, endOffset)];
}

function select(control: HTMLElement, [start, end]: [number, number]) {
    if (control instanceof HTMLInputElement || control instanceof HTMLTextAreaElement) {
        control.setSelectionRange(start, end);
        return;
    }
    const pointAt = (offset: number): [Node, number] => {
        const texts = document.createTreeWalker(control, NodeFilter.SHOW_TEXT);
        let before = offset;
        for (let text = texts.nextNode(); text; text = texts.nextNode()) {
            const length = text.textContent?.length ?? 0;
            if (before <= length) return [text, before];
            before -= length;
        }
        return [control, control.childNodes.length];
    };
    document.getSelection()?.setBaseAndExtent(...pointAt(start), ...pointAt(end));
}
