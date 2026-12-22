/* eslint-disable @typescript-eslint/triple-slash-reference */
/// <reference path="./markdown-it-plugins.d.ts" />
import {
    MarkdownParser,
    MarkdownSerializer,
    type MarkdownSerializerState,
    defaultMarkdownParser,
    defaultMarkdownSerializer
} from "prosemirror-markdown";
import markdownIt, { type Token } from "markdown-it";
import markdownItTaskLists from "markdown-it-task-lists";
import markdownItMark from "markdown-it-mark";
import markdownItIns from "markdown-it-ins";

import type { Node } from "prosemirror-model";

import { isImageNode, schema } from "./schema";

/**
 * ProseMirror's MarkdownSerializerState exposes an `out` string property
 * that accumulates the serialised output. The published typings do not
 * include it, so it is declared here, on the class itself.
 */
declare module "prosemirror-markdown" {
    interface MarkdownSerializerState {
        out: string;
    }
}

/** The text of an image's alt, whose formatted parts are tokens of their own. */
function plainText(tokens: Token[]): string {
    return tokens.map(tok => tok.type === "softbreak" || tok.type === "hardbreak"
        ? " "
        : tok.children ? plainText(tok.children) : tok.content).join("");
}

const imageAttrs = (tok: Token) => ({
    src: tok.attrGet("src"),
    title: tok.attrGet("title") || null,
    alt: plainText(tok.children ?? []) || null
});

/** A column's alignment, which markdown-it puts on each of its cells as a style. */
const cellAttrs = (tok: Token) => ({
    align: /^text-align:(left|right|center)$/.exec(tok.attrGet("style") ?? "")?.[1] ?? null
});

const parserTokens: any = {
    ...defaultMarkdownParser.tokens,
    image: { node: "image",
getAttrs: imageAttrs },
    inline_image: { node: "inline_image",
getAttrs: imageAttrs },
    em: { mark: "italic" },
    strong: { mark: "bold" },
    html_inline: { ignore: true,
noCloseToken: true },
    html_block: { ignore: true,
noCloseToken: true },
    s: {
        mark: "strike"
    },
    task_list: {
        block: "task_list"
    },
    task_item: {
        block: "task_item",
        getAttrs: (tok: any) => ({ checked: tok.attrGet("checked") === "true" })
    },
    mark: {
        mark: "highlight"
    },
    ins: {
        mark: "underline"
    },
    table: { block: "table" },
    thead: { ignore: true },
    tbody: { ignore: true },
    tr: { block: "table_row" },
    th: { block: "table_header",
getAttrs: cellAttrs },
    td: { block: "table_cell",
getAttrs: cellAttrs },
    fence: { block: "code_block",
noCloseToken: true,
getAttrs: (tok: Token) => ({ language: tok.info.trim() || null }) }
};

const md = markdownIt({ html: false })
    .use(markdownItTaskLists)
    .use(markdownItMark)
    .use(markdownItIns);

// An image alone in its paragraph is the block `image` node, which is what an
// upload inserts. Any other image — beside text or another image, in a link or
// a heading — is an `inline_image`: the block node does not fit where text
// goes, and the parser dropped the whole paragraph around it. So is the first
// thing in a list item, which has to start with a paragraph.
md.core.ruler.after("inline", "image-to-block", (state) => {
    const tokens = state.tokens;
    for (let i = tokens.length - 1; i >= 0; i--) {
        const children = tokens[i].type === "inline" ? tokens[i].children ?? [] : [];
        if (
            children.length === 1 && children[0].type === "image" &&
            tokens[i - 1]?.type === "paragraph_open" &&
            tokens[i + 1]?.type === "paragraph_close" &&
            tokens[i - 2]?.type !== "list_item_open"
        ) {
            tokens.splice(i - 1, 3, children[0]);
            continue;
        }
        for (const child of children) {
            if (child.type === "image") child.type = "inline_image";
        }
    }
});

// Wrap inline tokens inside table cells into paragraphs to satisfy ProseMirror table cell schema (block+)
md.core.ruler.after("inline", "tables-wrap-paragraphs", (state: any) => {
    const tokens = state.tokens;
    for (let i = tokens.length - 1; i >= 0; i--) {
        if (tokens[i].type === "td_open" || tokens[i].type === "th_open") {
            let closeIndex = i + 1;
            while (closeIndex < tokens.length && tokens[closeIndex].type !== "td_close" && tokens[closeIndex].type !== "th_close") {
                closeIndex++;
            }
            if (closeIndex < tokens.length) {
                const pOpen = new state.Token("paragraph_open", "p", 1);
                pOpen.block = true;
                const pClose = new state.Token("paragraph_close", "p", -1);
                pClose.block = true;

                state.tokens.splice(closeIndex, 0, pClose);
                state.tokens.splice(i + 1, 0, pOpen);
            }
        }
    }
});

/** `true` or `false` for a list item that starts with a task's box, else `undefined`. */
function taskBox(tokens: Token[], itemOpen: number): boolean | undefined {
    const text = tokens[itemOpen + 2];
    if (tokens[itemOpen + 1]?.type !== "paragraph_open" || text?.type !== "inline") return undefined;
    const box = text.children?.[0];
    if (box?.type === "html_inline" && box.content.includes("task-list-item-checkbox")) return box.content.includes("checked");
    // The plugin wants text after the box; a task nobody has typed in has none.
    const empty = /^\[([ xX])\]$/.exec(text.content);
    return empty ? empty[1] !== " " : undefined;
}

// `markdown-it-task-lists` marks a task by a class and an HTML checkbox, which
// the parser ignores; the schema has nodes for them. Its lists hold only tasks,
// so a list where some items have a box is read as one list per run of either
// kind, which is written back as the same list.
md.core.ruler.after("github-task-lists", "task-lists-to-nodes", (state) => {
    const out: Token[] = [];
    const lists: { ordered: boolean, tasks?: boolean }[] = [];
    const items: boolean[] = [];
    state.tokens.forEach((tok, i) => {
        const list = lists[lists.length - 1];
        const runToken = (edge: "open" | "close") =>
            new state.Token(`${list.tasks ? "task" : "bullet"}_list_${edge}`, "ul", edge === "open" ? 1 : -1);
        switch (tok.type) {
            case "ordered_list_open":
                lists.push({ ordered: true });
                break;
            case "bullet_list_open":
                // Opened by its first item, which says of which kind it is.
                lists.push({ ordered: false });
                return;
            case "list_item_open": {
                const checked = taskBox(state.tokens, i);
                const children = state.tokens[i + 2]?.children;
                const isTask = checked !== undefined && !list.ordered;
                if (checked !== undefined && children) {
                    if (children[0].type !== "html_inline") {
                        if (isTask) children.length = 0;
                    } else if (isTask) {
                        children.shift();
                        if (children[0]) children[0].content = children[0].content.replace(/^ /, "");
                    } else {
                        // A numbered list has no tasks here: the box stays text.
                        const box = new state.Token("text", "", 0);
                        box.content = checked ? "[x]" : "[ ]";
                        children[0] = box;
                    }
                }
                items.push(isTask);
                if (!list.ordered && list.tasks !== isTask) {
                    if (list.tasks !== undefined) out.push(runToken("close"));
                    list.tasks = isTask;
                    out.push(runToken("open"));
                }
                if (isTask) {
                    const item = new state.Token("task_item_open", "li", 1);
                    item.attrSet("checked", String(checked));
                    out.push(item);
                    return;
                }
                break;
            }
            case "list_item_close":
                if (items.pop()) {
                    out.push(new state.Token("task_item_close", "li", -1));
                    return;
                }
                break;
            case "bullet_list_close":
                out.push(runToken("close"));
                lists.pop();
                return;
            case "ordered_list_close":
                lists.pop();
                break;
        }
        out.push(tok);
    });
    state.tokens = out;
});

/** What one tokenizer run leaves for its caller. */
interface MarkdownEnv {
    references?: Record<string, unknown>;
    tokens?: Token[];
}

// Tokenizing is most of the work of reading a text, so who wants the tokens
// as well as the document takes them from the same run.
md.core.ruler.push("keep-tokens", (state) => {
    const env: MarkdownEnv = state.env;
    env.tokens = state.tokens;
});

export const markdownParser = new MarkdownParser(schema, md, parserTokens);

/** Letters and digits, which is what a text says; the rest is how it is marked up. */
const WORDS = /[\p{L}\p{N}]+/gu;

/** What a parsed text says: its text, and the URL of every image and link. */
interface MarkdownContent {
    text: string;
    images: string[];
    links: string[];
}

function contentOfTokens(tokens: Token[]): MarkdownContent {
    const content: MarkdownContent = { text: "",
images: [],
links: [] };
    const walk = (toks: Token[]) => {
        for (const tok of toks) {
            if (tok.type === "image" || tok.type === "inline_image") content.images.push(tok.attrGet("src") ?? "");
            else if (tok.type === "link_open") content.links.push(tok.attrGet("href") ?? "");
            else if (tok.children) walk(tok.children);
            else content.text += tok.content;
        }
    };
    walk(tokens);
    return content;
}

function contentOfDoc(doc: Node): MarkdownContent {
    const content: MarkdownContent = { text: "",
images: [],
links: [] };
    doc.descendants(node => {
        if (node.isText) content.text += node.text;
        if (isImageNode(node)) content.images.push(node.attrs.src ?? "");
        for (const mark of node.marks) {
            if (mark.type === schema.marks.link) content.links.push(mark.attrs.href);
        }
    });
    return content;
}

/** Whether `list`, right after `previous`, reads as more of the same list. */
function continuesList(previous: Node | null, list: Node): boolean {
    if (previous?.type !== list.type) return false;
    return list.type === schema.nodes.bullet_list
        || list.type === schema.nodes.task_list
        || (list.type === schema.nodes.ordered_list && list.attrs.order === previous.attrs.order + previous.childCount);
}

/**
 * A document as one string: its blocks, and in them each word with its marks.
 *
 * What Markdown can spell in two ways is left out: the order of marks around
 * the same words, whether a space between them is marked, and where a list
 * ends and one that continues it starts.
 */
function shapeOfDoc(doc: Node): string {
    const shape: string[] = [];
    const walk = (parent: Node) => {
        let marks = "";
        parent.forEach((node, _offset, index) => {
            if (node.isText) {
                const nodeMarks = node.marks.map(mark => JSON.stringify([mark.type.name, mark.attrs])).sort().join();
                for (const part of node.text?.match(/\s+|\S+/g) ?? []) {
                    if (/^\s/.test(part)) {
                        if (shape[shape.length - 1] !== " ") shape.push(" ");
                    } else {
                        if (nodeMarks !== marks) shape.push(`\u0000marks ${nodeMarks}\u0000`);
                        marks = nodeMarks;
                        shape.push(part);
                    }
                }
                return;
            }
            if (continuesList(index > 0 ? parent.child(index - 1) : null, node)) shape.pop();
            else shape.push(`\u0000${node.type.name} ${JSON.stringify(node.attrs)}\u0000`);
            walk(node);
            // The space at the end of a line is no part of it.
            if (shape[shape.length - 1] === " ") shape.pop();
            shape.push("\u0000end\u0000");
        });
    };
    walk(doc);
    return shape.join("");
}

/** The marks a line has for being in a quote or a list. */
const LINE_CONTAINERS = /^[ \t>]*(?:(?:[-*+]|\d+[.)])[ \t]+)*/;

/**
 * Whether a text starts with YAML front matter. To Markdown that is a rule and
 * a heading, and it is written back as those.
 */
function hasFrontMatter(source: string): boolean {
    const [first, second, ...rest] = source.split(/\r?\n/);
    if (first.trimEnd() !== "---" || !second?.trim()) return false;
    const end = rest.findIndex(line => /^(?:---|\.\.\.)\s*$/.test(line));
    return end >= 0 && [second, ...rest.slice(0, end)].some(line => /^[\w.-]+[ \t]*:/.test(line));
}

/**
 * The start of a line that is one of its own in a dialect Markdown does not
 * know: a formula, a directive, a template tag, a footnote, an abbreviation, a
 * callout, a table of contents.
 */
const DIALECT_LINE = /^(?:\$\$|:::|\+\+\+|!!!|\?\?\?|%%|\{[%{:]|\\begin\{|\[\^[^\]\n]+\]:|\*\[[^\]\n]+\]:|\[![\w-]+\]|\[toc\])/i;

/** The wiki links of a text, and its formulas that have a command in them. */
function dialectInline(source: string): string[] {
    const wikiLinks: string[] = source.match(/\[\[[^[\]\n]+\]\](?![(\[])/g) ?? [];
    const formulas = source.split("\n").flatMap(line => line.split("$").slice(1, -1))
        .filter(formula => /\\[a-zA-Z]/.test(formula))
        .map(formula => `$${formula}$`);
    return [...wikiLinks, ...formulas];
}

/**
 * Whether the dialect markup of `source` is in `written` as it was. To
 * Markdown it is text: its lines are joined and its brackets escaped, which
 * says the same in Markdown and nothing in the dialect.
 */
function dialectsKept(source: string, written: string): boolean {
    if (hasFrontMatter(source)) return false;
    if (dialectInline(source).some(markup => !written.includes(markup))) return false;
    const linesOf = (text: string) => text.split(/\r?\n/).map(line => line.replace(LINE_CONTAINERS, "").trimEnd());
    const dialectLines = linesOf(source).filter(line => DIALECT_LINE.test(line));
    if (dialectLines.length === 0) return true;
    const writtenLines = new Set(linesOf(written));
    return dialectLines.every(line => writtenLines.has(line));
}

/**
 * Whether the visual editor can hold everything a text says.
 *
 * It writes back only what it parsed, so opening a text it cannot hold and
 * editing one word deletes the rest. Such a text is edited as Markdown.
 *
 * What the tokenizer read is compared with the document made of it: the same
 * text, every image and every link. The document is compared with what is read
 * from the text it is written as. And the source is compared with that text,
 * for what the tokenizer itself leaves out (the cells of a row longer than its
 * table's header, a link definition nothing uses) and for the markup of
 * dialects it takes for text.
 */
export function visualEditorKeeps(source: string): boolean {
    const env: MarkdownEnv = {};
    const doc = markdownParser.parse(source, env);
    const parsed = contentOfTokens(env.tokens ?? []);
    const kept = contentOfDoc(doc);

    const withoutSpace = (text: string) => text.replace(/\s+/g, "");
    if (withoutSpace(parsed.text) !== withoutSpace(kept.text)) return false;
    if (parsed.images.join("\n") !== kept.images.join("\n")) return false;
    const keptLinks = new Set(kept.links);
    if (parsed.links.some(href => !keptLinks.has(href))) return false;

    const written = markdownSerializer.serialize(doc);
    if (!dialectsKept(source, written)) return false;
    if (written !== source.trimEnd()) {
        const reopened = markdownParser.parse(written);
        if (!reopened.eq(doc) && shapeOfDoc(reopened) !== shapeOfDoc(doc)) return false;
    }

    // As it is written back, and as it reads: `&copy;` is written `©`, and a
    // `%C3%A9` in a URL may have been typed as `é`. A reference's name is
    // markup; the link it stands for is in the document.
    const haystack = [
        written,
        md.utils.unescapeAll(written),
        md.utils.lib.mdurl.decode(written, ""),
        ...Object.keys(env.references ?? {})
    ].join("\n").toLowerCase();
    const keptWords = new Set(haystack.match(WORDS));
    // A list renumbers its items.
    const words = md.utils.unescapeAll(source.replace(/^[ \t>]*\d+[.)][ \t]/gm, "")).toLowerCase().match(WORDS) ?? [];
    // `includes` for a word that markup splits: `foo**bar**` reads `foobar`.
    return [...new Set(words)].every(word => keptWords.has(word) || haystack.includes(word));
}

function imageMarkdown(state: MarkdownSerializerState, node: Node): string {
    const rawSrc: string = node.attrs.src || "";
    const src = rawSrc.replace(/ /g, "%20");
    return "![" + state.esc(node.attrs.alt || "") + "](" + src.replace(/[\(\)]/g, "\\$&") +
        (node.attrs.title ? ' "' + node.attrs.title.replace(/"/g, '\\"') + '"' : "") + ")";
}

export const markdownSerializer = new MarkdownSerializer(
    {
        ...defaultMarkdownSerializer.nodes,
        // Use "-" as bullet character to match markdown-it output and prevent
        // serialization round-trip from changing "- " to "* " and dirtying the form.
        bullet_list(state, node) {
            state.renderList(node, "  ", () => "- ");
        },
        list_item(state, node, parent) {
            const start = state.out.length;
            state.renderContent(node);
            // The box of a numbered list's item is text here, and brackets in
            // text are escaped, which would make it one everywhere else too.
            if (parent.type === schema.nodes.ordered_list) {
                state.out = state.out.slice(0, start) + state.out.slice(start).replace(/^\\\[([ xX])\\\](?=\s|$)/, "[$1]");
            }
        },
        // Add custom serialization for task lists
        task_list(state, node) {
            state.renderList(node, "  ", () => "- ");
        },
        task_item(state, node) {
            state.write(`[${node.attrs.checked ? "x" : " "}] `);
            state.renderContent(node);
        },
        code_block(state, node) {
            // A fence is longer than any inside it, and an info line can hold a
            // backtick only after tildes.
            const info: string = node.attrs.language ?? "";
            const mark = info.includes("`") ? "~" : "`";
            const longest = Math.max(2, ...(node.textContent.match(mark === "~" ? /~+/g : /`+/g) ?? []).map(run => run.length));
            const fence = state.repeat(mark, longest + 1);
            state.write(fence + info + "\n");
            state.text(node.textContent, false);
            state.write("\n");
            state.write(fence);
            state.closeBlock(node);
        },
        horizontal_rule(state, node) {
            state.write(node.attrs.markup || "---");
            state.closeBlock(node);
        },
        image(state, node) {
            state.write(imageMarkdown(state, node));
            state.closeBlock(node);
        },
        inline_image(state, node) {
            // `text`, not `write`: inside a line, `write` puts the blank line the
            // block before is owed into the middle of this one.
            state.text(imageMarkdown(state, node), false);
        },
        hard_break(state, node, parent, index) {
            // Not after the line's last text, where a break is not one. `text`
            // for the reason above.
            for (let i = index + 1; i < parent.childCount; i++) {
                if (parent.child(i).type !== node.type) {
                    state.text("\\\n", false);
                    return;
                }
            }
        },
        table(state, node) {
            // The internal `.out` accumulator, declared on the class above.
            const stateInternal = state;
            node.forEach((row, _, i) => {
                row.forEach((cell, _, j) => {
                    if (j === 0) state.write("| ");
                    else state.write(" ");

                    // Capture cell content by tracking state.out length.
                    // This avoids monkey-patching state.write which loses
                    // flushClose/delim handling and can produce "undefined" text.
                    const startLen = stateInternal.out.length;
                    let first = true;
                    cell.forEach((block) => {
                        if (!first) stateInternal.out += "<br>";
                        // An uploaded image is a block, with no content to render.
                        if (block.type.name === "image") state.write(imageMarkdown(state, block));
                        else state.renderInline(block);
                        first = false;
                    });
                    const cellContent = stateInternal.out.slice(startLen);
                    // Remove the rendered content from state.out; we'll re-add it escaped
                    stateInternal.out = stateInternal.out.slice(0, startLen);
                    state.write(cellContent.replace(/\|/g, "\\|").replace(/\\\n/g, "<br>").replace(/\n/g, " "));
                    state.write(" |");
                });
                state.write("\n");
                if (i === 0) {
                    row.forEach((cell, _, j) => {
                        const { align } = cell.attrs;
                        const rule = `${align === "left" || align === "center" ? ":" : ""}---${align === "right" || align === "center" ? ":" : ""}`;
                        state.write(j === 0 ? `|${rule}|` : `${rule}|`);
                    });
                    state.write("\n");
                }
            });
            state.closeBlock(node);
        },
        table_row() {},
        table_cell() {},
        table_header() {}
    },
    {
        ...defaultMarkdownSerializer.marks,
        bold: defaultMarkdownSerializer.marks.strong,
        italic: defaultMarkdownSerializer.marks.em,
        strike: { open: "~~",
close: "~~",
mixable: true,
expelEnclosingWhitespace: true },
        highlight: { open: "==",
close: "==",
mixable: true,
expelEnclosingWhitespace: true },
        underline: { open: "++",
close: "++",
mixable: true,
expelEnclosingWhitespace: true },
        link: {
            ...defaultMarkdownSerializer.marks.link,
            close(state: any, mark, parent, index) {
                const inAutolink = state.inAutolink;
                state.inAutolink = undefined;
                const href = mark.attrs.href.replace(/ /g, "%20");
                return inAutolink ? ">"
                    : "](" + href.replace(/[\(\)"]/g, "\\$&") + (mark.attrs.title ? ` "${mark.attrs.title.replace(/"/g, '\\"')}"` : "") + ")";
            }
        },
        // textStyle (colored text from HTML) has no markdown equivalent — emit content as-is
        textStyle: { open: "",
close: "",
mixable: true,
expelEnclosingWhitespace: true }
    }
);
export const parser = markdownParser;
export const serializer = markdownSerializer;
