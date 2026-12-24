/**
 * The environment Atlas is run in.
 *
 * Atlas ends a run with messages of its own, which read as Corabase's under
 * `cora db push`. Started by a coding agent it says, at most once a day per
 * machine, "install the Atlas skills for Claude Code → …" and, after a
 * failure, "Then ask it to fix this error": an instruction the agent running
 * the push may follow. It also announces its own releases, while Corabase pins
 * the version, and reports usage, while Corabase's own reporting is opt-in.
 *
 * Atlas has a variable for the last two. The first has none, so the variables
 * agents mark their shells with are left out.
 */
const AGENT_MARKERS = /^(?:CLAUDECODE|CLAUDE_CODE(?:_.+)?|GEMINI_CLI|CODEX_.+|CURSOR_AGENT|VSCODE_AGENT|CLINE_ACTIVE|AI_AGENT)$/;

/** `env` for an Atlas run. What the developer set for Atlas themselves is kept. */
export function atlasEnvironment(env: Record<string, string | undefined>): Record<string, string | undefined> {
    const own = Object.fromEntries(Object.entries(env).filter(([name]) => !AGENT_MARKERS.test(name)));
    return { ATLAS_NO_UPDATE_NOTIFIER: "true", ATLAS_NO_ANON_TELEMETRY: "true", ...own };
}

/**
 * Atlas's stderr without its offer of Atlas Pro ("can lint your new migration …
 * atlas login"), which no variable turns off: under `cora db generate` it read
 * as the next step. Worded otherwise in a later Atlas, it is shown again.
 */
export function withoutAtlasAdvert(stderr: string): string {
    return stderr.replace(/\n?^Atlas Pro can [\s\S]*?^\s*atlas login\s*$[\s\S]*?https:\/\/atlasgo\.io\/\S*\n?/m, "");
}
