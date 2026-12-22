/**
 * What a refused address change asks the person for first: their current
 * password, or a new sign-in. Undefined when it was refused for another reason.
 */
export function reauthenticationNeeded(error: unknown): "password" | "recent_sign_in" | undefined {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "REAUTHENTICATION_REQUIRED") return undefined;
    const details = "details" in error ? error.details : undefined;
    return typeof details === "object" && details !== null && "needs" in details && details.needs === "password"
        ? "password"
        : "recent_sign_in";
}

/**
 * What the settings screen and the link's screen say about a refused address
 * change: the codes a person can act on get the panel's own, translated words,
 * and anything else keeps the server's message.
 */
export function emailChangeErrorMessage(error: unknown, t: (key: string) => string): string {
    const code = error instanceof Error && "code" in error ? error.code : undefined;
    switch (code) {
        case "EMAIL_EXISTS":
            return t("email_change_taken");
        case "UNDELIVERABLE_ADDRESS":
            return t("email_change_undeliverable");
        case "EMAIL_UNCHANGED":
            return t("email_change_unchanged");
        case "AAL2_REQUIRED":
            return t("email_change_needs_second_factor");
        case "REAUTHENTICATION_REQUIRED":
            return t(reauthenticationNeeded(error) === "password" ? "email_change_needs_password" : "email_change_needs_sign_in");
        case "INVALID_CREDENTIALS":
            return t("auth_verify_email_wrong_password");
        case "INVALID_TOKEN":
            return t("auth_link_invalid_or_expired");
        default:
            return error instanceof Error ? error.message : String(error);
    }
}
