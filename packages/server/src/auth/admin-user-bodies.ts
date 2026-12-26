/**
 * The bodies of the admin user routes, checked before anything reads them.
 *
 * `roles` and `metadata` are not here: `readRoleNames` and
 * `assertAccountMetadata` judge those, against the caller too. A field no
 * schema names is left for a create hook, which owns the shape of its body.
 *
 * @module
 */
import { z } from "zod";
import { ApiError } from "../api/errors";

/** As `POST /admin/users/import` takes one, with the 320 of the table's CHECK (RFC 5321). */
export const isAddress = (value: string): boolean => /^[^\s@]+@[^\s@]+$/.test(value);
const email = z.string().trim().max(320);
/**
 * The address of an account that is there: whatever the routes here let one be
 * created with (`josé@example.com`), which is more than sign-up takes.
 */
export const accountAddress = email.refine(isAddress, "Invalid email address");
// No longer than sign-in takes one. Null and empty are a form's way to send none.
const password = z.string().max(128).nullish();
const displayName = z.string().max(255).nullish();

export const createUserBody = z.looseObject({
    email: email.refine(value => value === "" || isAddress(value), "Not an email address").nullish(),
    password,
    displayName,
    photoUrl: z.string().max(2048).nullish(),
    invite: z.boolean({ error: "true or false" }).optional(),
    skipPasswordPolicy: z.boolean({ error: "true or false" }).optional()
});

export const updateUserBody = z.looseObject({
    email: email.refine(isAddress, "Not an email address").optional(),
    password,
    displayName,
    disabled: z.boolean({ error: "true or false" }).optional()
});

export const resetPasswordBody = z.looseObject({ password });

/** `body` as `schema` has it, or a 400 naming each field that is not. */
export function readAdminBody<T extends z.ZodType>(schema: T, body: unknown): z.output<T> {
    const result = schema.safeParse(body);
    if (result.success) return result.data;
    throw ApiError.badRequest(
        result.error.issues.map(({ path, message }) => path.length > 0 ? `\`${path.join(".")}\`: ${message}` : "The body is a JSON object").join(". "),
        "INVALID_INPUT"
    );
}
