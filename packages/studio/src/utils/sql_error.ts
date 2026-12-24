/** How much of a long line is shown on either side of the place the error names. */
const CONTEXT = 40;

/**
 * An error of a console run as text: the message, the line Postgres stopped at
 * with a caret under the place (as `psql` prints it), and the detail and hint
 * it gave. Without a position it is the message alone.
 *
 * @param ran The text that was sent, which the position counts in.
 * @param buffer What the editor holds: a selection's lines are numbered in it.
 * @param lineLabel "Line 3", in the reader's language.
 * @param typed The text of `buffer` that was run, where its `:name`
 *   placeholders were filled in and it is no longer what was sent.
 */
export function describeSqlError(error: unknown, ran: string, buffer: string, lineLabel: (line: number) => string, typed = ran): string {
    const message = error instanceof Error ? error.message : String(error);
    const details = typeof error === "object" && error !== null && "details" in error ? error.details : undefined;
    if (typeof details !== "object" || details === null) return message;
    const text = (value: unknown) => typeof value === "string" && value ? [value] : [];
    return [
        message,
        ...("position" in details ? place(details.position, ran, buffer, lineLabel, typed) : []),
        ...("detail" in details ? text(details.detail) : []),
        ...("hint" in details ? text(details.hint) : [])
    ].join("\n");
}

function place(position: unknown, ran: string, buffer: string, lineLabel: (line: number) => string, typed: string): string[] {
    // Postgres counts characters from 1, not UTF-16 units.
    const characters = Array.from(ran);
    if (typeof position !== "number" || !Number.isInteger(position) || position < 1 || position > characters.length + 1) return [];
    const before = characters.slice(0, position - 1);
    const lineStart = before.lastIndexOf("\n") + 1;
    const lineEnd = characters.indexOf("\n", position - 1);
    const start = Math.max(lineStart, position - 1 - CONTEXT);
    const end = Math.min(lineEnd === -1 ? characters.length : lineEnd, position - 1 + CONTEXT);

    const skipped = buffer.slice(0, Math.max(buffer.indexOf(typed), 0)).split("\n").length - 1;
    const label = `${lineLabel(skipped + before.filter(character => character === "\n").length + 1)}: `;
    return [
        label + characters.slice(start, end).join("").replace(/[\t\r]/g, " "),
        " ".repeat(label.length + position - 1 - start) + "^"
    ];
}
