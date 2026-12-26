/**
 * Tests for `type-surface.mjs`: a method added or lost anywhere an app can
 * reach changes the baseline.
 *
 * Asked twice. On a small module that has one of every way a type can hold
 * another (what a factory returns, a promise, a parameter, a callback's
 * parameter, a union, a generic, a class): each member is taken out in turn,
 * and one is put in. And on the monorepo's own source, edited in memory, at the
 * places that no baseline held before: the client's `auth`, `rpc`,
 * `functions.invoke` and `batch`, and what a function, a hook, a cron and a job
 * are handed.
 *
 * Run: node --test tooling/scripts/test/
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

import { readTypeSurface, sourceProgram, surfaceFiles, typeSurface } from "../type-surface.mjs";
import { compareSurface, renderSurface } from "../surfaces-lib.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

const FIXTURE = `
import type { Readable } from "node:stream";
export interface Options { url: string; retries?: number; onError?: (error: Failure) => void }
export interface Failure { failureCode: string }
interface Session { user: { id: string; address?: { city: string } } }
type Answer = { status: "ok"; body: Body2 } | { status: "gone" };
interface Body2 { bytes: number }
interface Tree { label: string; children: Tree[] }
declare class Channel {
    join(): Promise<void>;
    private secret(): void;
    _hidden(): void;
    /** @internal */
    plumbing(): void;
}
interface Table<Row> { find(query?: Query<Row>): Promise<Row[]>; find(id: string): Promise<Row> }
interface Query<Row> { where?: Partial<Row>; limit?: number }
function createAuth() {
    return {
        signIn: async (email: string, options?: { remember?: boolean }): Promise<Session> => { throw email ?? options; },
        mfa: { verify: async (code: string) => ({ verified: code !== "" }) }
    };
}
export type Client<DB> = {
    auth: ReturnType<typeof createAuth>;
    call: (path: string) => Promise<Answer>;
    channel(name: string): Channel;
    table<K extends keyof DB>(name: K): Table<DB[K]>;
    tree?: Tree;
    stream(): Readable;
};
export declare function createClient<DB = unknown>(options: Options): Client<DB>;
`;
const FILE = path.join(ROOT, "packages", "fixture", "src", "index.ts");

const fixtureBase = sourceProgram(ROOT, [FILE], { overlay: new Map([[FILE, FIXTURE]]) });

function fixtureSurface(text) {
    const program = sourceProgram(ROOT, [FILE], { overlay: new Map([[FILE, text]]), before: fixtureBase });
    const { entryPoints, types } = typeSurface(program, {
        entries: [{ file: FILE, exports: ["createClient"] }],
        ours: file => file === FILE,
        where: file => path.basename(file)
    });
    return [...entryPoints, ...types];
}

const fixture = fixtureSurface(FIXTURE);

test("every member is a line, whatever it is behind", () => {
    for (const line of [
        "createClient<DB = unknown>(options: Options): Client<DB>",
        "Options requires url",
        "Options.retries?: number",
        "Options.onError?(error: Failure): void",
        "Failure.failureCode: string",
        "Client.auth.signIn(email: string, options?: {…}): Promise<Session>",
        "Client.auth.signIn(options).remember?: boolean",
        "Client.auth.mfa.verify(code: string): Promise<{…}>",
        "Client.auth.mfa.verify().verified: boolean",
        "Session.user.address.city: string",
        "Client.call(path: string): Promise<Answer>",
        "Answer | { body: Body2; status: \"ok\" }",
        "Answer | { status: \"gone\" }",
        "Body2.bytes: number",
        "Client.tree?: Tree",
        "Tree.children: Tree[]",
        "Channel.join(): Promise<void>",
        "Table.find(id: string): Promise<Row>",
        "Table.find(query?: Query<Row>): Promise<Row[]>",
        "Query.limit?: number",
        "Client.stream(): Readable"
    ]) assert.ok(fixture.includes(line), `missing: ${line}\n${fixture.join("\n")}`);
});

test("what no published declaration has, and what the platform owns, is not listed", () => {
    for (const name of ["secret", "_hidden", "plumbing", "Readable."]) {
        assert.deepEqual(fixture.filter(line => line.includes(name)), [], name);
    }
});

/** Every named member of the fixture: a property, a method, in a type or in what a factory returns. */
function membersOf(text) {
    const members = [];
    const visit = node => {
        const named = ts.isPropertySignature(node) || ts.isMethodSignature(node) || ts.isPropertyAssignment(node) || ts.isMethodDeclaration(node);
        if (named && !/secret|_hidden|plumbing/.test(node.name.getText())) members.push(node);
        ts.forEachChild(node, visit);
    };
    visit(ts.createSourceFile("f.ts", text, ts.ScriptTarget.Latest, true));
    return members;
}

test("what is tagged outside the promise has no line, is still named where it is used, and is listed", () => {
    const tag = "/** @outsidePromise Ours. */";
    const marked = FIXTURE
        .replace("    call: (path", `    ${tag}\n    call: (path`)
        .replace("function createAuth() {\n    return {", `function createAuth() {\n    ${tag}\n    function refresh(): void {}\n    return {\n        refresh,`)
        .replace("declare class Channel", `${tag}\ndeclare class Channel`);
    const program = sourceProgram(ROOT, [FILE], { overlay: new Map([[FILE, marked]]), before: fixtureBase });
    const { types, outside } = typeSurface(program, {
        entries: [{ file: FILE, exports: ["createClient"] }], ours: file => file === FILE, where: file => path.basename(file)
    });
    assert.deepEqual(outside, ["Channel", "Client.auth.refresh", "Client.call"]);
    assert.ok(types.includes("Client.channel(name: string): Channel"));
    assert.deepEqual(types.filter(line => /^Channel|refresh|^Client\.call/.test(line)), []);
});

test("what is outside the promise is not in what a caller must pass", () => {
    const marked = FIXTURE.replace("retries?: number;", "\n/** @outsidePromise Ours. */\nregion: string; retries?: number;");
    assert.ok(marked !== FIXTURE);
    assert.deepEqual(fixtureSurface(marked), fixture);
});

test("any member renamed is a line lost, and any member added is a line gained", () => {
    const members = membersOf(FIXTURE);
    assert.ok(members.length > 25, `only ${members.length} members to try`);
    for (const member of members) {
        const name = member.name.getText();
        const start = member.getStart();
        const added = ts.isPropertyAssignment(member) ? "added: () => 1, " : "added(): number; ";
        const after = fixtureSurface(`${FIXTURE.slice(0, start)}${added}other${FIXTURE.slice(member.name.getEnd())}`);
        const lost = fixture.filter(line => !after.includes(line));
        assert.ok(lost.some(line => line.includes(name)), `renaming ${name} at ${start} changed no line`);
        const gained = after.filter(line => !fixture.includes(line));
        assert.ok(gained.some(line => /\badded\b/.test(line)), `a member beside ${name} at ${start} added no line`);
    }
});

test("an option that becomes compulsory is a change, not only an addition", () => {
    const before = renderSurface({ title: "", intro: "", sections: [{ name: "types", lines: fixture }] });
    const demanding = fixtureSurface(FIXTURE.replace("retries?: number;", "retries?: number; region: string;"));
    const { removed } = compareSurface(before, renderSurface({ title: "", intro: "", sections: [{ name: "types", lines: demanding }] }));
    assert.deepEqual(removed, ["types: Options requires url"]);
});

test("an entry point that is gone stops the scan, which would read nothing below it", () => {
    assert.throws(() => typeSurface(fixtureBase, {
        entries: [{ file: FILE, exports: ["createGone"] }], ours: () => true, where: file => file
    }), /exports no `createGone`/);
});

// ── the monorepo's own source ──────────────────────────────────────────────

const base = sourceProgram(ROOT, surfaceFiles(ROOT));
const lines = program => {
    const read = name => readTypeSurface(program, ROOT, name);
    const both = [read("sdk"), read("authoring")].map(({ entryPoints, types }) => new Set([...entryPoints, ...types]));
    return { sdk: both[0], authoring: both[1] };
};
const real = lines(base);

/** Where each name is declared, so that a test renames it there and nowhere else. */
function declarations(member, holder) {
    const found = [];
    for (const source of base.getSourceFiles()) {
        if (!source.fileName.startsWith(path.join(ROOT, "packages")) || source.fileName.includes("node_modules")) continue;
        const visit = node => {
            if (node.name && ts.isIdentifier(node.name) && node.name.text === holder
                && (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) || ts.isFunctionDeclaration(node))) {
                const inside = child => {
                    const named = ts.isPropertySignature(child) || ts.isMethodSignature(child) || ts.isPropertyAssignment(child)
                        || ts.isShorthandPropertyAssignment(child) || ts.isMethodDeclaration(child);
                    if (named && child.name.getText() === member) found.push({ file: source.fileName, node: child });
                    ts.forEachChild(child, inside);
                };
                inside(node);
            }
            ts.forEachChild(node, visit);
        };
        visit(source);
    }
    return found;
}

const REAL = [
    ["sdk", "createAuth", "signInWithEmail", /^client\.auth\.signInWithEmail\(/],
    ["sdk", "createAuth", "verifyChallenge", /^client\.auth\.mfa\.verifyChallenge\(/],
    ["sdk", "CreateCorabaseClientResult", "batch", /^client\.batch\(/],
    ["sdk", "FunctionsClient", "invoke", /^FunctionsClient\.invoke</],
    ["sdk", "FunctionInvokeOptions", "responseType", /^FunctionInvokeOptions\.responseType\?/],
    ["sdk", "TableClient", "observeById", /^TableClient\.observeById\(/],
    ["sdk", "CreateAuthOptions", "persistSession", /^CreateAuthOptions\.persistSession\?/],
    ["authoring", "CorabaseServerClient", "sqlAsAdmin", /^CorabaseServerClient\.sqlAsAdmin\(/],
    ["authoring", "CorabaseFunctionContext", "corabase", /^CorabaseFunctionContext\.corabase:/],
    ["authoring", "CronJobContext", "scheduledAt", /^CronJobContext\.scheduledAt:/],
    ["authoring", "JobContext", "attempt", /^JobContext\.attempt:/],
    ["authoring", "TableHooks", "afterCommit", /^TableHooks\.afterCommit\?/],
    ["authoring", "TableHookProps", "context", /^TableAfterSaveProps\.context:/],
    ["authoring", "AuthHooks", "beforeLogin", /^AuthHooks\.beforeLogin\?/]
];

for (const [surface, holder, member, line] of REAL) {
    test(`${holder}.${member}: renamed, its line goes; a neighbour, and a line comes`, () => {
        const [found] = declarations(member, holder);
        assert.ok(found, `${holder} no longer declares ${member}: point this test at the code as it is`);
        assert.ok([...real[surface]].some(text => line.test(text)), `no line ${line}`);
        const text = fs.readFileSync(found.file, "utf8");
        const start = found.node.getStart();
        const shorthand = ts.isShorthandPropertyAssignment(found.node);
        const { name } = found.node;
        const added = ts.isPropertySignature(found.node) || ts.isMethodSignature(found.node) ? "addedHere(): number;" : "addedHere: () => 1,";
        const changed = `${text.slice(0, start)}${added} ${text.slice(start, name.getStart())}other${shorthand ? `: ${member}` : ""}${text.slice(name.getEnd())}`;
        const after = lines(sourceProgram(ROOT, surfaceFiles(ROOT), { overlay: new Map([[found.file, changed]]), before: base }))[surface];
        assert.ok(![...after].some(row => line.test(row)), `${line} is still there`);
        assert.ok([...after].some(row => /addedHere\(\): number$/.test(row)), "the added method is in no line");
    });
}

/** The names a statement declares or exports. */
const namesOf = node => (node.declarationList?.declarations ?? node.exportClause?.elements ?? [node]).map(named => named.name.text);

/** The exports of the packages that no type surface walks, or walks in part (the server's), and their members, that are tagged. */
function outsideInThePackages() {
    return ["app", "cms", "server", "server-postgres", "studio", "ui"].flatMap(name => {
        const src = path.join(ROOT, "packages", name, "src");
        return fs.readdirSync(src, { recursive: true }).filter(file => /\.tsx?$/.test(file)).flatMap(file => {
            const text = fs.readFileSync(path.join(src, file), "utf8");
            if (!text.includes("@outsidePromise")) return [];
            const tagged = node => ts.getJSDocTags(node).some(tag => tag.tagName.text === "outsidePromise");
            return ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true).statements.flatMap(node => tagged(node)
                ? namesOf(node)
                : (node.members ?? []).filter(tagged).map(member => `${node.name.text}.${member.name.getText()}`));
        });
    });
}

test("docs/compatibility.md names everything tagged outside the promise, and nothing untagged as such", () => {
    const outside = ["sdk", "authoring"].flatMap(name => readTypeSurface(base, ROOT, name).outside).concat(outsideInThePackages());
    const page = fs.readFileSync(path.join(ROOT, "docs/compatibility.md"), "utf8");
    const tagged = [...new Set(outside)].map(name => name.replace(/^client\./, "")).sort();
    const list = page.match(/<!-- outsidePromise -->([\s\S]*?)<!-- \/outsidePromise -->/)?.[1] ?? "";
    // Each item is the names it is about, a colon, and what is promised instead.
    const named = list.split(/^- /m).slice(1).flatMap(item => [...item.slice(0, item.indexOf(":")).matchAll(/`([^`]+)`/g)].map(match => match[1]));
    assert.deepEqual(named.sort(), tagged);
});

/** Each type with one more member that whoever implements it has to write. */
function demandingMore(names) {
    const edits = new Map();
    for (const source of base.getSourceFiles()) {
        if (!source.fileName.startsWith(path.join(ROOT, "packages")) || source.fileName.includes("node_modules")) continue;
        const found = source.statements.filter(node => ts.isInterfaceDeclaration(node) && names.includes(node.name.text));
        if (!found.length) continue;
        edits.set(source.fileName, found.reverse().reduce(
            (text, node) => `${text.slice(0, node.end - 1)}addedHere(): number;\n}${text.slice(node.end)}`, source.text));
    }
    return lines(sourceProgram(ROOT, surfaceFiles(ROOT), { overlay: edits, before: base }));
}

test("a type an app implements cannot demand one more member unnoticed", () => {
    const written = ["AuthAdapter", "AuthStorage", "ChannelBus", "EmailService", "OfflineStore", "RateLimitStore", "StorageController", "UserManagementAdapter"];
    const after = demandingMore(written);
    const demands = [...after.sdk, ...after.authoring].filter(line => / requires .*\baddedHere\b/.test(line)).map(line => line.split(" ")[0]);
    assert.deepEqual([...new Set(demands)].sort(), written);
    // docs/compatibility.md promises it for these by name.
    const page = fs.readFileSync(path.join(ROOT, "docs/compatibility.md"), "utf8");
    const promised = page.match(/<!-- implemented -->([\s\S]*?)<!-- \/implemented -->/)?.[1] ?? "";
    assert.deepEqual([...promised.matchAll(/^- `([^`]+)`/gm)].map(match => match[1]).sort(), written);
});

test("an argument of rpc and the answer of batch are part of their lines", () => {
    assert.ok(real.sdk.has("client.rpc<T = unknown, A extends Record<string, unknown> = Record<string, unknown>>(name: string, args?: A): Promise<T>"));
    assert.ok([...real.sdk].some(line => /^client\.batch\(operations: BatchOperation<DB>\[\], options\?: WriteOptions\): Promise<BatchResult/.test(line)));
});

test("the lines do not depend on what the compiler happened to read first", () => {
    const other = sourceProgram(ROOT, [...surfaceFiles(ROOT)].reverse());
    // Reading the backend first gives every shared type another internal order.
    const authoring = readTypeSurface(other, ROOT, "authoring");
    const sdk = readTypeSurface(other, ROOT, "sdk");
    assert.deepEqual([...sdk.entryPoints, ...sdk.types].filter(line => !real.sdk.has(line)), []);
    assert.deepEqual([...authoring.entryPoints, ...authoring.types].filter(line => !real.authoring.has(line)), []);
});
