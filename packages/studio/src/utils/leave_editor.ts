import type { Monaco } from "@monaco-editor/react";
import type { editor } from "monaco-editor";

/**
 * Escape, then Tab, leaves the editor.
 *
 * Tab types a tab in it, so the keyboard could get into a console's editor,
 * which takes the focus as it opens, and not out of it: Run, the tabs and the
 * results were out of reach. Any other key goes back to typing tabs, and an
 * Escape that closes the list of suggestions closes only that.
 */
export function letEscapeLeave(instance: editor.IStandaloneCodeEditor, monaco: Monaco): void {
    let leaving = false;
    const setLeaving = (next: boolean) => {
        if (next === leaving) return;
        leaving = next;
        instance.updateOptions({ tabFocusMode: next });
    };
    instance.onKeyDown(event => {
        if (event.keyCode === monaco.KeyCode.Escape) {
            setLeaving(!instance.getDomNode()?.querySelector(".suggest-widget.visible"));
        } else if (event.keyCode !== monaco.KeyCode.Tab && event.keyCode !== monaco.KeyCode.Shift) {
            setLeaving(false);
        }
    });
    instance.onDidBlurEditorText(() => setLeaving(false));
}
