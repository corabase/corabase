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

import { schema } from "./schema";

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
    th: { block: "table_header" },
    td: { block: "table_cell" }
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

export const markdownParser = new MarkdownParser(schema, md, parserTokens);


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
        // Add custom serialization for task lists
        task_list(state, node) {
            state.renderList(node, "  ", () => "- ");
        },
        task_item(state, node) {
            state.write(`[${node.attrs.checked ? "x" : " "}] `);
            state.renderContent(node);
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
                        state.write(j === 0 ? "|---|" : "---|");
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
