/**
 * A TypeScript program over a project's source held in memory, for the
 * codemods that have to know what a name refers to: the declaration an
 * identifier is bound to, or the type a value has.
 *
 * Nothing is read from disk and nothing is installed. The project's files see
 * each other, `@corabase/*` is whatever `ambient` declares, and every other
 * package is unresolved, which makes its values `any`.
 */
import path from "path";
import type { ts as TS } from "ts-morph";
import type { TsMorph } from "./row-names";

/** One replacement in a file's text; an insertion when `start` is `end`. */
export interface TextChange {
    start: number;
    end: number;
    text: string;
}

const ROOT = "/project";
const AMBIENT = `${ROOT}/corabase-ambient.d.ts`;

export interface ProjectProgram {
    ts: typeof TS;
    checker: TS.TypeChecker;
    /** The parsed file of a project path, or undefined when it is not one. */
    file(name: string): TS.SourceFile | undefined;
    /** The project path of a parsed file, or undefined for the ambient declarations. */
    nameOf(file: TS.SourceFile): string | undefined;
    /** Whether a node is written in the ambient declarations. */
    isAmbient(node: TS.Node): boolean;
}

/** The program over `files` (path relative to the project, forward slashes → text). */
export function projectProgram(files: ReadonlyMap<string, string>, tsm: TsMorph, ambient = ""): ProjectProgram {
    const { ts } = tsm;
    const texts = new Map([...files].map(([name, text]) => [path.posix.join(ROOT, name), text]));
    if (ambient !== "") texts.set(AMBIENT, ambient);
    const options: TS.CompilerOptions = {
        allowJs: true,
        noLib: true,
        noEmit: true,
        types: [],
        strictNullChecks: true,
        target: ts.ScriptTarget.ESNext,
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        jsx: ts.JsxEmit.Preserve
    };
    const directories = new Set<string>();
    for (const name of texts.keys()) {
        for (let dir = path.posix.dirname(name); !directories.has(dir) && dir !== "/"; dir = path.posix.dirname(dir)) directories.add(dir);
    }
    const program = ts.createProgram([...texts.keys()], options, {
        fileExists: name => texts.has(name),
        readFile: name => texts.get(name),
        directoryExists: name => directories.has(name),
        getDirectories: () => [],
        getSourceFile: (name, version) => {
            const text = texts.get(name);
            return text === undefined ? undefined : ts.createSourceFile(name, text, version, true);
        },
        getDefaultLibFileName: () => "lib.d.ts",
        writeFile: () => undefined,
        getCurrentDirectory: () => ROOT,
        getCanonicalFileName: name => name,
        useCaseSensitiveFileNames: () => true,
        getNewLine: () => "\n"
    });
    return {
        ts,
        checker: program.getTypeChecker(),
        file: name => program.getSourceFile(path.posix.join(ROOT, name)),
        nameOf: file => (file.fileName === AMBIENT ? undefined : path.posix.relative(ROOT, file.fileName)),
        isAmbient: node => node.getSourceFile().fileName === AMBIENT
    };
}

/** `text` with the changes applied; of two at one place, an insertion goes first. */
export function applyChanges(text: string, changes: readonly TextChange[]): string {
    let out = "";
    let at = 0;
    for (const change of [...changes].sort((a, b) => a.start - b.start || a.end - b.end)) {
        if (change.start < at) continue;
        out += text.slice(at, change.start) + change.text;
        at = change.end;
    }
    return out + text.slice(at);
}

/** Every node of `root`, itself included, outermost first. */
export function eachNode(ts: typeof TS, root: TS.Node, visit: (node: TS.Node) => void): void {
    const walk = (node: TS.Node): void => {
        visit(node);
        ts.forEachChild(node, walk);
    };
    walk(root);
}

/** The 1-based line a node starts on. */
export function lineOf(node: TS.Node): number {
    const file = node.getSourceFile();
    return file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1;
}

/** The names `file` declares or imports, whatever scope they are in. */
export function declaredNames(ts: typeof TS, file: TS.SourceFile): Map<string, TS.Identifier[]> {
    const names = new Map<string, TS.Identifier[]>();
    eachNode(ts, file, node => {
        if (!ts.isIdentifier(node) || !isDeclarationName(ts, node)) return;
        names.set(node.text, [...names.get(node.text) ?? [], node]);
    });
    return names;
}

/** Whether an identifier is the name a declaration binds in a scope; a member's name binds none. */
function isDeclarationName(ts: typeof TS, node: TS.Identifier): boolean {
    const parent = node.parent;
    if (ts.isBindingElement(parent) || ts.isImportSpecifier(parent) || ts.isVariableDeclaration(parent) || ts.isParameter(parent)
        || ts.isFunctionDeclaration(parent) || ts.isFunctionExpression(parent) || ts.isClassDeclaration(parent) || ts.isClassExpression(parent)
        || ts.isInterfaceDeclaration(parent) || ts.isTypeAliasDeclaration(parent) || ts.isEnumDeclaration(parent) || ts.isTypeParameterDeclaration(parent)
        || ts.isNamespaceImport(parent) || ts.isImportClause(parent) || ts.isImportEqualsDeclaration(parent)) {
        return parent.name === node;
    }
    return false;
}

/** The identifiers of `file` bound to `symbol`, declarations left out, as the edits that rename them to `next`. */
export function renameUses(program: ProjectProgram, file: TS.SourceFile, symbol: TS.Symbol, next: string): TextChange[] {
    const { ts, checker } = program;
    const changes: TextChange[] = [];
    eachNode(ts, file, node => {
        if (!ts.isIdentifier(node) || node.text !== symbol.name || isDeclarationName(ts, node)) return;
        const parent = node.parent;
        const at = { start: node.getStart(file), end: node.getEnd() };
        if (ts.isShorthandPropertyAssignment(parent) && parent.name === node) {
            if (checker.getShorthandAssignmentValueSymbol(parent) === symbol) changes.push({ ...at, text: `${node.text}: ${next}` });
            return;
        }
        if (ts.isExportSpecifier(parent)) {
            if (parent.parent.parent.moduleSpecifier || (parent.propertyName ?? parent.name) !== node) return;
            if (checker.getExportSpecifierLocalTargetSymbol(parent) !== symbol) return;
            changes.push({ ...at, text: parent.propertyName ? next : `${next} as ${node.text}` });
            return;
        }
        if (checker.getSymbolAtLocation(node) === symbol) changes.push({ ...at, text: next });
    });
    return changes;
}
