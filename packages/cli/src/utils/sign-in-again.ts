/**
 * What gives lasting access (a personal key) needs a sign-in of the last ten
 * minutes, with the second factor where the account has one. The CLI's session
 * is usually older, and the server's words name no command.
 *
 * @param login the command that signs in to the server that refused
 */
export function signInAgainHint(code: string | undefined, login: string): string | undefined {
    if (code !== "REAUTHENTICATION_REQUIRED" && code !== "AAL2_REQUIRED") return undefined;
    return `Run \`${login}\` to sign in again, then this command within 10 minutes.`;
}
