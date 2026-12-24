/**
 * @jest-environment jsdom
 */
import { describe, expect, it } from "@jest/globals";
import { letEscapeLeave } from "../src/utils/leave_editor";

const KeyCode = { Escape: 9, Tab: 2, Shift: 4, KeyA: 31 };

/** What the helper uses of Monaco: its keys, its blur, and the option it sets. */
function fakeEditor() {
    const dom = document.createElement("div");
    let onKey = (_event: { keyCode: number }) => undefined as void;
    let onBlur = () => undefined as void;
    const state = { tabFocusMode: false };
    const instance = {
        onKeyDown: (listener: typeof onKey) => { onKey = listener; },
        onDidBlurEditorText: (listener: typeof onBlur) => { onBlur = listener; },
        getDomNode: () => dom,
        updateOptions: (options: { tabFocusMode?: boolean }) => { Object.assign(state, options); }
    };
    letEscapeLeave(instance as never, { KeyCode } as never);
    return { state, dom, press: (keyCode: number) => onKey({ keyCode }), blur: () => onBlur() };
}

describe("leaving a console's editor from the keyboard", () => {
    it("hands Tab to the page after Escape, both ways, until something else is typed", () => {
        const { state, press, blur } = fakeEditor();
        press(KeyCode.Tab);
        expect(state.tabFocusMode).toBe(false);
        press(KeyCode.Escape);
        press(KeyCode.Shift);
        press(KeyCode.Tab);
        expect(state.tabFocusMode).toBe(true);
        blur();
        expect(state.tabFocusMode).toBe(false);

        press(KeyCode.Escape);
        press(KeyCode.KeyA);
        expect(state.tabFocusMode).toBe(false);
    });

    it("only closes the suggestions when they are open", () => {
        const { state, dom, press } = fakeEditor();
        dom.innerHTML = "<div class=\"suggest-widget visible\"></div>";
        press(KeyCode.Escape);
        expect(state.tabFocusMode).toBe(false);
    });
});
