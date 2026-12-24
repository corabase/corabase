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

/** The offer's first line, and its last: the page it links to. */
const ADVERT_START = /^Atlas Pro can /;
const ADVERT_END = /^\s*https:\/\/atlasgo\.io\/\S*$/;
/** Twice the offer's own length. Text that runs on past it without the ending is something else. */
const ADVERT_MAX_LINES = 24;

export interface AtlasAdvertFilter {
    /** The part of `chunk` to show, whole lines only; a partial line waits for the next chunk. */
    push(chunk: string): string;
    /** What is left once the stream has ended. */
    flush(): string;
}

/**
 * Atlas's stderr without its offer of Atlas Pro ("can lint your new migration …
 * atlas login"), which no variable turns off: under `cora db generate` it read
 * as the next step. Worded otherwise in a later Atlas, it is shown again.
 *
 * A filter over the stream, since a pipe may hand the offer over in pieces.
 */
export function createAtlasAdvertFilter(): AtlasAdvertFilter {
    let partial = "";
    /** A blank line, held because the one before the offer goes with it. */
    let blank = "";
    let advert: string[] | undefined;

    const take = (line: string): string => {
        const text = line.replace(/\r?\n$/, "");
        if (advert) {
            advert.push(line);
            if (ADVERT_END.test(text) && advert.some(said => said.trim() === "atlas login")) {
                advert = undefined;
                blank = "";
                return "";
            }
            return advert.length > ADVERT_MAX_LINES ? release() : "";
        }
        if (ADVERT_START.test(text)) {
            advert = [line];
            return "";
        }
        const before = blank;
        blank = text === "" ? line : "";
        return text === "" ? before : before + line;
    };
    const release = (): string => {
        const held = blank + (advert ?? []).join("");
        blank = "";
        advert = undefined;
        return held;
    };

    return {
        push(chunk) {
            const lines = (partial + chunk).split(/(?<=\n)/);
            partial = lines.at(-1)?.endsWith("\n") ? "" : lines.pop() ?? "";
            return lines.map(take).join("");
        },
        flush() {
            const last = partial === "" ? "" : take(partial);
            partial = "";
            return last + release();
        }
    };
}
