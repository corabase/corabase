/**
 * `cora upgrade`'s rewrite of the exports 0.43 removed: the `Rebase*` names
 * from before the rename, the Entity and Record names, and everything else a
 * project may still import that is not there any more.
 *
 * A name is renamed by what it is bound to, never by how it is spelled: an
 * import from a `@corabase/*` entry point that no longer has it, and the uses
 * of that import in the file. A `RebaseThing` of the project's own stays. The
 * list, and the name each has now, is {@link REMOVED_EXPORTS}, generated from
 * the published packages. The names the slots rewrite owns (`slots.ts`, where
 * the shape changes with the name) are left to it.
 *
 * A name nothing replaces one for one is reported with its line and what to
 * write ({@link REMOVED_EXPORT_HINTS}).
 */
import type { ts as TS } from "ts-morph";
import { applyChanges, declaredNames, eachNode, lineOf, projectProgram, renameUses, type ProjectProgram, type TextChange } from "./project-program";
import { REMOVED_EXPORTS } from "./removed-exports.generated";
import type { TsMorph } from "./row-names";
import { FORMS_RENAMED_EXPORTS, SLOT_REMOVED_EXPORTS, SLOT_RENAMED_EXPORTS } from "./slots";

/** What a rewrite left for the project, by line. */
export interface NameLeftover {
    line: number;
    message: string;
}

/** What a rewrite did to a set of files: the ones it changed, and what it left in each. */
export interface NamesRewrite {
    texts: Map<string, string>;
    leftovers: Map<string, NameLeftover[]>;
}

const LOAD_FUNCTIONS = "call `loadFunctions(dir, { onSkip })`";
const LOAD_CRONS = "call `loadCrons(dir)` and hand the result to `declareCrons`";
const COLLECTION_PANEL = "draw the table with `<CollectionPanel collection=\"…\"/>` from `@corabase/cms`";
const INSIGHTS = "read a number with `useInsightData` and draw it with `KpiTile`, `KpiGrid` or `KpiReadout` from `@corabase/ui`";
const AUTH_TABLES = "the server creates and migrates the auth tables: read them with SQL, or declare the users table with `defineAuthTable`";

/** What to do about a removed name that has no new one, where there is more to say than that it left the API. */
export const REMOVED_EXPORT_HINTS: Readonly<Record<string, string>> = {
    loadFunctionsFromDirectory: LOAD_FUNCTIONS,
    loadFunctionsWithDiagnostics: LOAD_FUNCTIONS,
    loadCronJobsFromDirectory: LOAD_CRONS,
    loadCronJobsWithDiagnostics: LOAD_CRONS,
    LoadedCronJobs: LOAD_CRONS,
    callerScopes: "write `getScopes(c) ?? []`, with `getScopes` from `@corabase/server/functions`",
    STORAGE_REFERENCE_SCHEME: "test a value with `isStorageReference`, which takes the old scheme and the new one; `CORABASE_STORAGE_REFERENCE_SCHEME` is the one written now",
    useBuildEffectiveRoleController: "`<Corabase>` builds the controller: read it with `useEffectiveRoleController`",
    RebaseWebSocketClient: "use the client's own socket, `client.ws`",
    CorabaseWebSocketClient: "use the client's own socket, `client.ws`",
    RebaseRegistryProvider: "`<Corabase>` provides it: render your code inside one",
    CorabaseRegistryProvider: "`<Corabase>` provides it: render your code inside one",
    useCollectionDataController: COLLECTION_PANEL,
    createStaticDataController: COLLECTION_PANEL,
    mapPropertyToConfig: COLLECTION_PANEL,
    mapPropertiesToConfigs: COLLECTION_PANEL,
    CollectionView: COLLECTION_PANEL,
    CollectionViewProps: COLLECTION_PANEL,
    CollectionDataController: COLLECTION_PANEL,
    CollectionPropertyConfig: COLLECTION_PANEL,
    CollectionSelectionController: COLLECTION_PANEL,
    InsightsProvider: INSIGHTS,
    useInsightsEngine: INSIGHTS,
    InsightsEngine: INSIGHTS,
    InsightDefinition: INSIGHTS,
    InsightWidget: INSIGHTS,
    InsightsRow: INSIGHTS,
    InsightsScorecardView: INSIGHTS,
    resolvePeriod: INSIGHTS,
    useInsightSource: INSIGHTS,
    createAuthSchema: AUTH_TABLES,
    usersSchema: AUTH_TABLES,
    refreshTokens: AUTH_TABLES,
    recoveryCodes: AUTH_TABLES,
    User: AUTH_TABLES
};

/**
 * The exports a release renamed and keeps under their old names, deprecated:
 * old → new, by the release with the new one. A project moving to it is
 * written in the new name before the old one goes.
 */
export const DEPRECATED_EXPORTS: readonly { since: string; entry: string; to: Readonly<Record<string, string>> }[] = [
    { since: "0.44.0", entry: "@corabase/types", to: { EntityHistoryEntry: "RowHistoryEntry", EntityStatus: "RowStatus" } }
];

/** Whether the release a project moves to has what `version` brought. */
export type HasRelease = (version: string) => boolean;

/** What became of `name` at `entry`: a new name there, a place elsewhere, or nothing. Undefined when it is still there. */
type Fate = { kind: "renamed"; next: string } | { kind: "moved"; entry: string; next: string } | { kind: "gone" };

const packageOf = (entry: string): string => entry.split("/").slice(0, 2).join("/");
const SLOTS_OWN = new Set([...Object.keys(SLOT_RENAMED_EXPORTS), ...Object.keys(SLOT_REMOVED_EXPORTS)]);

function fateOf(entry: string, name: string, has: HasRelease): Fate | undefined {
    if (!Object.hasOwn(REMOVED_EXPORTS, entry)) return undefined;
    const deprecated = DEPRECATED_EXPORTS.find(renamed => renamed.entry === entry && Object.hasOwn(renamed.to, name));
    if (deprecated) return has(deprecated.since) ? { kind: "renamed", next: deprecated.to[name] } : undefined;
    const slotsOwn = entry === "@corabase/forms" ? Object.hasOwn(FORMS_RENAMED_EXPORTS, name) : SLOTS_OWN.has(name);
    if (slotsOwn) return undefined;
    const { to, gone } = REMOVED_EXPORTS[entry];
    if (Object.hasOwn(to, name)) {
        const [first, second] = to[name].split("#");
        return second === undefined ? { kind: "renamed", next: first } : { kind: "moved", entry: first, next: second };
    }
    return gone.includes(name) ? { kind: "gone" } : undefined;
}

/** The report for a name the rewrite does not write itself. */
function removedMessage(entry: string, name: string, fate: Fate): string {
    if (fate.kind === "moved") {
        const install = packageOf(fate.entry) === packageOf(entry) ? "" : `, and add \`${packageOf(fate.entry)}\` to this package's dependencies if it is not there`;
        return `\`${name}\` is ${fate.next === name ? "" : `\`${fate.next}\` `}in \`${fate.entry}\` now: import it from there${install}.`;
    }
    if (fate.kind === "renamed") return `\`${name}\` is \`${fate.next}\` now.`;
    const hint = Object.hasOwn(REMOVED_EXPORT_HINTS, name) ? REMOVED_EXPORT_HINTS[name] : undefined;
    return `\`${name}\` is no longer exported by \`${entry}\`: ${hint ?? "nothing replaces it, so copy what you need of it into your project, or ask for it back"}.`;
}

/** A file a component is written in without being TypeScript: its imports are read, and reported. */
const COMPONENT_FILE = /\.(?:vue|svelte|astro)$/;

/**
 * Rename the removed exports `files` import (path → text), and report the
 * ones that have no new name. The files returned are the changed ones.
 */
export function rewriteRemovedExports(files: ReadonlyMap<string, string>, tsm: TsMorph, { has }: { has: HasRelease }): NamesRewrite {
    const texts = new Map<string, string>();
    const leftovers = new Map<string, NameLeftover[]>();
    const parsed = new Map([...files].filter(([name, text]) => !COMPONENT_FILE.test(name) && text.includes("@corabase/")));
    const program = projectProgram(parsed, tsm);
    for (const [name, text] of files) {
        if (!text.includes("@corabase/")) continue;
        const left: NameLeftover[] = [];
        if (COMPONENT_FILE.test(name)) reportComponentFile(text, left, has);
        else {
            const file = program.file(name);
            if (!file) continue;
            const next = applyChanges(text, new FileRewrite(program, file, left, has).changes());
            if (next !== text) texts.set(name, next);
        }
        if (left.length > 0) leftovers.set(name, left);
    }
    return { texts, leftovers };
}

/** `import { … } from "@corabase/…"` in a file this does not parse. */
function reportComponentFile(text: string, left: NameLeftover[], has: HasRelease): void {
    for (const match of text.matchAll(/\bimport\s+(?:type\s+)?\{([^}]*)\}\s*from\s*["'](@corabase\/[^"']+)["']/g)) {
        const line = text.slice(0, match.index).split("\n").length;
        for (const specifier of match[1].split(",")) {
            const name = specifier.trim().replace(/^type\s+/, "").split(/\s+as\s+/)[0];
            const fate = fateOf(match[2], name, has);
            if (fate) left.push({ line, message: removedMessage(match[2], name, fate) });
        }
    }
}

class FileRewrite {
    private readonly out: TextChange[] = [];
    private readonly declared: Map<string, TS.Identifier[]>;
    /** The local names this rewrite has given an import, so that two old names of one thing are imported once. */
    private readonly given = new Map<string, string>();
    private readonly ts: typeof TS;

    constructor(private readonly program: ProjectProgram, private readonly file: TS.SourceFile, private readonly left: NameLeftover[], private readonly has: HasRelease) {
        this.ts = program.ts;
        this.declared = declaredNames(program.ts, file);
    }

    changes(): TextChange[] {
        const { ts, file } = this;
        for (const statement of file.statements) {
            if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) this.importDeclaration(statement, statement.moduleSpecifier.text);
            if (ts.isExportDeclaration(statement) && statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier)) this.reExport(statement, statement.moduleSpecifier.text);
            if (ts.isModuleDeclaration(statement) && ts.isStringLiteral(statement.name)) this.augmentation(statement, statement.name.text);
        }
        eachNode(ts, file, node => {
            if (ts.isCallExpression(node)) this.loadedModule(node);
            if (ts.isImportTypeNode(node)) this.importType(node);
        });
        return this.out;
    }

    private replace(node: TS.Node, text: string): void {
        this.out.push({ start: node.getStart(this.file), end: node.getEnd(), text });
    }

    private report(node: TS.Node, message: string): void {
        this.left.push({ line: lineOf(node), message });
    }

    /** `import { … } from entry`, and `import * as x from entry`. */
    private importDeclaration(declaration: TS.ImportDeclaration, entry: string): void {
        const { ts, program } = this;
        const bindings = declaration.importClause?.namedBindings;
        if (!bindings || !Object.hasOwn(REMOVED_EXPORTS, entry)) return;
        if (ts.isNamespaceImport(bindings)) {
            this.moduleObject(program.checker.getSymbolAtLocation(bindings.name), entry);
            return;
        }
        const kept: string[] = [];
        const moved = new Map<string, string[]>();
        let changed = false;
        for (const specifier of bindings.elements) {
            const name = (specifier.propertyName ?? specifier.name).text;
            const fate = fateOf(entry, name, this.has);
            if (fate?.kind === "gone" || (fate?.kind === "moved" && packageOf(fate.entry) !== packageOf(entry))) this.report(specifier, removedMessage(entry, name, fate));
            if (!fate || fate.kind === "gone" || (fate.kind === "moved" && packageOf(fate.entry) !== packageOf(entry))) {
                kept.push(specifier.getText(this.file));
                continue;
            }
            changed = true;
            const text = this.renamedSpecifier(specifier, fate.next, fate.kind === "moved" ? fate.entry : entry);
            if (text === undefined) continue;
            if (fate.kind === "renamed") kept.push(text);
            else moved.set(fate.entry, [...moved.get(fate.entry) ?? [], text]);
        }
        if (!changed) return;
        const quote = declaration.moduleSpecifier.getText(this.file)[0];
        const typeOnly = declaration.importClause?.isTypeOnly ? "type " : "";
        const lines = [...moved].map(([from, names]) => `import ${typeOnly}{ ${names.join(", ")} } from ${quote}${from}${quote};`);
        if (kept.length === 0 && !declaration.importClause?.name) {
            this.replace(declaration, lines.join("\n"));
            return;
        }
        this.replace(bindings, this.listed(bindings, kept));
        if (lines.length > 0) this.out.push({ start: declaration.getEnd(), end: declaration.getEnd(), text: `\n${lines.join("\n")}` });
    }

    /** A named list, on one line or one name a line as it was written. */
    private listed(original: TS.Node, names: string[]): string {
        const indent = /\n([ \t]*)\S/.exec(original.getText(this.file))?.[1];
        return indent === undefined ? `{ ${names.join(", ")} }` : `{\n${names.map(name => `${indent}${name}`).join(",\n")}\n}`;
    }

    /** The import of `next` in place of `specifier`, its uses renamed with it; undefined when another specifier already imports it. */
    private renamedSpecifier(specifier: TS.ImportSpecifier, next: string, entry: string): string | undefined {
        const type = specifier.isTypeOnly ? "type " : "";
        const local = specifier.name.text;
        if (specifier.propertyName) return `${type}${next}${local === next ? "" : ` as ${local}`}`;
        const symbol = this.program.checker.getSymbolAtLocation(specifier.name);
        const already = this.importedAs(entry, next) ?? this.given.get(`${entry}#${next}`);
        // Another thing in this file has the new name: the old one stays, as the import's local name.
        const as = already ?? (this.declared.has(next) ? local : next);
        if (symbol && as !== local) this.out.push(...renameUses(this.program, this.file, symbol, as));
        if (already !== undefined) return undefined;
        this.given.set(`${entry}#${next}`, as);
        return `${type}${next}${as === next ? "" : ` as ${as}`}`;
    }

    /** The local name this file already imports `name` from `entry` under, as a value or type of its own. */
    private importedAs(entry: string, name: string): string | undefined {
        const { ts } = this;
        for (const statement of this.file.statements) {
            if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier) || statement.moduleSpecifier.text !== entry) continue;
            const bindings = statement.importClause?.namedBindings;
            if (!bindings || !ts.isNamedImports(bindings) || statement.importClause?.isTypeOnly) continue;
            const found = bindings.elements.find(element => !element.isTypeOnly && (element.propertyName ?? element.name).text === name);
            if (found) return found.name.text;
        }
        return undefined;
    }

    /** `export { … } from entry`: the project's own export keeps its name. */
    private reExport(declaration: TS.ExportDeclaration, entry: string): void {
        const { ts } = this;
        if (!declaration.exportClause || !ts.isNamedExports(declaration.exportClause)) return;
        for (const specifier of declaration.exportClause.elements) {
            const exported = specifier.propertyName ?? specifier.name;
            const fate = fateOf(entry, exported.text, this.has);
            if (!fate) continue;
            if (fate.kind === "renamed") this.replace(exported, specifier.propertyName ? fate.next : `${fate.next} as ${exported.text}`);
            else this.report(specifier, removedMessage(entry, exported.text, fate));
        }
    }

    /** `declare module "entry" { interface Old … }`: the declaration that merges with the renamed one. */
    private augmentation(declaration: TS.ModuleDeclaration, entry: string): void {
        const { ts } = this;
        if (!declaration.body || !ts.isModuleBlock(declaration.body)) return;
        for (const statement of declaration.body.statements) {
            if (!ts.isInterfaceDeclaration(statement) && !ts.isTypeAliasDeclaration(statement)) continue;
            this.member(statement.name, entry);
        }
    }

    /** `import("entry").Old` as a type. */
    private importType(node: TS.ImportTypeNode): void {
        const { ts } = this;
        if (!ts.isLiteralTypeNode(node.argument) || !ts.isStringLiteral(node.argument.literal) || !node.qualifier) return;
        let first: TS.EntityName = node.qualifier;
        while (ts.isQualifiedName(first)) first = first.left;
        this.member(first, node.argument.literal.text);
    }

    /** A name read from the module `entry`: renamed in place, or reported. */
    private member(name: TS.Identifier | TS.StringLiteral, entry: string): void {
        const fate = fateOf(entry, name.text, this.has);
        if (!fate) return;
        if (fate.kind === "renamed") this.replace(name, this.ts.isIdentifier(name) ? fate.next : JSON.stringify(fate.next));
        else this.report(name, removedMessage(entry, name.text, fate));
    }

    /** Every `x.Old` where `symbol` (`x`) holds the module `entry`. */
    private moduleObject(symbol: TS.Symbol | undefined, entry: string): void {
        const { ts, program } = this;
        if (!symbol) return;
        eachNode(ts, this.file, node => {
            if (!ts.isIdentifier(node) || node.text !== symbol.name || program.checker.getSymbolAtLocation(node) !== symbol) return;
            const parent = node.parent;
            if (ts.isPropertyAccessExpression(parent) && parent.expression === node && ts.isIdentifier(parent.name)) this.member(parent.name, entry);
            if (ts.isQualifiedName(parent) && parent.left === node) this.member(parent.right, entry);
            if (ts.isVariableDeclaration(parent) && parent.initializer === node) this.bound(parent.name, entry);
        });
    }

    /** What a module is unpacked into: `{ Old }`, or a name whose members are read. */
    private bound(name: TS.BindingName, entry: string): void {
        const { ts, program } = this;
        if (ts.isIdentifier(name)) {
            this.moduleObject(program.checker.getSymbolAtLocation(name), entry);
            return;
        }
        if (!ts.isObjectBindingPattern(name)) return;
        for (const element of name.elements) {
            const read = element.propertyName ?? element.name;
            if (element.dotDotDotToken || !(ts.isIdentifier(read) || ts.isStringLiteral(read))) continue;
            const fate = fateOf(entry, read.text, this.has);
            if (fate?.kind === "renamed" && !element.propertyName && ts.isIdentifier(element.name)) {
                this.out.push(...renameBinding(program, this.file, element, element.name, fate.next, this.declared));
            } else this.member(read, entry);
        }
    }

    /** `import("entry")`, `require("entry")`, and a test's `vi.mock("entry", () => ({ … }))`. */
    private loadedModule(call: TS.CallExpression): void {
        const { ts } = this;
        const [specifier, factory] = call.arguments;
        if (!specifier || !ts.isStringLiteralLike(specifier) || !Object.hasOwn(REMOVED_EXPORTS, specifier.text)) return;
        const entry = specifier.text;
        const callee = call.expression;
        const method = ts.isPropertyAccessExpression(callee) ? callee.name.text : undefined;
        if (method !== undefined && /^(?:do)?mock$/i.test(method)) {
            if (factory && (ts.isArrowFunction(factory) || ts.isFunctionExpression(factory))) this.mocked(factory, entry);
            return;
        }
        const loads = callee.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(callee) && callee.text === "require")
            || (method !== undefined && /^(?:import|require)(?:Actual|Mock)$/.test(method));
        if (loads) this.consumed(call, entry);
    }

    /** Where the value of an expression that is the module (or its promise) goes. */
    private consumed(expression: TS.Expression, entry: string): void {
        const { ts } = this;
        const parent = expression.parent;
        if (ts.isAwaitExpression(parent) || ts.isParenthesizedExpression(parent) || ts.isAsExpression(parent) || ts.isSatisfiesExpression(parent) || ts.isNonNullExpression(parent)) {
            this.consumed(parent, entry);
        } else if (ts.isVariableDeclaration(parent) && parent.initializer === expression) {
            this.bound(parent.name, entry);
        } else if (ts.isPropertyAccessExpression(parent) && parent.expression === expression) {
            const then = parent.name.text === "then" && ts.isCallExpression(parent.parent) ? parent.parent.arguments[0] : undefined;
            if (then && (ts.isArrowFunction(then) || ts.isFunctionExpression(then))) {
                if (then.parameters[0]) this.bound(then.parameters[0].name, entry);
            } else if (ts.isIdentifier(parent.name)) this.member(parent.name, entry);
        }
    }

    /** The keys of the object a mock factory answers with: they are the module's exports. */
    private mocked(factory: TS.ArrowFunction | TS.FunctionExpression, entry: string): void {
        const { ts } = this;
        const answers: TS.Expression[] = [];
        if (ts.isBlock(factory.body)) {
            for (const statement of factory.body.statements) if (ts.isReturnStatement(statement) && statement.expression) answers.push(statement.expression);
        } else answers.push(factory.body);
        for (let answer of answers) {
            while (ts.isParenthesizedExpression(answer) || ts.isAsExpression(answer) || ts.isSatisfiesExpression(answer)) answer = answer.expression;
            if (!ts.isObjectLiteralExpression(answer)) continue;
            for (const property of answer.properties) {
                if (!property.name || !(ts.isIdentifier(property.name) || ts.isStringLiteral(property.name))) continue;
                const fate = fateOf(entry, property.name.text, this.has);
                if (fate?.kind === "renamed" && ts.isShorthandPropertyAssignment(property)) this.replace(property.name, `${fate.next}: ${property.name.text}`);
                else this.member(property.name, entry);
            }
        }
    }
}

/**
 * `{ old }` read from something whose member is `next` now: the variable takes
 * the new name with it, unless the file already has something of that name,
 * and then only the member does (`{ next: old }`).
 */
export function renameBinding(
    program: ProjectProgram,
    file: TS.SourceFile,
    element: TS.BindingElement,
    name: TS.Identifier,
    next: string,
    declared: ReadonlyMap<string, readonly TS.Identifier[]>
): TextChange[] {
    const at = { start: name.getStart(file), end: name.getEnd() };
    const symbol = program.checker.getSymbolAtLocation(name);
    // Other `{ old }` patterns take the new name too: only what is there now is in the way.
    if (!symbol || declared.has(next)) return [{ ...at, text: `${next}: ${name.text}` }];
    return [{ ...at, text: next }, ...renameUses(program, file, symbol, next)];
}

/** The renamed names a person would only write meaning Corabase's: never the bare `Rebase`, which is prose. */
const NAMES_IN_PROSE: ReadonlyMap<string, string> = new Map(Object.values(REMOVED_EXPORTS)
    .flatMap(({ to }) => Object.entries(to))
    .filter(([old, next]) => /rebase/i.test(old) && !/^rebase$/i.test(old) && !next.includes("#")));

/** The renamed names in the agent instruction files a project keeps (`AGENTS.md`, …), as whole words. */
export function rewriteRemovedNamesInProse(text: string): string {
    if (!/rebase/i.test(text)) return text;
    return text
        .replace(/(?<![\w$/.-])[A-Za-z_]\w*(?![\w$])/g, word => NAMES_IN_PROSE.get(word) ?? word)
        // The singleton and the context's client, by what is read from them: `rebase.pro` is an address.
        .replace(/(?<![\w$/.-])(ctx\.)?rebase(?=\.(?:data|dataAsAdmin|sql|auth|storage|email|functions)\b)/g, "$1corabase");
}
