/**
 * The props of a component that wraps a built-in part, once its override is a
 * slot (`slots.ts`).
 *
 * An override map took any component, so a wrapper typed what it was handed by
 * hand: `{ OriginalComponent }: { OriginalComponent?: ComponentType<Record<string,
 * unknown>> }`. A slot checks its component against the slot's own props, and
 * that type is not them (TS2322 where the contribution is written). The type
 * the packages export for it is `SlotComponentProps<"collection.empty-state">`,
 * and this writes it in place of the hand-written `OriginalComponent`.
 */
import type { ts as TS } from "ts-morph";
import { applyChanges, declaredNames, eachNode, lineOf, projectProgram, type TextChange } from "./project-program";
import type { NameLeftover, NamesRewrite } from "./removed-names";
import type { TsMorph } from "./row-names";
import { PART_SLOT_NAMES } from "./slots";

const PART_SLOTS = new Set(Object.values(PART_SLOT_NAMES));
const ORIGINAL = "OriginalComponent";
const PROPS = "SlotComponentProps";
const PROPS_PACKAGE = /^@corabase\/cms(?:-types)?$/;
/** Types that take a component of any props, so they take the slot's. */
const ANY_COMPONENT = /^(?:any|unknown|(?:React\.)?ElementType|(?:React\.)?(?:ComponentType|FC|FunctionComponent)<any>)$/;

/** Type the wrappers `files` put in slots (path → text), and report the ones whose props are written elsewhere. */
export function rewriteSlotWrappers(files: ReadonlyMap<string, string>, tsm: TsMorph): NamesRewrite {
    const texts = new Map<string, string>();
    const leftovers = new Map<string, NameLeftover[]>();
    if (![...files.values()].some(text => text.includes(ORIGINAL)) || ![...files.values()].some(text => /\bslot:/.test(text))) return { texts, leftovers };
    const program = projectProgram(files, tsm);
    const { ts, checker } = program;

    /** What the name refers to, through the imports between the project's files. */
    const resolved = (node: TS.Node): TS.Symbol | undefined => {
        const symbol = ts.isShorthandPropertyAssignment(node.parent) ? checker.getShorthandAssignmentValueSymbol(node.parent) : checker.getSymbolAtLocation(node);
        return symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
    };

    const slotsOf = new Map<TS.Node, Set<string>>();
    const drawn = new Set<TS.Symbol>();
    const sources = [...files.keys()].flatMap(name => program.file(name) ?? []);
    for (const file of sources) {
        eachNode(ts, file, node => {
            if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
                const symbol = resolved(node.tagName);
                if (symbol) drawn.add(symbol);
            }
            if (!ts.isObjectLiteralExpression(node)) return;
            let slot: string | undefined;
            let component: TS.Expression | undefined;
            for (const property of node.properties) {
                if (ts.isShorthandPropertyAssignment(property) && property.name.text === "Component") component = property.name;
                if (!ts.isPropertyAssignment(property) || !ts.isIdentifier(property.name)) continue;
                if (property.name.text === "slot" && ts.isStringLiteral(property.initializer)) slot = property.initializer.text;
                if (property.name.text === "Component") component = property.initializer;
            }
            if (slot === undefined || !component || !PART_SLOTS.has(slot)) return;
            const declaration = ts.isIdentifier(component) ? resolved(component)?.valueDeclaration : component;
            if (declaration) slotsOf.set(declaration, (slotsOf.get(declaration) ?? new Set()).add(slot));
        });
    }

    const changes = new Map<TS.SourceFile, TextChange[]>();
    const imports = new Set<TS.SourceFile>();
    for (const [declaration, slots] of slotsOf) {
        const file = declaration.getSourceFile();
        const name = program.nameOf(file);
        const props = propsType(ts, declaration);
        if (!name || !props) continue;
        const own = ts.isTypeLiteralNode(props) ? props.members : membersOf(ts, checker, props);
        const original = own.find((member): member is TS.PropertySignature => ts.isPropertySignature(member) && ts.isIdentifier(member.name) && member.name.text === ORIGINAL);
        if (!original?.type || ANY_COMPONENT.test(original.type.getText().replace(/\s+/g, ""))) continue;
        const type = `${PROPS}<${[...slots].map(slot => JSON.stringify(slot)).join(" | ")}>`;
        const symbol = ts.isFunctionDeclaration(declaration) || ts.isVariableDeclaration(declaration) ? declaration.name && checker.getSymbolAtLocation(declaration.name) : undefined;
        if (!ts.isTypeLiteralNode(props) || slots.size > 1 || (symbol && drawn.has(symbol))) {
            leftovers.set(name, [...leftovers.get(name) ?? [], {
                line: lineOf(props),
                message: `\`${ORIGINAL}\` is typed by hand here, and a slot checks its component against the slot's own props: type them \`${type}\`, from \`@corabase/cms\`.`
            }]);
            continue;
        }
        const others = props.members.filter(member => member !== original).map(member => member.getText(file).replace(/[;,]$/, ""));
        changes.set(file, [...changes.get(file) ?? [], {
            start: props.getStart(file),
            end: props.getEnd(),
            text: others.length === 0 ? type : `${type} & { ${others.join("; ")} }`
        }]);
        imports.add(file);
    }
    for (const file of imports) {
        const edit = propsImport(ts, file);
        if (edit) changes.get(file)?.push(edit);
    }
    for (const [file, edits] of changes) {
        const name = program.nameOf(file);
        if (name) texts.set(name, applyChanges(file.text, edits));
    }
    return { texts, leftovers };
}

/** The type a component's props are given: its parameter's, or the argument of its own `React.FC<…>`. */
function propsType(ts: typeof TS, declaration: TS.Node): TS.TypeNode | undefined {
    let component: TS.Node | undefined = declaration;
    if (ts.isVariableDeclaration(declaration)) {
        const { type } = declaration;
        if (type && ts.isTypeReferenceNode(type)) return type.typeArguments?.[0];
        component = declaration.initializer;
        // `memo(function Wrapper(…) { … })`
        if (component && ts.isCallExpression(component)) component = component.arguments[0];
    }
    if (!component || !(ts.isFunctionDeclaration(component) || ts.isFunctionExpression(component) || ts.isArrowFunction(component))) return undefined;
    return component.parameters[0]?.type;
}

/** The members a named props type of the project declares; none when it is not the project's. */
function membersOf(ts: typeof TS, checker: TS.TypeChecker, type: TS.TypeNode): readonly TS.TypeElement[] {
    if (!ts.isTypeReferenceNode(type)) return [];
    let symbol = checker.getSymbolAtLocation(type.typeName);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    return (symbol?.declarations ?? []).flatMap(declaration => {
        if (ts.isInterfaceDeclaration(declaration)) return [...declaration.members];
        return ts.isTypeAliasDeclaration(declaration) && ts.isTypeLiteralNode(declaration.type) ? [...declaration.type.members] : [];
    });
}

/** The import of `SlotComponentProps`, beside the file's other imports; undefined when it has it. */
function propsImport(ts: typeof TS, file: TS.SourceFile): TextChange | undefined {
    if (declaredNames(ts, file).has(PROPS)) return undefined;
    const imports = file.statements.filter(ts.isImportDeclaration);
    const typed = imports.find(declaration => declaration.importClause?.isTypeOnly && ts.isStringLiteral(declaration.moduleSpecifier)
        && PROPS_PACKAGE.test(declaration.moduleSpecifier.text) && declaration.importClause.namedBindings && ts.isNamedImports(declaration.importClause.namedBindings));
    const bindings = typed?.importClause?.namedBindings;
    if (bindings && ts.isNamedImports(bindings) && bindings.elements.length > 0) {
        const last = bindings.elements[bindings.elements.length - 1].getEnd();
        return { start: last, end: last, text: `, ${PROPS}` };
    }
    const quote = imports[0]?.moduleSpecifier.getText(file)[0] ?? "\"";
    const line = `import type { ${PROPS} } from ${quote}@corabase/cms${quote};`;
    const after = imports[imports.length - 1]?.getEnd();
    return after === undefined ? { start: 0, end: 0, text: `${line}\n` } : { start: after, end: after, text: `\n${line}` };
}
