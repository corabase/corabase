/**
 * Changing an expression of a schema file from what it evaluates to now to
 * what it should evaluate to, by rewriting only the parts that differ.
 *
 * The caller prints both values with the schema printer — the one the
 * expression has (`was`) and the one it should have (`next`) — and
 * {@link graft} walks the two prints and the source together. A part that
 * prints the same is left as it is written, whatever it is written with: a
 * constant, a call, a spread, a comment, an annotation. A part that differs is
 * rewritten in place, as deep down as the three have the same shape. When the
 * difference reaches a value the file does not spell out — a constant, a
 * member that comes from a spread — it is a {@link GraftRefusal} naming the
 * expression, never a guess.
 */
import {
    Node,
    Project,
    SyntaxKind,
    type ArrayLiteralExpression,
    type CallExpression,
    type ObjectLiteralExpression,
    type SourceFile
} from "ts-morph";

import { indentAt, insertListItem, listShape, reindent, removeListItem, replaceNode, shift, takeListItem, type ListShape, type TextEdit } from "./source-text";

/** A change that would write over something the file does not spell out. */
export class GraftRefusal extends Error {
    constructor(
        /** The expression in the way, as written. */
        readonly expression: string
    ) {
        super(`\`${expression.length > 60 ? `${expression.slice(0, 57)}…` : expression}\` is code`);
        this.name = "GraftRefusal";
    }
}

// ── A printed value ─────────────────────────────────────────────────────────

/** An expression by its shape. `text` is it as printed, at indentation 0. */
type Shape =
    | { kind: "object"; entries: Entry[]; ordered: boolean; text: string }
    | { kind: "array"; items: Shape[]; text: string }
    | { kind: "chain"; links: Link[]; text: string }
    | { kind: "thunk"; target: string; text: string }
    | { kind: "leaf"; text: string };

interface Entry {
    key: string;
    /** `key: value`, as printed. */
    text: string;
    value: Shape;
}

/** One call of a builder chain: `col.text(…)`, the head, then `notNull()`, … */
interface Link {
    name: string;
    args: Shape[];
    /** The head as printed, or `.name(args)`. */
    text: string;
}

const snippets = new Project({ useInMemoryFileSystem: true, compilerOptions: { noLib: true } });

function parseExpression(source: string): Node {
    const file = snippets.createSourceFile("snippet.ts", `(\n${source}\n)`, { overwrite: true });
    const expression = file.getStatements()[0];
    const wrapped = expression && Node.isExpressionStatement(expression) ? expression.getExpression() : undefined;
    if (!wrapped || !Node.isParenthesizedExpression(wrapped)) throw new Error(`Not an expression: ${source}`);
    return wrapped.getExpression();
}

export function unwrapExpression(node: Node | undefined): Node | undefined {
    let current = node;
    while (current && (Node.isParenthesizedExpression(current) || Node.isAsExpression(current) ||
        Node.isSatisfiesExpression(current) || Node.isNonNullExpression(current) || Node.isTypeAssertion(current))) {
        current = current.getExpression();
    }
    return current;
}

/** The key a member of an object literal is written under, when it is written literally. */
export function memberName(member: Node): string | undefined {
    if (Node.isPropertyAssignment(member) || Node.isShorthandPropertyAssignment(member) || Node.isMethodDeclaration(member)) {
        const nameNode = member.getNameNode();
        if (Node.isIdentifier(nameNode)) return nameNode.getText();
        if (Node.isStringLiteral(nameNode) || Node.isNoSubstitutionTemplateLiteral(nameNode)) return nameNode.getLiteralValue();
        if (Node.isNumericLiteral(nameNode)) return nameNode.getText();
    }
    return undefined;
}

/** The calls of a builder chain, the head first. Nothing for another expression. */
function linksOf(node: Node): CallExpression[] {
    const links: CallExpression[] = [];
    let current: Node | undefined = node;
    while (current && Node.isCallExpression(current)) {
        links.unshift(current);
        const callee: Node = current.getExpression();
        const inner: Node | undefined = Node.isPropertyAccessExpression(callee) ? callee.getExpression() : undefined;
        current = inner && Node.isCallExpression(inner) ? inner : undefined;
    }
    return links;
}

const linkName = (call: CallExpression, head: boolean): string => {
    const callee = call.getExpression();
    return !head && Node.isPropertyAccessExpression(callee) ? callee.getName() : callee.getText();
};

/** The builders whose argument lists fields in the order they are declared. */
const ORDERED = new Set(["json.object", "json.oneOf"]);

/** An expression as written, at indentation 0: for a literal, what it evaluates to. */
export const printed = (node: Node): string => {
    const source = node.getSourceFile().getFullText();
    return shift(node.getText(), indentAt(source, node.getStart()), "");
};

/** An expression's shape. Literals read as the printer spells them, so quotes make no difference. */
function shapeOf(node: Node | undefined, ordered = false): Shape {
    const value = unwrapExpression(node);
    if (!value) return { kind: "leaf", text: "" };
    const text = printed(value);
    if (Node.isObjectLiteralExpression(value)) {
        const entries: Entry[] = [];
        for (const member of value.getProperties()) {
            const key = memberName(member);
            if (key === undefined || !Node.isPropertyAssignment(member)) return { kind: "leaf", text };
            entries.push({ key, text: printed(member), value: shapeOf(member.getInitializer(), key === "pivot") });
        }
        return { kind: "object", entries, ordered, text };
    }
    if (Node.isArrayLiteralExpression(value)) return { kind: "array", items: value.getElements().map(each => shapeOf(each)), text };
    if (Node.isCallExpression(value)) {
        const links = linksOf(value).map((call, index): Link => {
            const name = linkName(call, index === 0);
            const args = call.getArguments().map(each => shapeOf(each, index === 0 && ORDERED.has(name)));
            return { name, args, text: index === 0 ? printed(call) : `.${printedLink(call)}` };
        });
        return { kind: "chain", links, text };
    }
    if (Node.isArrowFunction(value) && Node.isIdentifier(value.getBody())) return { kind: "thunk", target: value.getBody().getText(), text };
    if (Node.isStringLiteral(value) || Node.isNoSubstitutionTemplateLiteral(value)) return { kind: "leaf", text: JSON.stringify(value.getLiteralValue()) };
    if (Node.isNumericLiteral(value)) return { kind: "leaf", text: String(value.getLiteralValue()) };
    return { kind: "leaf", text };
}

/** `name(args)` of a link after the head. */
function printedLink(call: CallExpression): string {
    const callee = call.getExpression();
    const start = Node.isPropertyAccessExpression(callee) ? callee.getNameNode().getStart() : call.getStart();
    const source = call.getSourceFile().getFullText();
    return shift(source.slice(start, call.getEnd()), indentAt(source, start), "");
}

function same(a: Shape, b: Shape): boolean {
    if (a.kind === "object" && b.kind === "object") {
        if (a.entries.length !== b.entries.length) return false;
        return a.entries.every((entry, index) => {
            const other = a.ordered || b.ordered ? b.entries[index] : b.entries.find(each => each.key === entry.key);
            return other !== undefined && other.key === entry.key && same(entry.value, other.value);
        });
    }
    if (a.kind === "array" && b.kind === "array") return sameAll(a.items, b.items);
    if (a.kind === "chain" && b.kind === "chain") {
        return a.links.length === b.links.length && a.links.every((link, index) => sameLink(link, b.links[index]));
    }
    if (a.kind === "thunk" && b.kind === "thunk") return a.target === b.target;
    return a.kind === "leaf" && b.kind === "leaf" && a.text === b.text;
}

const sameAll = (a: readonly Shape[], b: readonly Shape[]): boolean => a.length === b.length && a.every((item, index) => same(item, b[index]));
const sameLink = (a: Link, b: Link): boolean => a.name === b.name && sameAll(a.args, b.args);

/** Whether two printed expressions say the same thing, however they are laid out. */
export function samePrint(a: string, b: string): boolean {
    return same(shapeOf(parseExpression(a)), shapeOf(parseExpression(b)));
}

/** The names among `names` that a printed expression refers to, not those it only has as a key or a method. */
export function namesUsed<T extends string>(source: string, names: readonly T[]): T[] {
    const root = parseExpression(source);
    const used = new Set<string>();
    for (const node of [root, ...root.getDescendants()]) if (Node.isIdentifier(node) && isReference(node)) used.add(node.getText());
    return names.filter(name => used.has(name));
}

/** Whether an identifier refers to a binding, rather than naming a member. */
export function isReference(node: Node): boolean {
    const parent = node.getParent();
    if (!parent) return true;
    if (Node.isPropertyAccessExpression(parent)) return parent.getNameNode() !== node;
    if (Node.isPropertyAssignment(parent) || Node.isMethodDeclaration(parent)) return parent.getNameNode() !== node;
    return true;
}

// ── What the file spells out ────────────────────────────────────────────────

/**
 * Whether an expression is all there: literals, and calls of the schema's own
 * builders (`policy.compare(…)`, `` sql`…` ``), with no comment, function,
 * type or name from anywhere else. Only that may be written over whole.
 */
function isSpelledOut(node: Node, builders: ReadonlySet<string>): boolean {
    const text = node.getSourceFile().getFullText();
    const start = node.getStart();
    for (const each of [node, ...node.getDescendants()]) {
        if (each.getChildCount() === 0 && each.getStart() > start && text.slice(each.getPos(), each.getStart()).includes("/")) return false;
        if (Node.isFunctionLikeDeclaration(each) || Node.isFunctionExpression(each) || each.getKind() === SyntaxKind.ThisKeyword) return false;
        if (Node.isTypeNode(each) && each.getText() !== "const") return false;
        if (Node.isIdentifier(each) && isReference(each) && !builders.has(each.getText()) && !["undefined", "const"].includes(each.getText())) return false;
    }
    return true;
}

// ── Grafting ────────────────────────────────────────────────────────────────

/** What {@link graft} writes to. */
export interface GraftTarget {
    /** The file's text now. */
    text: () => string;
    /** Apply edits to it. */
    edit: (edits: readonly TextEdit[]) => void;
    /** The expression, found again in the file as it is now. */
    node: () => Node;
    /** The names the file imports from the schema's builder modules. */
    builders: ReadonlySet<string>;
}

/** One rewrite, and what the expression evaluates to after it. */
interface Step {
    edits: TextEdit[];
    was: Shape;
    /** The printed expressions it brings in. */
    brings: string[];
}

/** More steps than any edit of one value takes. */
const MAX_STEPS = 2000;

/**
 * Rewrite the parts of an expression where `next` differs from `was`, both as
 * the printer prints them. Returns the printed text it brought in, whose
 * builders the file has to import.
 *
 * `was` is `undefined` when the expression could not be evaluated or printed:
 * then it is written over whole, if it is spelled out in the file.
 */
export function graft(target: GraftTarget, was: string | undefined, next: string): string[] {
    const wanted = shapeOf(parseExpression(next));
    const over = (): string[] => {
        const node = target.node();
        if (!isSpelledOut(node, target.builders)) throw new GraftRefusal(node.getText());
        target.edit([replaceNode(target.text(), node, next)]);
        return [next];
    };
    if (was === undefined) return over();
    let now = shapeOf(parseExpression(was));
    const brought: string[] = [];
    for (let count = 0; count < MAX_STEPS && !same(now, wanted); count++) {
        const node = unwrapExpression(target.node());
        if (!node) break;
        let step: Step;
        try {
            step = stepOf(node, now, wanted, { text: target.text(), builders: target.builders });
        } catch (error) {
            // Not where the values differ, but the whole may still be plain.
            if (error instanceof GraftRefusal && isSpelledOut(target.node(), target.builders)) return over();
            throw error;
        }
        target.edit(step.edits);
        brought.push(...step.brings);
        now = step.was;
    }
    return brought;
}

interface Context {
    text: string;
    builders: ReadonlySet<string>;
}

/** The first rewrite that brings `node` closer to `next`. The two are known to differ. */
function stepOf(written: Node, was: Shape, next: Shape, context: Context): Step {
    const node = unwrapExpression(written) ?? written;
    if (was.kind === "object" && next.kind === "object" && Node.isObjectLiteralExpression(node)) return objectStep(node, was, next, context);
    if (was.kind === "array" && next.kind === "array" && Node.isArrayLiteralExpression(node)) return arrayStep(node, was, next, context);
    if (was.kind === "chain" && next.kind === "chain" && Node.isCallExpression(node)) return chainStep(node, was, next, context);
    if (was.kind === "thunk" && next.kind === "thunk" && Node.isArrowFunction(node) && Node.isIdentifier(node.getBody())) {
        return { edits: [replaceNode(context.text, node.getBody(), next.target)], was: next, brings: [] };
    }
    if (!isSpelledOut(node, context.builders)) throw new GraftRefusal(node.getText());
    return { edits: [replaceNode(context.text, node, next.text)], was: next, brings: [next.text] };
}

type ObjectShape = Extract<Shape, { kind: "object" }>;
type ArrayShape = Extract<Shape, { kind: "array" }>;
type ChainShape = Extract<Shape, { kind: "chain" }>;

function objectStep(node: ObjectLiteralExpression, was: ObjectShape, next: ObjectShape, context: Context): Step {
    const members = node.getProperties();
    const list = listShape(node, members);
    const spread = members.find(member => memberName(member) === undefined);
    const indexOf = (key: string): number => members.map(memberName).lastIndexOf(key);
    /** The member written under `key`; one that is not written comes from a spread, or from nowhere visible. */
    const written = (key: string): number => {
        const index = indexOf(key);
        if (index === -1) throw new GraftRefusal((spread ?? node).getText());
        return index;
    };
    const having = (entries: Entry[]): ObjectShape => ({ ...was, entries });

    for (const entry of was.entries) {
        if (next.entries.some(each => each.key === entry.key)) continue;
        return { edits: removeListItem(context.text, list, written(entry.key)), was: having(was.entries.filter(each => each !== entry)), brings: [] };
    }
    for (const entry of next.entries) {
        const current = was.entries.find(each => each.key === entry.key);
        if (current && same(current.value, entry.value)) continue;
        const index = current ? written(entry.key) : indexOf(entry.key);
        if (index !== -1) {
            const member = members[index];
            const value = Node.isPropertyAssignment(member) ? member.getInitializer() : undefined;
            if (!value) throw new GraftRefusal(member.getText());
            const inner = stepOf(value, current?.value ?? { kind: "leaf", text: "undefined" }, entry.value, context);
            const updated: Entry = { ...entry, value: inner.was };
            return { ...inner, was: having(current ? was.entries.map(each => (each === current ? updated : each)) : [...was.entries, updated]) };
        }
        // After the member it follows in `next`; past a spread, which would override it.
        const before = next.entries.slice(0, next.entries.indexOf(entry)).reverse().find(each => indexOf(each.key) !== -1);
        const at = spread || !before ? members.length : indexOf(before.key) + 1;
        const place = spread || !before ? was.entries.length : was.entries.findIndex(each => each.key === before.key) + 1;
        const entries = [...was.entries];
        entries.splice(place, 0, entry);
        return { edits: insertListItem(context.text, list, at, entry.text, "inline"), was: having(entries), brings: [entry.value.text] };
    }
    // Every member is right, and the order of the fields is not.
    if (spread || members.length !== was.entries.length) throw new GraftRefusal((spread ?? node).getText());
    const at = next.entries.findIndex((entry, index) => was.entries[index].key !== entry.key);
    const from = was.entries.findIndex(entry => entry.key === next.entries[at].key);
    const entries = [...was.entries];
    entries.splice(at, 0, ...entries.splice(from, 1));
    return { edits: moveListItem(context.text, list, indexOf(next.entries[at].key), indexOf(was.entries[at].key)), was: having(entries), brings: [] };
}

/** Move the member at `from` before the member at `to`, `to < from`: two edits that do not touch. */
export function moveListItem(text: string, list: ListShape, from: number, to: number): TextEdit[] {
    return [...insertListItem(text, list, to, takeListItem(text, list, from), "lines"), ...removeListItem(text, list, from)];
}

/** Which items of two lists are the same, in order: the longest such pairing. */
function pairs(length: number, otherLength: number, equal: (a: number, b: number) => boolean): [number, number][] {
    const lengths = Array.from({ length: length + 1 }, () => new Array<number>(otherLength + 1).fill(0));
    for (let a = length - 1; a >= 0; a--) {
        for (let b = otherLength - 1; b >= 0; b--) {
            lengths[a][b] = equal(a, b) ? lengths[a + 1][b + 1] + 1 : Math.max(lengths[a + 1][b], lengths[a][b + 1]);
        }
    }
    const out: [number, number][] = [];
    let a = 0;
    let b = 0;
    while (a < length && b < otherLength) {
        if (equal(a, b)) out.push([a++, b++]);
        else if (lengths[a + 1][b] >= lengths[a][b + 1]) a++;
        else b++;
    }
    return out;
}

/** The first difference between two lists: items to rewrite, to drop, or to bring in. */
function listStep(nodes: readonly Node[], list: ListShape, was: readonly Shape[], next: readonly Shape[], context: Context): { edits: TextEdit[]; items: Shape[]; brings: string[] } {
    let a = 0;
    let b = 0;
    for (const [pairedA, pairedB] of [...pairs(was.length, next.length, (x, y) => same(was[x], next[y])), [was.length, next.length]]) {
        if (a < pairedA && b < pairedB) {
            const inner = stepOf(nodes[a], was[a], next[b], context);
            return { edits: inner.edits, items: was.map((item, index) => (index === a ? inner.was : item)), brings: inner.brings };
        }
        if (a < pairedA) return { edits: removeListItem(context.text, list, a), items: was.filter((_, index) => index !== a), brings: [] };
        if (b < pairedB) {
            const items = [...was];
            items.splice(a, 0, next[b]);
            return { edits: insertListItem(context.text, list, a, next[b].text, "inline"), items, brings: [next[b].text] };
        }
        a = pairedA + 1;
        b = pairedB + 1;
    }
    throw new Error("Two lists that differ have a difference.");
}

function arrayStep(node: ArrayLiteralExpression, was: ArrayShape, next: ArrayShape, context: Context): Step {
    const elements = node.getElements();
    const spread = elements.find(element => Node.isSpreadElement(element));
    if (spread || elements.length !== was.items.length) throw new GraftRefusal((spread ?? node).getText());
    const step = listStep(elements, listShape(node, elements), was.items, next.items, context);
    return { edits: step.edits, was: { ...was, items: step.items }, brings: step.brings };
}

/** The spellings of one modifier: a column has one default, and one stamp. */
const MODIFIERS: Readonly<Record<string, string>> = {
    default: "default", defaultNow: "default", defaultRandom: "default", generatedByDefaultAsIdentity: "default",
    dbDefault: "default", serverDefault: "default",
    onCreateNow: "stamp", onUpdateNow: "stamp", onCreateUser: "stamp", onUpdateUser: "stamp"
};
const modifierOf = (name: string): string => MODIFIERS[name] ?? name;
/** The links that turn what is before them into a list's item. */
const LISTS = new Set(["array", "multiple"]);

/** What each link is: the head, or a modifier of the item or of the column. */
function rolesOf(names: readonly string[]): string[] {
    const list = names.findLastIndex(name => LISTS.has(name));
    return names.map((name, index) => (index === 0 ? "head" : LISTS.has(name) ? "list" : `${index < list ? "item" : "column"}:${modifierOf(name)}`));
}

function chainStep(node: CallExpression, was: ChainShape, next: ChainShape, context: Context): Step {
    const calls = linksOf(node);
    const written = rolesOf(calls.map((call, index) => linkName(call, index === 0)));
    const wasRoles = rolesOf(was.links.map(link => link.name));
    const nextRoles = rolesOf(next.links.map(link => link.name));
    /** The call written for a link; one that is not there is implied by another, or spelled some other way. */
    const callOf = (index: number): CallExpression => {
        const at = written.lastIndexOf(wasRoles[index]);
        if (at === -1) throw new GraftRefusal(node.getText());
        return calls[at];
    };
    const having = (links: Link[]): ChainShape => ({ ...was, links });
    const replaced = (index: number, link: Link): ChainShape => having(was.links.map((each, at) => (at === index ? link : each)));

    // `.array()` added or taken away changes what the modifiers beside it are
    // of, so they are paired by name across it.
    const role = (name: string): string => name.replace(/^(item|column):/, "");
    let a = 0;
    let b = 0;
    const paired = pairs(was.links.length, next.links.length, (x, y) => role(wasRoles[x]) === role(nextRoles[y]));
    for (const [pairedA, pairedB] of [...paired, [was.links.length, next.links.length]]) {
        if (a < pairedA) return { edits: [removeLink(context.text, node, callOf(a))], was: having(was.links.filter((_, index) => index !== a)), brings: [] };
        if (b < pairedB) {
            const link = next.links[b];
            const links = [...was.links];
            links.splice(a, 0, link);
            return { edits: [insertLink(context.text, calls, callOf(a - 1), link.text)], was: having(links), brings: [`chain${link.text}`] };
        }
        if (pairedA === was.links.length) break;
        const current = was.links[pairedA];
        const wanted = next.links[pairedB];
        if (!sameLink(current, wanted)) {
            const call = callOf(pairedA);
            const args = call.getArguments();
            if (current.name !== wanted.name) {
                if (pairedA > 0) {
                    // Another spelling of the same modifier: all of it is replaced.
                    const plain = args.find(argument => !isSpelledOut(argument, context.builders));
                    if (plain) throw new GraftRefusal(plain.getText());
                    const start = linkStart(call);
                    return {
                        edits: [{ start, end: call.getEnd(), text: reindent(wanted.text, indentAt(context.text, start)) }],
                        was: replaced(pairedA, wanted),
                        brings: [`chain${wanted.text}`]
                    };
                }
                return { edits: [replaceNode(context.text, call.getExpression(), wanted.name)], was: replaced(0, { ...current, name: wanted.name }), brings: [wanted.name] };
            }
            if (args.length !== current.args.length) throw new GraftRefusal(node.getText());
            const step = listStep(args, argumentsOf(call), current.args, wanted.args, context);
            return { edits: step.edits, was: replaced(pairedA, { ...current, args: step.items }), brings: step.brings };
        }
        a = pairedA + 1;
        b = pairedB + 1;
    }
    throw new Error("Two chains that differ have a difference.");
}

/** A call's arguments as a list. */
function argumentsOf(call: CallExpression): ListShape {
    const open = call.getChildren().find(child => child.getKind() === SyntaxKind.OpenParenToken);
    return { open: open ? open.getEnd() : call.getExpression().getEnd() + 1, close: call.getEnd() - 1, items: call.getArguments() };
}

/** Where a link after the head begins: its dot. */
function linkStart(call: CallExpression): number {
    const callee = call.getExpression();
    if (!Node.isPropertyAccessExpression(callee)) return call.getStart();
    return callee.getChildren().find(child => child.getKind() === SyntaxKind.DotToken)?.getStart() ?? callee.getNameNode().getStart();
}

/** Where the link before `call` ends. */
function linkPrevious(call: CallExpression): number {
    const callee = call.getExpression();
    return Node.isPropertyAccessExpression(callee) ? callee.getExpression().getEnd() : call.getStart();
}

/** Take a link out, with the comments above it; one at the end of the line before is about that line. */
function removeLink(text: string, chain: CallExpression, call: CallExpression): TextEdit {
    const previous = linkPrevious(call);
    const dot = linkStart(call);
    const gap = text.slice(previous, dot);
    const kept = /^[ \t]*(?:\/\/[^\r\n]*|\/\*(?:(?!\*\/)[^\n])*\*\/[ \t]*(?=\r?\n))/.exec(gap)?.[0];
    if (kept === undefined) return { start: previous, end: call.getEnd(), text: "" };
    // What follows a `//` comment has to be on a line of its own.
    const followed = /^[ \t]*(?:\r?\n|$)/.test(text.slice(call.getEnd()));
    if (followed || !kept.includes("//")) return { start: previous + kept.length, end: call.getEnd(), text: "" };
    return { start: dot, end: call.getEnd(), text: "" };
}

/** Put a link after `call` — past what only types it (`.$type<T>()`) — on a line of its own where its neighbours are. */
function insertLink(text: string, calls: readonly CallExpression[], call: CallExpression, link: string): TextEdit {
    let index = calls.indexOf(call);
    while (index + 1 < calls.length && linkName(calls[index + 1], false) === "$type") index++;
    const at = calls[index].getEnd();
    const beside = [calls[index + 1], index > 0 ? calls[index] : undefined].find((each): each is CallExpression => each !== undefined);
    const dot = beside ? linkStart(beside) : undefined;
    const broken = beside !== undefined && dot !== undefined && /^\s*$/.test(text.slice(linkPrevious(beside), dot)) && text.slice(linkPrevious(beside), dot).includes("\n");
    const indent = indentAt(text, broken && dot !== undefined ? dot : calls[index].getEnd());
    return { start: at, end: at, text: `${broken ? `\n${indent}` : ""}${reindent(link, indent)}` };
}

/** The names a file imports, as values, from the modules `from` names. */
export function importedNames(source: SourceFile, from: ReadonlySet<string>): Set<string> {
    const names = new Set<string>();
    for (const declaration of source.getImportDeclarations()) {
        if (declaration.isTypeOnly() || !from.has(declaration.getModuleSpecifierValue())) continue;
        for (const element of declaration.getNamedImports()) names.add(element.getAliasNode()?.getText() ?? element.getName());
    }
    return names;
}
