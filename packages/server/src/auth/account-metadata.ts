/**
 * What a request may put in an account's `metadata`.
 *
 * The repository writes a `metadata` key that names a column of the users table
 * to that column, which is how an app fills its own. So a key is held to what a
 * write of that column is held to: auth's own columns are nobody's to send
 * there (roles are granted with `roles`, under `ROLE_EXCEEDS_CALLER`), and an
 * app's are written by whom their `.private()`, `.readOnly()` and
 * `.access({ write })` admit, as through the data API.
 *
 * @module
 */
import { restrictedKeys, type FieldViewer } from "@corabase/common";
import type { TableDescriptor } from "@corabase/types";
import { ApiError } from "../api/errors";
import { readRoleNames } from "./access";
import type { CreateUserData } from "./interfaces";
import { PLATFORM_ROLES_METADATA_KEY } from "./platform-grants";

/** The columns auth keeps on the users table, by SQL name. */
export const AUTH_OWNED_COLUMNS: readonly string[] = [
    "id", "email", "display_name", "photo_url", "roles", "password_hash",
    "email_verified", "email_verification_token", "email_verification_sent_at",
    "is_anonymous", "metadata", "tokens_valid_after", "disabled_at",
    "pending_email", "email_change_token", "email_change_sent_at",
    "created_at", "updated_at"
];

/** One name for every spelling of a column: `disabledAt`, `disabled_at`, `DISABLED-AT`. */
const fold = (name: string): string => name.replace(/[-_ ]/g, "").toLowerCase();

const AUTH_OWNED = new Set([...AUTH_OWNED_COLUMNS, PLATFORM_ROLES_METADATA_KEY].map(fold));

function named(keys: readonly string[]): string {
    return keys.map(key => `\`metadata.${key}\``).join(", ");
}

/**
 * Refuse a request's `metadata` with a 400 naming the keys `viewer` may not
 * send. `table` is the users table; without it (a repository of the app's
 * own) only auth's columns are known.
 */
export function assertAccountMetadata(
    value: unknown,
    table: TableDescriptor | undefined,
    viewer: FieldViewer
): void {
    if (value === undefined || value === null) return;
    if (typeof value !== "object" || Array.isArray(value)) {
        throw ApiError.badRequest("`metadata` is an object", "INVALID_INPUT");
    }
    const keys = Object.keys(value);

    // A column declared under a key of its own is still the column auth keeps.
    const columns = table?.columns ?? [];
    const auth = new Set([...AUTH_OWNED, ...columns.filter(({ column }) => AUTH_OWNED.has(fold(column))).map(({ key }) => fold(key))]);
    const owned = keys.filter(key => key === "__proto__" || auth.has(fold(key)));
    if (owned.length > 0) {
        throw ApiError.badRequest(
            `${named(owned)} cannot be set: auth keeps ${owned.length > 1 ? "these" : "this"} itself. ` +
            "Roles are granted with `roles`, and a name, photo or email in the field of its own.",
            "VALIDATION_EXCLUDED_FIELDS",
            { fields: owned }
        );
    }
    if (!table) return;

    const closedTo = (who: FieldViewer | undefined): string[] => {
        const refused = new Set([...restrictedKeys(table, who, "write").refused].map(fold));
        return keys.filter(key => refused.has(fold(key)));
    };
    const closed = closedTo(undefined);
    if (closed.length > 0) {
        throw ApiError.badRequest(
            `${named(closed)} cannot be written through the API: private, read-only or generated on table '${table.slug}'.`,
            "VALIDATION_EXCLUDED_FIELDS",
            { fields: closed }
        );
    }
    const refused = closedTo(viewer);
    if (refused.length > 0) {
        throw ApiError.badRequest(
            `${named(refused)} on table '${table.slug}' is not writable with your roles.`,
            "FIELD_NOT_WRITABLE",
            { fields: refused }
        );
    }
}

/**
 * What `metadata.roles` names, in a list of its own: taken before a hook runs,
 * it still says what the hook was handed after the hook has changed that.
 */
export function rolesInMetadata(data: CreateUserData): unknown[] {
    return data?.metadata && Object.hasOwn(data.metadata, "roles") ? [data.metadata.roles].flat(Infinity) : [];
}

/**
 * `data` as one of the app's hooks answered it, with the roles it put in
 * `metadata.roles` under `roles`. The repository writes no roles out of
 * `metadata`, which can be a request's; a hook's answer is the server's word.
 * A role the hook was `handed` there is not the hook's, whether it passed the
 * object on, changed it in place or added to the list.
 */
export function rolesOutOfMetadata(data: CreateUserData, handed: readonly unknown[] = []): CreateUserData {
    if (!data?.metadata || !Object.hasOwn(data.metadata, "roles")) return data;
    const { roles, ...metadata } = data.metadata;
    if (handed.length > 0 && rolesInMetadata(data).every(role => handed.includes(role))) return data;
    if (data.roles !== undefined || !roles) return { ...data, metadata };
    return { ...data, metadata, roles: readRoleNames(roles).filter(role => !handed.includes(role)) };
}
