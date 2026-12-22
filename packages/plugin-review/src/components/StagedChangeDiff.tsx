import React, { useState } from "react";
import { Button, cls, defaultBorderMixin, Typography } from "@corabase/ui";
import { diffStagedChange, timestampOf, type FieldChange } from "../config/diff";
import type { StagedChange } from "../config/types";
import { useReviewTranslation } from "../i18n";

/** A field's name beside its value, or above it where the two do not fit side by side. Goes in a `@container`. */
export const fieldRowMixin = "grid grid-cols-1 @md:grid-cols-[minmax(6rem,10rem)_minmax(0,1fr)] gap-x-3 items-baseline";

/** How long a rendered value may get before it is cut. */
const MAX_VALUE_LENGTH = 240;

/**
 * A value in the data API's wire encoding, as what it stands for: a date
 * (`{ __type: "date", value }`, or a timestamp), a link to a row (its id), a
 * point. Anything else is returned unchanged.
 */
function unwrapWireValue(value: unknown, language?: string): unknown {
    const moment = timestampOf(value);
    if (moment) return moment.toLocaleString(language);
    if (typeof value !== "object" || value === null || Array.isArray(value) || !("__type" in value)) return value;
    const field = (key: string): unknown => Reflect.get(value, key);
    switch (field("__type")) {
        case "date":
        case "Date": {
            const date = new Date(String(field("value")));
            return Number.isNaN(date.getTime()) ? field("value") : date.toLocaleString(language);
        }
        case "reference":
        case "EntityReference":
        case "RowReference":
        case "relation":
        case "EntityRelation":
        case "RowRelation":
            return field("id");
        case "GeoPoint":
            return `${String(field("latitude"))}, ${String(field("longitude"))}`;
        default:
            return value;
    }
}

/** A field value as text, in full, or undefined for no value. Dates are written in `language`. */
function reviewValueText(raw: unknown, language?: string): string | undefined {
    const value = unwrapWireValue(raw, language);
    if (value === undefined || value === null || value === "") return undefined;
    if (Array.isArray(value) && value.length === 0) return undefined;
    let text: string;
    if (typeof value === "string") text = value;
    else if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") text = String(value);
    else if (Array.isArray(value) && value.every(item => typeof item === "string" || typeof item === "number")) text = value.join(", ");
    else {
        try {
            text = JSON.stringify(value);
        } catch {
            text = String(value);
        }
    }
    return text;
}

const cut = (text: string) => text.length > MAX_VALUE_LENGTH ? `${text.slice(0, MAX_VALUE_LENGTH)}…` : text;

/** A field value as one line of text, cut when it is long, or undefined for no value. Dates are written in `language`. */
export function formatReviewValue(raw: unknown, language?: string): string | undefined {
    const text = reviewValueText(raw, language);
    return text === undefined ? undefined : cut(text);
}

function Value({ value, kind }: { value: unknown; kind: "before" | "after" }) {
    const { t, language } = useReviewTranslation();
    const [whole, setWhole] = useState(false);
    const text = reviewValueText(value, language);
    if (text === undefined) {
        return <Typography variant="caption" color="secondary" className="italic">{t("review_empty_value")}</Typography>;
    }
    const shown = whole ? text : cut(text);
    // A long value starts cut, and says so: nobody approves words they were not shown.
    const rest = shown === text ? null : (
        <Button size="small" variant="text" color="neutral" className="-ml-2.5" onClick={() => setWhole(true)}>
            {t("review_show_all", { count: text.length })}
        </Button>
    );
    return <>
        {kind === "before"
            ? <del className="text-text-secondary dark:text-text-secondary-dark line-through break-words min-w-0">{shown}</del>
            : <ins className="text-emerald-700 dark:text-emerald-400 no-underline break-words min-w-0">{shown}</ins>}
        {rest}
    </>;
}

/** `now` is what the row holds today, where that is no longer what the proposer saw. */
function FieldRow({ change, now }: { change: FieldChange; now?: { value: unknown } }) {
    const { t, language } = useReviewTranslation();
    return (
        <div className={cls(fieldRowMixin, "py-1.5")} data-field={change.field} data-kind={change.kind}>
            <Typography variant="caption" className="font-mono truncate" color="secondary">{change.field}</Typography>
            <Typography variant="body2" component="div" className="flex flex-wrap items-baseline gap-x-2 min-w-0">
                {change.kind === "unchanged" && (
                    <Typography variant="body2" component="span" color="secondary" className="break-words">
                        {formatReviewValue(change.after, language) ?? t("review_empty_value")}
                    </Typography>
                )}
                {change.kind === "added" && <Value value={change.after} kind="after"/>}
                {change.kind === "removed" && <Value value={change.before} kind="before"/>}
                {change.kind === "changed" && <>
                    <Value value={change.before} kind="before"/>
                    <span aria-hidden className="text-text-secondary dark:text-text-secondary-dark">→</span>
                    <Value value={change.after} kind="after"/>
                </>}
                {now && (
                    <Typography variant="caption" component="span" className="text-amber-800 dark:text-amber-200 break-words" data-testid="review-current-value">
                        {t("review_current_value", { value: formatReviewValue(now.value, language) ?? t("review_empty_value") })}
                    </Typography>
                )}
            </Typography>
        </div>
    );
}

/**
 * A staged change, field by field: what each field held, struck through, and
 * what it will hold. An update lists only the fields it writes, unchanged ones
 * last. A field whose row moved on since also shows what it holds now, and a
 * field that moved without being part of the change is listed for that alone.
 */
export function StagedChangeDiff({ change }: {
    change: Pick<StagedChange, "operation" | "before_data" | "proposed_data" | "conflict" | "hidden_fields">;
}) {
    const { t } = useReviewTranslation();
    const fields = diffStagedChange(change);
    const changed = fields.filter(field => field.kind !== "unchanged");
    const unchanged = fields.filter(field => field.kind === "unchanged");
    const hidden = change.hidden_fields ?? [];
    const { fields: moved = [], current = null } = change.conflict ?? {};
    const now = (field: string) => current && moved.includes(field) ? { value: current[field] } : undefined;
    const alsoMoved = moved
        .filter(field => !fields.some(entry => entry.field === field))
        .map((field): FieldChange => ({ field, kind: "unchanged", before: change.before_data?.[field], after: change.before_data?.[field] }));
    if (changed.length === 0 && hidden.length === 0) {
        return <Typography variant="caption" color="secondary">{t("review_no_changes")}</Typography>;
    }
    return (
        <div className={cls("@container rounded-lg border px-3 py-1 bg-surface-field", defaultBorderMixin)}>
            {[...changed, ...unchanged, ...alsoMoved].map(field => <FieldRow key={field.field} change={field} now={now(field.field)}/>)}
            {hidden.map(field => (
                <div key={field} className={cls(fieldRowMixin, "py-1.5")} data-field={field} data-kind="hidden">
                    <Typography variant="caption" className="font-mono truncate" color="secondary">{field}</Typography>
                    <Typography variant="caption" color="secondary" className="italic">{t("review_hidden_value")}</Typography>
                </div>
            ))}
        </div>
    );
}
