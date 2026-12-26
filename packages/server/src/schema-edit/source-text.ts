/**
 * Byte-preserving edits of a TypeScript module's text.
 *
 * The schema editor parses with ts-morph to find positions, and writes by
 * splicing text at those positions — never through ts-morph's manipulation
 * API, which reformats what it touches. Everything outside a spliced range is
 * the file as it was: comments, blank lines, trailing commas, quote style.
 *
 * The list helpers edit the members of an object literal (`columns`,
 * `relations`, a `defineTable` config), the elements of an array literal
 * (`rls` rules) or the names of an import, in the layout they are written in:
 * one member per line, several on a line, or all on one. A member owns the
 * comments that can only be about it; one that could be about its neighbour,
 * or about a group of members, is nobody's and stays where it is.
 */
import { ts, type Node } from "ts-morph";

/** One replacement of `[start, end)` by `text`. */
export interface TextEdit {
    start: number;
    end: number;
    text: string;
}

/** Apply non-overlapping edits to `text`. */
export function applyEdits(text: string, edits: readonly TextEdit[]): string {
    const sorted = [...edits].sort((a, b) => b.start - a.start || b.end - a.end);
    let out = text;
    let floor = Number.POSITIVE_INFINITY;
    for (const edit of sorted) {
        if (edit.end > floor) throw new Error("Overlapping source edits.");
        out = out.slice(0, edit.start) + edit.text + out.slice(edit.end);
        floor = edit.start;
    }
    return out;
}

/** The offset of the first character of the line holding `pos`. */
export function lineStart(text: string, pos: number): number {
    return pos <= 0 ? 0 : text.lastIndexOf("\n", pos - 1) + 1;
}

/** The offset of the `\n` ending the line holding `pos` (or the end of the text). */
export function lineEnd(text: string, pos: number): number {
    const end = text.indexOf("\n", pos);
    return end === -1 ? text.length : end;
}

/** The whitespace a line starts with. */
export function indentAt(text: string, pos: number): string {
    const start = lineStart(text, pos);
    return /^[ \t]*/.exec(text.slice(start))?.[0] ?? "";
}

/** Whether only spaces and tabs stand between `from` and `to`. */
const blankBetween = (text: string, from: number, to: number): boolean => /^[ \t]*$/.test(text.slice(from, to));

/** Whether a line ends at `pos`: a newline (`\n` or `\r\n`), or the end of the text. */
const endsLine = (text: string, pos: number): boolean => pos >= text.length || text[pos] === "\n" || text.startsWith("\r\n", pos);

/** Past the spaces and tabs at `pos`. */
function pastSpaces(text: string, pos: number): number {
    let at = pos;
    while (text[at] === " " || text[at] === "\t") at++;
    return at;
}

/** Before the spaces and tabs that end at `pos`. */
function beforeSpaces(text: string, pos: number): number {
    let at = pos;
    while (at > 0 && (text[at - 1] === " " || text[at - 1] === "\t")) at--;
    return at;
}

const NEWLINE = /\n/g;
const newlinesBetween = (text: string, from: number, to: number): number => text.slice(from, to).match(NEWLINE)?.length ?? 0;

/**
 * The lines of a piece of source (0 the first) that begin inside a template
 * literal: their leading spaces are part of the string, not indentation.
 */
function templateLines(source: string): ReadonlySet<number> {
    const lines = new Set<number>();
    if (!source.includes("`") || !source.includes("\n")) return lines;
    // A piece is a member of an object, an element of an array or an
    // expression; the wrapping it parses in is the one it is.
    const wrappings = [["({", "\n})"], ["[", "\n]"], ["(", "\n)"]] as const;
    const fits = wrappings.find(([before, after]) =>
        ts.transpileModule(before + source + after, { reportDiagnostics: true }).diagnostics?.length === 0) ?? wrappings[0];
    const parsed = ts.createSourceFile("piece.ts", fits[0] + source + fits[1], ts.ScriptTarget.Latest, true);
    const visit = (node: ts.Node): void => {
        if (ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node)) {
            const first = parsed.getLineAndCharacterOfPosition(node.getStart(parsed)).line;
            const last = parsed.getLineAndCharacterOfPosition(node.getEnd()).line;
            for (let line = first + 1; line <= last; line++) lines.add(line);
        }
        ts.forEachChild(node, visit);
    };
    visit(parsed);
    return lines;
}

/**
 * Source whose continuation lines are indented by `from`, indented by `to`
 * instead. The first line is placed by the caller; a line inside a template
 * literal is part of a string and stays as it is.
 */
export function shift(source: string, from: string, to: string): string {
    if (from === to || !source.includes("\n")) return source;
    const verbatim = templateLines(source);
    return source.split("\n").map((line, index) => {
        if (index === 0 || verbatim.has(index) || line === "" || line === "\r") return line;
        return line.startsWith(from) ? to + line.slice(from.length) : line;
    }).join("\n");
}

/**
 * Text printed at indentation 0, shifted so its continuation lines sit under
 * a line indented by `indent`. The first line is placed by the caller.
 */
export function reindent(printed: string, indent: string): string {
    return shift(printed, "", indent);
}

/** The indentation one level deeper than `indent`, in its own unit (four spaces, or a tab). */
export function deeper(indent: string): string {
    return indent + (indent.includes("\t") ? "\t" : "    ");
}

/** A comment between two tokens. */
interface Comment {
    start: number;
    end: number;
    /** `// …`: whatever follows it must be on another line. */
    line: boolean;
}

/** The comments, and the comma, between two tokens: nothing else can stand there. */
function gapOf(text: string, from: number, to: number): { comments: Comment[]; comma?: number } {
    const comments: Comment[] = [];
    let comma: number | undefined;
    let at = from;
    while (at < to) {
        if (text.startsWith("//", at)) {
            let end = lineEnd(text, at);
            if (text[end - 1] === "\r") end--;
            comments.push({ start: at, end, line: true });
            at = end;
        } else if (text.startsWith("/*", at)) {
            const close = text.indexOf("*/", at + 2);
            const end = close === -1 ? to : close + 2;
            comments.push({ start: at, end, line: false });
            at = end;
        } else {
            if (text[at] === "," && comma === undefined) comma = at;
            at++;
        }
    }
    return { comments, ...(comma !== undefined ? { comma } : {}) };
}

/** An object or array literal and its members, as the list helpers see it. */
export interface ListShape {
    /** Offset just after the opening bracket. */
    open: number;
    /** Offset of the closing bracket. */
    close: number;
    /** The members, in order. */
    items: readonly Node[];
}

/** The list shape of an object literal's properties, an array literal's elements or an import's names. */
export function listShape(container: Node, items: readonly Node[]): ListShape {
    return { open: container.getStart() + 1, close: container.getEnd() - 1, items };
}

/**
 * Where the comments directly above (or directly before) a token begin: from
 * `boundary`, the end of what precedes it. A comment on the line of what
 * precedes belongs to that, and one a blank line away belongs to nothing.
 */
function leadOf(text: string, boundary: number, start: number, comments: readonly Comment[]): { above: number; inline: number } {
    let above = start;
    let inline = start;
    for (const comment of [...comments].reverse()) {
        const apart = newlinesBetween(text, comment.end, above);
        if (apart > 1) break;
        if (apart === 0 && above === inline) {
            // On the token's own line, or on the line of the comment above it.
            above = inline = comment.start;
            continue;
        }
        if (newlinesBetween(text, boundary, comment.start) === 0) break;
        above = comment.start;
    }
    return { above, inline };
}

/** A member and what is its own around it. */
interface ItemSpan {
    /** The member's own start: its comments', or its first token's. */
    start: number;
    /** Where the comments above it begin, its own or not: what goes before it goes before them. */
    above: number;
    /** The member's first token, the comments beside it on its line included. */
    inline: number;
    itemStart: number;
    itemEnd: number;
    /** The comma after it. */
    comma?: number;
    /** Past its comma and its own comments. */
    end: number;
    /** Past everything on the line it ends on that is a comment. */
    tail: number;
    /** The last comment before `tail` runs to the end of its line. */
    tailIsLine: boolean;
    /** Its own comments after it, with the space before each. */
    trail: string;
    trailIsLine: boolean;
}

function spanOf(text: string, list: ListShape, index: number): ItemSpan {
    const { items } = list;
    const item = items[index];
    const itemStart = item.getStart();
    const itemEnd = item.getEnd();
    const previousEnd = index === 0 ? list.open : items[index - 1].getEnd();
    const nextStart = index < items.length - 1 ? items[index + 1].getStart() : undefined;

    const before = gapOf(text, previousEnd, itemStart);
    const boundary = index > 0 && before.comma !== undefined ? before.comma + 1 : previousEnd;
    const { above, inline } = leadOf(text, boundary, itemStart, before.comments.filter(comment => comment.start >= boundary));

    const sharesWithNext = nextStart !== undefined && newlinesBetween(text, itemEnd, nextStart) === 0;
    const sharesWithPrevious = index > 0 && newlinesBetween(text, previousEnd, itemStart) === 0;

    const after = gapOf(text, itemEnd, nextStart ?? list.close);
    const separated = after.comma !== undefined ? after.comma + 1 : itemEnd;
    let end = separated;
    let tail = separated;
    let tailIsLine = false;
    let trail = "";
    let trailIsLine = false;
    for (const comment of after.comments) {
        const beforeComma = after.comma !== undefined && comment.start < after.comma;
        if (!beforeComma && newlinesBetween(text, separated, comment.start) > 0) break;
        // Beside the next member, on its line: the next member's.
        if (!beforeComma && nextStart !== undefined && newlinesBetween(text, comment.end, nextStart) === 0) break;
        tail = Math.max(tail, comment.end);
        tailIsLine = comment.line;
        // At the end of a line several members share, it may be about any of them.
        if (!beforeComma && sharesWithPrevious && endsLine(text, pastSpaces(text, comment.end))) break;
        end = Math.max(end, comment.end);
        const space = text.slice(beforeSpaces(text, comment.start), comment.start);
        trail += (space || " ") + text.slice(comment.start, comment.end);
        trailIsLine = comment.line;
    }
    return {
        start: sharesWithNext ? inline : above,
        above, inline, itemStart, itemEnd,
        ...(after.comma !== undefined ? { comma: after.comma } : {}),
        end, tail, tailIsLine, trail, trailIsLine
    };
}

/** Whether nothing but its comments stands before a member on its line. */
const startsLine = (text: string, list: ListShape, span: ItemSpan): boolean =>
    lineStart(text, span.above) >= list.open && blankBetween(text, lineStart(text, span.above), span.above);

/** A member as it is placed: its text, what follows its comma, and the indentation it is written at. */
export interface ListMember {
    /** Its own leading comments and its text. */
    text: string;
    /** Its comments after the comma, the space before them included. */
    trail: string;
    /** The indentation its continuation lines are written at. */
    indent: string;
}

/**
 * Insert `member` (printed at indentation 0, or taken by {@link takeListItem})
 * at `index` of the list.
 *
 * @param emptyStyle How an empty list is written to: `"lines"` opens it onto
 *   its own lines (an object holding columns), `"inline"` keeps it on one.
 */
export function insertListItem(text: string, list: ListShape, index: number, member: string | ListMember, emptyStyle: "lines" | "inline"): TextEdit[] {
    const { items } = list;
    const placed: ListMember = typeof member === "string" ? { text: member, trail: "", indent: "" } : member;
    const at = (indent: string): string => shift(placed.text, placed.indent, indent);
    const ownLines = /^(?:\/\/|\/\*(?:(?!\*\/)[^])*\*\/[ \t]*\r?\n)/.test(placed.text);
    const trailIsLine = placed.trail.trimStart().includes("//");
    const closeIndent = indentAt(text, list.open - 1);

    if (items.length === 0) {
        const { comments } = gapOf(text, list.open, list.close);
        const start = comments.length > 0 ? comments[comments.length - 1].end : list.open;
        if (emptyStyle === "lines" || ownLines || trailIsLine || text.slice(list.open, list.close).includes("\n")) {
            const indent = deeper(closeIndent);
            return [{ start, end: list.close, text: `\n${indent}${at(indent)}${placed.trail}\n${closeIndent}` }];
        }
        const padded = text[list.open - 1] === "{" || comments.length > 0;
        return [{ start, end: list.close, text: padded ? ` ${at(closeIndent)}${placed.trail} ` : at(closeIndent) + placed.trail }];
    }

    if (index < items.length) {
        const anchor = spanOf(text, list, index);
        const indent = indentAt(text, anchor.itemStart);
        if (startsLine(text, list, anchor)) {
            const start = lineStart(text, anchor.above);
            return [{ start, end: start, text: `${indent}${at(indent)},${placed.trail}\n` }];
        }
        const opened = ownLines ? `\n${indent}` : "";
        return [{
            start: anchor.inline,
            end: anchor.inline,
            text: `${opened}${at(indent)},${placed.trail}${trailIsLine || ownLines ? `\n${indent}` : " "}`
        }];
    }

    const last = spanOf(text, list, items.length - 1);
    const indent = indentAt(text, last.itemStart);
    const closesLine = trailIsLine && newlinesBetween(text, last.tail, list.close) === 0 ? `\n${closeIndent}` : "";
    if (last.tailIsLine || startsLine(text, list, last) || startsLine(text, list, spanOf(text, list, 0))) {
        const line = `\n${indent}${at(indent)}${last.comma !== undefined ? "," : ""}${placed.trail}${closesLine}`;
        if (last.comma !== undefined) return [{ start: last.tail, end: last.tail, text: line }];
        // No trailing comma: one after the last member, the new member on the
        // line after it (and after a comment that ends the last member's line).
        if (last.tail === last.itemEnd) return [{ start: last.itemEnd, end: last.itemEnd, text: `,${line}` }];
        return [{ start: last.itemEnd, end: last.itemEnd, text: "," }, { start: last.tail, end: last.tail, text: line }];
    }
    const start = last.comma ?? last.tail;
    return [{ start, end: start, text: `,${ownLines ? `\n${indent}` : " "}${at(indent)}${placed.trail}${closesLine}` }];
}

/** Take out `[start, end)`: the whole lines when it is alone on them, or its place on a line it shares. */
function cut(text: string, start: number, end: number): TextEdit {
    const line = lineStart(text, start);
    const after = pastSpaces(text, end);
    if (endsLine(text, after)) {
        if (blankBetween(text, line, start)) return { start: line, end: Math.min(text.length, lineEnd(text, after) + 1), text: "" };
        return { start: beforeSpaces(text, start), end, text: "" };
    }
    return after > end ? { start, end: after, text: "" } : { start: beforeSpaces(text, start), end, text: "" };
}

/** Remove the member at `index` of the list, with its own comments and its separator. */
export function removeListItem(text: string, list: ListShape, index: number): TextEdit[] {
    const span = spanOf(text, list, index);
    const previous = index > 0 ? spanOf(text, list, index - 1) : undefined;
    // On lines of its own it goes with them, and the comma before it stays:
    // that line is another member's.
    const lastOnLine = previous?.comma !== undefined && span.comma === undefined && index === list.items.length - 1 && !startsLine(text, list, span);
    if (!lastOnLine || previous?.comma === undefined) return [cut(text, span.start, span.end)];
    if (blankBetween(text, previous.comma + 1, span.start)) {
        return blankBetween(text, lineStart(text, previous.comma), previous.comma)
            ? [cut(text, previous.comma, span.end)]
            : [{ start: previous.comma, end: span.end, text: "" }];
    }
    return [{ start: previous.comma, end: previous.comma + 1, text: "" }, cut(text, span.start, span.end)];
}

/** The member at `index` as written, with its own comments, for moving it. */
export function takeListItem(text: string, list: ListShape, index: number): ListMember {
    const span = spanOf(text, list, index);
    return { text: text.slice(span.start, span.itemEnd), trail: span.trail, indent: indentAt(text, span.itemStart) };
}

/** Replace a node's text by `printed` (indentation 0), aligned under the line it sits on. */
export function replaceNode(text: string, node: Node, printed: string): TextEdit {
    return { start: node.getStart(), end: node.getEnd(), text: reindent(printed, indentAt(text, node.getStart())) };
}

/** Where a statement begins, the comments directly above it included. */
export function statementStart(text: string, statement: Node, previousEnd: number): number {
    const start = statement.getStart();
    return leadOf(text, previousEnd, start, gapOf(text, previousEnd, start).comments).above;
}

/** Past a statement and the comments that end its line: where a line placed after it begins. */
export function statementTail(text: string, statement: Node): number {
    const end = statement.getEnd();
    const rest = /^(?:[ \t]*\/\*(?:(?!\*\/)[^\n])*\*\/)*(?:[ \t]*\/\/[^\r\n]*)?/.exec(text.slice(end))?.[0] ?? "";
    return endsLine(text, pastSpaces(text, end + rest.length)) ? end + rest.length : end;
}

/**
 * Remove a whole statement from a module, with the comments that are its own:
 * those directly above it, and the one that ends its line. What stands above a
 * module's first statement is the module's, and stays.
 */
export function removeStatement(text: string, statement: Node, previousEnd: number): TextEdit {
    const edit = cut(text, previousEnd === 0 ? statement.getStart() : statementStart(text, statement, previousEnd), statementTail(text, statement));
    // Between two blank lines, take one of them too, so no gap of two is left.
    const blankLineAt = (pos: number): number | undefined => {
        const at = pastSpaces(text, pos);
        return at < text.length && endsLine(text, at) ? lineEnd(text, at) + 1 : undefined;
    };
    const wholeLines = edit.start === lineStart(text, edit.start) && (edit.end === lineStart(text, edit.end));
    const blankBefore = wholeLines && edit.start > 0 && blankLineAt(lineStart(text, edit.start - 1)) === edit.start;
    const next = wholeLines ? blankLineAt(edit.end) : undefined;
    return blankBefore && next !== undefined ? { ...edit, end: next } : edit;
}
