import type { Properties } from "@corabase/cms-types";
import { prettifyIdentifier } from "@corabase/utils";

/**
 * What an error says to the person. Outside production the server sends a
 * database's own sentence beside a general message ("Internal Server Error"),
 * and that sentence is the one that says why a row was refused.
 */
export function errorReason(error: Error): string {
    const details = "details" in error ? error.details : undefined;
    const reason = typeof details === "object" && details !== null && "dbMessage" in details ? details.dbMessage : undefined;
    if (typeof reason !== "string" || !reason || error.message.includes(reason)) return error.message;
    return error.message ? `${error.message}: ${reason}` : reason;
}

/** One entry of a refusal's `details.violations`: the field of the write it is about, and why. */
export type RefusedField = { field: string; code?: string; message?: string };

/** The fields a refused write names. */
export function refusedFields(error: unknown): RefusedField[] {
    if (typeof error !== "object" || error === null || !("details" in error)) return [];
    const details = error.details;
    if (typeof details !== "object" || details === null || !("violations" in details)) return [];
    if (!Array.isArray(details.violations)) return [];
    return details.violations.flatMap((violation: unknown): RefusedField[] => {
        if (typeof violation !== "object" || violation === null || !("field" in violation)) return [];
        if (typeof violation.field !== "string") return [];
        return [{
            field: violation.field,
            ...("code" in violation && typeof violation.code === "string" && { code: violation.code }),
            ...("message" in violation && typeof violation.message === "string" && { message: violation.message })
        }];
    });
}

/**
 * {@link errorReason} for a write to a collection. A value another record
 * already has is told by its field's name and in the panel's language: the
 * database's sentence names the constraint (`customers_email_key`), which is
 * nothing to the person who typed the email.
 *
 * @example
 * ```tsx
 * const { t } = useTranslation();
 * <Typography color="error">{refusalReason(savingError, collection.properties, t)}</Typography>
 * ```
 */
export function refusalReason(
    error: Error,
    properties: Properties | undefined,
    t: (key: string, vars?: Record<string, string | number>) => string
): string {
    const refused = refusedFields(error);
    // Unique together, no single one of them has to change.
    if (refused.length !== 1 || refused[0].code !== UNIQUE_VIOLATION) return errorReason(error);
    const { field } = refused[0];
    const property = properties && Object.hasOwn(properties, field) ? properties[field] : undefined;
    return t("validation_unique", { field: property?.name ?? prettifyIdentifier(field) });
}

/** Postgres's code for a value a unique column already holds. */
const UNIQUE_VIOLATION = "23505";
