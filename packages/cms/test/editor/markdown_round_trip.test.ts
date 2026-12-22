/**
 * @jest-environment jsdom
 */
import { describe, expect, it } from "@jest/globals";
import { DOMParser, DOMSerializer } from "prosemirror-model";
import { EditorState } from "prosemirror-state";
import { markdownParser, markdownSerializer, visualEditorKeeps } from "../../src/editor/markdown";
import { parseSanitizedHtml } from "../../src/editor/sanitize-html";
import { schema } from "../../src/editor/schema";

/**
 * What the editor reads from a text, it writes back.
 *
 * The markdown editor parses the stored text into a document and writes the
 * document back on the first edit, so anything the parser drops is deleted
 * from the row by an edit somewhere else in the text.
 */

const reopen = (markdown: string) => markdownSerializer.serialize(markdownParser.parse(markdown));

/** The text as the editor writes it, checked to stay so when it is opened again. */
function written(markdown: string): string {
    const once = reopen(markdown);
    expect(reopen(once)).toBe(once);
    return once;
}

describe("images beside other content", () => {
    it.each([
        ["inside a sentence", "Intro.\n\nSee ![logo](https://x.co/a.png) here for details.\n\nEnd."],
        ["two on a line", "![a](https://x.co/a.png) ![b](https://x.co/b.png)\n\nEnd."],
        ["linked", "[![badge](https://x.co/b.svg)](https://x.co)\n\nEnd."],
        ["two linked badges and text", "[![a](https://x.co/a.svg)](https://x.co/a) [![b](https://x.co/b.svg)](https://x.co/b) build status"],
        ["in a heading", "# Title ![a](https://x.co/a.png)\n\nEnd."],
        ["in a table cell", "| A | B |\n|---|---|\n| ![a](https://x.co/a.png) | text |\n| see ![b](https://x.co/b.png) ok | d |\n"],
        ["in a quote", "> See ![a](https://x.co/a.png)\n>\n> ![b](https://x.co/b.png)"],
        ["in bold text", "**bold ![a](https://x.co/a.png) text**"],
        ["with a title and a storage reference", "See ![a \\[1\\]](corabase-storage:posts/a.png \"The \\\"title\\\"\") here"],
        ["on its own", "Before\n\n![a](https://x.co/a.png)\n\nAfter"]
    ])("keeps an image %s", (_where, markdown) => {
        expect(written(markdown)).toBe(markdown);
    });

    it("keeps an image and the caption on the line below it", () => {
        // A single line break is a space in markdown.
        expect(written("![a](https://x.co/a.png)\nCaption text\n\nEnd.")).toBe("![a](https://x.co/a.png) Caption text\n\nEnd.");
    });

    it("keeps an image in a list item, alone or in a sentence", () => {
        expect(written("- one\n- ![a](https://x.co/a.png)\n- see ![b](https://x.co/b.png) ok\n- four"))
            .toBe("- one\n\n- ![a](https://x.co/a.png)\n\n- see ![b](https://x.co/b.png) ok\n\n- four");
    });

    it("keeps the whole alt text when part of it is formatted", () => {
        expect(written("![the *red* `door`](https://x.co/a.png)")).toBe("![the red door](https://x.co/a.png)");
    });
});

describe("line breaks", () => {
    it.each([
        ["the first paragraph", "one\\\ntwo\n\nEnd."],
        ["a later paragraph", "Intro.\n\none\\\ntwo\\\nthree\n\nEnd."],
        ["a heading's paragraph", "# Title\n\none\\\ntwo"],
        ["a quote", "> Intro.\n>\n> one\\\n> two"],
        ["a list item", "- one\n\n- two\\\n  three"]
    ])("keeps a line break in %s", (_where, markdown) => {
        expect(written(markdown)).toBe(markdown);
    });

    it("writes one in a table cell as the break a cell can hold", () => {
        const { doc, paragraph, table, table_row: row, table_header: header, table_cell: cell, hard_break: br } = schema.nodes;
        const text = (...content: string[]) => paragraph.create(null, content.flatMap((t, i) => i ? [br.create(), schema.text(t)] : [schema.text(t)]));
        expect(markdownSerializer.serialize(doc.create(null, [table.create(null, [
            row.create(null, [header.create(null, [text("A")])]),
            row.create(null, [cell.create(null, [text("one", "two")])])
        ])]))).toBe("| A |\n|---|\n| one<br>two |\n");
    });
});

describe("task lists", () => {
    const tasksIn = (markdown: string) => {
        const tasks: [string, boolean][] = [];
        markdownParser.parse(markdown).descendants(node => {
            if (node.type.name === "task_item") tasks.push([node.firstChild?.textContent ?? "", node.attrs.checked]);
        });
        return tasks;
    };

    it("reads each item with its box, and writes both back", () => {
        const markdown = "- [ ] todo\n\n- [x] **done**";
        expect(tasksIn(markdown)).toEqual([["todo", false], ["done", true]]);
        expect(written(markdown)).toBe(markdown);
    });

    it("reads the ways a box is written", () => {
        expect(tasksIn("* [X] a\n* [x] b\n* [ ] c")).toEqual([["a", true], ["b", true], ["c", false]]);
        // A new task nobody has typed in yet.
        expect(tasksIn("- [ ] \n- [x]")).toEqual([["", false], ["", true]]);
    });

    it("keeps tasks inside a task, a list and a quote", () => {
        const markdown = "- [ ] outer\n\n  - [x] inner\n\n- [x] with ![a](https://x.co/a.png)\n\n> - plain\n>\n>   - [x] nested";
        expect(tasksIn(markdown)).toEqual([["outer", false], ["inner", true], ["with ", true], ["nested", true]]);
        expect(written(markdown)).toBe(markdown);
    });

    it("keeps the boxes of a list where only some items have one", () => {
        const markdown = "- [x] done\n\n- plain\n\n- [ ] todo";
        expect(tasksIn(markdown)).toEqual([["done", true], ["todo", false]]);
        expect(written(markdown)).toBe(markdown);
    });

    it("keeps the boxes of a numbered list, which has no tasks in the editor, as text", () => {
        const markdown = "1. [x] done\n\n2. [ ] todo";
        expect(written(markdown)).toBe(markdown);
    });

    it("leaves a bracket somebody typed as the text it is", () => {
        expect(written("- \\[x\\] not a task")).toBe("- \\[x\\] not a task");
        expect(tasksIn("- \\[x\\] not a task")).toEqual([]);
    });
});

describe("code blocks and tables", () => {
    it.each([
        ["language", "```ts\nconst a = 1;\n```"],
        ["whole info line", "```tsx title=\"app.tsx\" {1,3}\n<App/>\n```"],
        ["language, around a fence of its own", "````md\n```ts\n```\n````"]
    ])("keeps a code block's %s", (_what, markdown) => {
        expect(written(markdown)).toBe(markdown);
    });

    it("keeps an info line that holds a backtick, which only a tilde fence can", () => {
        expect(written("~~~ a`b\n~~~~ x\n~~~")).toBe("~~~~~a`b\n~~~~ x\n~~~~~");
    });

    it("keeps the alignment of a table's columns", () => {
        const markdown = "| A | B | C | D |\n|:---|---:|:---:|---|\n| 1 | 2 | 3 | 4 |\n";
        expect(written(markdown)).toBe(markdown);
        // And shows it.
        const cell = markdownParser.parse(markdown).child(0).child(1).child(1);
        const { dom } = DOMSerializer.renderSpec(document, cell.type.spec.toDOM!(cell));
        expect((dom as HTMLElement).style.textAlign).toBe("right");
    });
});

describe("the image node uploads and stored documents use", () => {
    const image = schema.nodes.image.create({ src: "https://x.co/a.png" });

    it("is still what an image on its own reads as", () => {
        const doc = markdownParser.parse("Before\n\n![a](https://x.co/a.png)\n\nAfter");
        expect(doc.child(1).type.name).toBe("image");
    });

    it("still goes in at a position in a paragraph", () => {
        const state = EditorState.create({ doc: markdownParser.parse("Hello world") });
        const next = state.apply(state.tr.replaceWith(6, 6, image));
        expect(markdownSerializer.serialize(next.doc)).toBe("Hello\n\n![](https://x.co/a.png)\n\n world");
    });

    it("stays inside its line when the line is cut and pasted", () => {
        const html = document.createElement("div");
        const line = markdownParser.parse("See ![a](https://x.co/a.png) here");
        html.appendChild(DOMSerializer.fromSchema(schema).serializeFragment(line.content, { document }));
        const pasted = DOMParser.fromSchema(schema).parse(parseSanitizedHtml(html.innerHTML));
        expect(pasted.toJSON()).toEqual(line.toJSON());
    });

    it("is written when it was put in a table cell", () => {
        const table = markdownParser.parse("| A |\n|---|\n| text |\n");
        const state = EditorState.create({ doc: table });
        let end = 0;
        state.doc.descendants((node, pos) => {
            if (node.isText && node.text === "text") end = pos + node.nodeSize;
        });
        const next = state.apply(state.tr.replaceWith(end, end, image));
        expect(markdownSerializer.serialize(next.doc)).toContain("| text<br>![](https://x.co/a.png)");
    });
});

describe("whether the visual editor can hold a text", () => {
    it.each([
        ["prose", "# Title\n\nSome *formatted* text, foo**bar**, `code`, &copy; and caf&eacute; <kbd>K</kbd>.\nA second line.\n\n<!-- more -->"],
        ["lists", "1. one\n1. two\n   - [x] three\n\n3) four"],
        ["images and links", "[![a *b*](https://x.co/%C3%A9.png \"T\")](https://x.co/caf\u00e9) [ref][Some Name] <https://x.co>\n\n[some name]: https://x.co/ref \"Ref\""],
        ["markup in another order", "**[bold link](https://x.co)** and [**link**](https://x.co), ***both** one*\n\n* a\n* b\n\n+ c"],
        ["lines wrapped by hand", "A long sentence that\n**goes on**, costs\n$5 or [so] and\n#1 is `$$` or `[[x]]`."],
        ["placeholders on one line", "Hello {{ user.name }}, see $a_1$ and {% include x %}\n\n{{< video id >}}\n\n[![npm](https://x.co/b.svg)](https://x.co) [[#12](https://x.co/12)]"],
        ["dialect markup inside code", "```yaml\n---\na: [b]\n---\n:::tip\n$$\n[^1]: x\n```\n\n---\n\nText\n\n---"],
        ["what it wrote of a footnote itself", "Text\\[^1\\].\n\n\\[^1\\]: A foot."],
        ["code and tables", "```ts title=x\nconst a = \"&eacute;\";\n```\n\n| A \\| B | C |\n|:--|--:|\n| 1 |\n| `a \\| b` | c |"],
        ["nothing", ""]
    ])("yes, for %s", (_what, markdown) => {
        expect(visualEditorKeeps(markdown)).toBe(true);
    });

    it.each([
        ["cells past the end of a table's header", "| A |\n|---|\n| kept | dropped |"],
        ["a link definition nothing uses", "Text\n\n[note]: https://x.co/unused"],
        ["a link with no text", "See [](https://x.co/empty) here"],
        // The document has all of it; what is written back is another text.
        ["a heading that opens a list item", "- # Head\n- b"],
        ["code that opens a list item", "- ```js\n  x\n  ```\n- b"],
        ["emphasis that is not one when it is written", "***Note**: read this.*"],
        ["an address in angle brackets that are text", "By Ann &lt;ann@x.co&gt;"],
        // Written with Markdown this editor does not know.
        ["front matter", "---\ntitle: Hello\ntags: [a, b]\n---\n\n# Hi"],
        ["front matter of one line", "---\ntitle: Hello\n---\n\nText"],
        ["front matter with blank lines and Windows line ends", "---\r\ntitle: A\r\n\r\nlist:\r\n  - b\r\n---\r\n\r\nText"],
        ["TOML front matter", "+++\ntitle = \"x\"\n+++\n\nText"],
        ["footnotes", "Text[^1].\n\n[^1]: A foot."],
        ["a footnote that is a URL", "Text[^1]\n\n[^1]: https://x.co"],
        ["a formula block", "Text\n\n$$\nx = y\n$$"],
        ["a formula with a command", "The sum $\\sum_i x_i$ here"],
        ["a directive", ":::tip Title\nBody\n:::"],
        ["a directive in a list", "- item\n\n  :::note\n  Body\n  :::"],
        ["a callout", "> [!NOTE]\n> Useful"],
        ["a callout with a blank line", "> [!NOTE]\n>\n> Useful"],
        ["a wiki link", "See [[Some page]]"],
        ["an abbreviation", "HTML\n\n*[HTML]: Hyper Text"]
    ])("no, for %s", (_what, markdown) => {
        expect(visualEditorKeeps(markdown)).toBe(false);
    });
});
