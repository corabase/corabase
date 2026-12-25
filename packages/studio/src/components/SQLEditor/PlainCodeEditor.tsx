import { useTranslation } from "@corabase/app";
import { cls, TextareaAutosize, Typography } from "@corabase/ui";
import { loader } from "@monaco-editor/react";
import React, { useEffect, useImperativeHandle, useRef, useState } from "react";
import type { MonacoEditorHandle } from "./MonacoEditor";

/** How long the code editor may take to arrive before the text field stands in for it. */
const CODE_EDITOR_PATIENCE_MS = 15_000;

/**
 * Whether Monaco is not coming: its script, which the browser fetches from a
 * CDN, was refused, or has not arrived in {@link CODE_EDITOR_PATIENCE_MS}.
 * Monaco's own component says "Loading..." for good then.
 */
export function useCodeEditorMissing(): boolean {
    const [missing, setMissing] = useState(false);
    useEffect(() => {
        const loading = loader.init();
        const patience = setTimeout(() => setMissing(true), CODE_EDITOR_PATIENCE_MS);
        let mounted = true;
        loading.then(
            () => clearTimeout(patience),
            () => {
                clearTimeout(patience);
                if (mounted) setMissing(true);
            }
        );
        return () => {
            mounted = false;
            clearTimeout(patience);
        };
    }, []);
    return missing;
}

export interface PlainCodeEditorProps {
    /** Given `insertText` as well, which the script editor's handle has. */
    ref?: React.Ref<MonacoEditorHandle>;
    value: string;
    onChange: (value: string | undefined) => void;
    onRun?: (selectedText?: string) => void;
    className?: string;
    readOnly?: boolean;
    autoFocus?: boolean;
}

function selectedTextOf(field: HTMLTextAreaElement | null): string | undefined {
    return field?.value.slice(field.selectionStart, field.selectionEnd).trim() || undefined;
}

/** A text field in the place of the code editor, so that a console works without it. */
export function PlainCodeEditor({
    ref,
    value,
    onChange,
    onRun,
    className,
    readOnly = false,
    autoFocus = true
}: PlainCodeEditorProps) {
    const { t } = useTranslation();
    const fieldRef = useRef<HTMLTextAreaElement | null>(null);

    useImperativeHandle(ref, () => ({
        getSelectedText: () => selectedTextOf(fieldRef.current),
        getValue: () => fieldRef.current?.value,
        insertText: (text: string) => {
            const field = fieldRef.current;
            if (!field) return;
            const { selectionStart, selectionEnd } = field;
            onChange(field.value.slice(0, selectionStart) + text + field.value.slice(selectionEnd));
            field.focus();
        }
    }), [onChange]);

    return (
        <div className={cls("flex flex-col w-full h-full overflow-auto", className)}>
            <Typography variant="caption" color="secondary" className="px-3 pt-2" role="status">
                {t("studio_editor_plain")}
            </Typography>
            <TextareaAutosize
                ref={(field) => {
                    fieldRef.current = field instanceof HTMLTextAreaElement ? field : null;
                }}
                aria-label={t("studio_editor_plain_aria")}
                className="w-full grow shrink-0 resize-none bg-transparent px-3 py-2 font-mono text-sm outline-none"
                spellCheck={false}
                autoCapitalize="none"
                autoFocus={autoFocus}
                readOnly={readOnly}
                value={value}
                onChange={(event) => onChange(event.target.value)}
                onKeyDown={(event) => {
                    if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
                    event.preventDefault();
                    onRun?.(selectedTextOf(fieldRef.current));
                }}
            />
        </div>
    );
}
