import React, { useState } from "react";
import {
    Button,
    cls,
    defaultBorderMixin,
    StatusDot,
    TextField,
    ToggleButtonGroup,
    Typography,
    type StatusTone
} from "@corabase/ui";
import { useReviewTranslation, type ReviewTranslationKey } from "../i18n";

export type ReviewUpdateStatus = "approved" | "needs_changes" | "blocked";

export interface ReviewUpdateComposerProps {
    initialStatus?: ReviewUpdateStatus;
    maxLength?: number;
    submitting?: boolean;
    onSubmit: (update: { status: ReviewUpdateStatus; note: string }) => void;
    className?: string;
}

const STATUS_OPTIONS: ReadonlyArray<{ value: ReviewUpdateStatus; label: ReviewTranslationKey; tone: StatusTone }> = [
    { value: "approved", label: "review_update_approved", tone: "ok" },
    { value: "needs_changes", label: "review_update_needs_changes", tone: "busy" },
    { value: "blocked", label: "review_update_blocked", tone: "bad" }
];

/**
 * Compact, template-free review update composer (Linear project-update pattern).
 *
 * Intentionally constrains the input to a brief comment-sized box paired with
 * an explicit 3-state status picker so reviewers write concise, scannable
 * context the system cannot derive from the diff itself.
 */
export function ReviewUpdateComposer({
    initialStatus = "approved",
    maxLength = 280,
    submitting = false,
    onSubmit,
    className
}: ReviewUpdateComposerProps) {
    const { t } = useReviewTranslation();
    const [status, setStatus] = useState<ReviewUpdateStatus>(initialStatus);
    const [note, setNote] = useState("");

    const handleSubmit = (event: React.FormEvent) => {
        event.preventDefault();
        if (submitting) return;
        onSubmit({ status, note: note.trim() });
        setNote("");
    };

    return (
        <form
            onSubmit={handleSubmit}
            className={cls("rounded-xl border bg-surface-card p-3 space-y-2.5", defaultBorderMixin, className)}
        >
            <ToggleButtonGroup
                aria-label={t("review_update_status")}
                value={status}
                onValueChange={setStatus}
                options={STATUS_OPTIONS.map(option => ({
                    value: option.value,
                    label: t(option.label),
                    icon: <StatusDot tone={option.tone} size="small"/>
                }))}
            />

            <TextField
                size="small"
                multiline
                minRows={2}
                maxLength={maxLength}
                value={note}
                onChange={event => setNote(event.target.value)}
                placeholder={t("review_update_placeholder")}
                aria-label={t("review_update_note")}
            />

            <div className="flex items-center justify-between gap-2">
                <Typography variant="caption" color="secondary">
                    {`${note.length}/${maxLength}`}
                </Typography>
                <Button type="submit" size="small" color="primary" disabled={submitting}>
                    {t("review_update_post")}
                </Button>
            </div>
        </form>
    );
}
