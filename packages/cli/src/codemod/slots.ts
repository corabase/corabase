/**
 * `cora upgrade`'s rewrite of the ways a project put a component in a place,
 * which 1.0 folded into one: slots (decision 7 of the 1.0 API lock).
 *
 * In a project's own source, as a project writes it:
 *
 * - an override map (`{ "Entity.Form": { Component, wrap } }`) becomes a list
 *   of slot contributions (`[{ slot: "row.form", Component }]`): a part slot
 *   always hands the built-in part as `OriginalComponent`, so `wrap` goes;
 * - where it was passed, `components` becomes `slots`: the `<Corabase>` prop,
 *   the `customizeTable` option, a collection's key. A `slots` already there
 *   keeps its entries, first;
 * - the element props (`<CorabaseShell appBar>`, `<CorabaseCMS homePage>`,
 *   `<CorabaseStudio homePage>`, `<CorabaseAuth loginView>`, …) move into the
 *   file's `<Corabase slots>` when they hold a bare `<Component />`; any other
 *   element is left where it is and reported, since its props now come from
 *   the slot;
 * - the names that went with them ({@link SLOT_RENAMED_EXPORTS}):
 *   `useComponentOverride("Entity.Form", …)` is
 *   `useSlotComponent("row.form", …)`, `ComponentOverrideMap` is
 *   `AnySlotContribution[]`; and `@corabase/forms`' `FieldProps`, which is
 *   `FieldAttributes` now that `FieldProps` is only the field's.
 *
 * What it cannot rewrite it reports, with the line, rather than guess.
 * Only files that import from a `@corabase/` package are read, and only
 * syntax is: nothing is type-checked.
 */
import type { JsxAttribute, JsxOpeningElement, JsxSelfClosingElement, Node, ObjectLiteralExpression, Project, SourceFile } from "ts-morph";
import type { TsMorph } from "./row-names";

/** The override names, and the part slot each is now. */
export const PART_SLOT_NAMES: Readonly<Record<string, string>> = {
    "Shell.AppBar": "shell.app-bar",
    "Shell.Drawer": "shell.drawer",
    "Shell.DrawerNavigationItem": "navigation.item",
    "Shell.DrawerNavigationGroup": "navigation.group",
    HomePage: "home.page",
    "HomePage.CollectionCard": "home.collection-card",
    "Auth.LoginView": "auth.login",
    "Collection.View": "collection.view",
    "Collection.Table": "collection.table",
    "Collection.Card": "collection.card",
    "Collection.EmptyState": "collection.empty-state",
    "Collection.Actions": "collection.action-bar",
    "Collection.FilterField": "collection.filter-field",
    "Entity.Form": "row.form",
    "EditView.FormActions": "form.action-bar",
    DetailView: "row.detail",
    "Entity.SidePanel": "row.side-panel",
    EntityPreview: "row.preview",
    "Entity.MissingReference": "row.missing-reference"
};

/** The element props retired for slots: per component, prop → slot. */
export const ELEMENT_PROP_SLOTS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
    CorabaseShell: { appBar: "shell.app-bar", drawer: "shell.drawer" },
    CorabaseLayout: { appBar: "shell.app-bar", drawer: "shell.drawer" },
    CorabaseCMS: { homePage: "home.page" },
    CorabaseStudio: { homePage: "studio.home" },
    CorabaseAuth: { loginView: "auth.login" }
};

/** The exports of `@corabase/app`, `@corabase/cms` and `@corabase/cms-types` that went with the overrides, old → new. */
export const SLOT_RENAMED_EXPORTS: Readonly<Record<string, string>> = {
    useComponentOverride: "useSlotComponent",
    OverridableComponentName: "PartSlotName",
    AppComponentName: "PartSlotName",
    CollectionComponentName: "PartSlotName",
    ComponentOverride: "AnySlotContribution",
    ComponentOverrideMap: "AnySlotContribution",
    CollectionComponentOverrideMap: "AnyCollectionSlotContribution"
};

/** The renamed types that were a map and are a list: a use of one is `New[]`. */
const LIST_TYPES = new Set(["ComponentOverrideMap", "CollectionComponentOverrideMap"]);

/** The exports removed with nothing in their place, and what to do instead. */
export const SLOT_REMOVED_EXPORTS: Readonly<Record<string, string>> = {
    GlobalComponentOverrideProvider: "pass the contributions to `<Corabase slots>`",
    CollectionComponentOverrideProvider: "put the contributions in the collection's `slots`",
    ComponentOverrideContext: "read a part slot with `useSlotComponent(slot, Default)`"
};

/** `@corabase/forms`' exports renamed, old → new. */
export const FORMS_RENAMED_EXPORTS: Readonly<Record<string, string>> = {
    FieldProps: "FieldAttributes"
};

/** What the rewrite left for the project, by line. */
export interface SlotLeftover {
    line: number;
    message: string;
}

const SLOT_PACKAGES = /^@corabase\/(?:cms|cms-types|app)(?:\/.*)?$/;
const ELEMENT_PACKAGES = /^@corabase\/(?:cms|app|studio)(?:\/.*)?$/;
const FORMS = /^@corabase\/forms(?:\/.*)?$/;

interface Edit {
    start: number;
    end: number;
    text: string;
}

function own<T>(map: Readonly<Record<string, T>>, key: string): T | undefined {
    return Object.hasOwn(map, key) ? map[key] : undefined;
}

/**
 * The file's text with the overrides and element props written as slots, and
 * what was left for the project to do; the text as it was when it has none.
 * `fileName` picks the parser (`.tsx`, `.jsx` read JSX).
 */
export function rewriteSlotsInSource(text: string, fileName: string, tsm: TsMorph): { text: string; leftovers: SlotLeftover[] } {
    if (!/@corabase\//.test(text)) return { text, leftovers: [] };
    const name = fileName.replace(/\.(mjs|cjs)$/, ".js").replace(/\.(mts|cts)$/, ".ts");
    const leftovers: SlotLeftover[] = [];
    // Three passes, each over the previous one's output, so no two edits of a pass overlap.
    let out = text;
    for (const pass of [renameEdits, overrideMapEdits, elementPropEdits]) {
        const file = projectFor(tsm).createSourceFile(name, out, { overwrite: true });
        const edits = pass(file, tsm, leftovers);
        file.getProject().removeSourceFile(file);
        out = apply(out, edits);
    }
    leftovers.sort((a, b) => a.line - b.line);
    return { text: out, leftovers };
}

function apply(text: string, edits: Edit[]): string {
    let out = text;
    for (const edit of [...edits].sort((a, b) => b.start - a.start)) {
        out = out.slice(0, edit.start) + edit.text + out.slice(edit.end);
    }
    return out;
}

const projects = new WeakMap<TsMorph, Project>();
function projectFor(tsm: TsMorph): Project {
    let project = projects.get(tsm);
    if (!project) {
        project = new tsm.Project({ useInMemoryFileSystem: true, compilerOptions: { allowJs: true, jsx: tsm.ts.JsxEmit.Preserve } });
        projects.set(tsm, project);
    }
    return project;
}

/** The local names a file imports from the packages `from` matches, by their exported name. */
function importedLocals(file: SourceFile, from: RegExp): Map<string, string> {
    const locals = new Map<string, string>();
    for (const declaration of file.getImportDeclarations()) {
        if (!from.test(declaration.getModuleSpecifierValue())) continue;
        for (const specifier of declaration.getNamedImports()) {
            locals.set(specifier.getNameNode().getText(), specifier.getAliasNode()?.getText() ?? specifier.getNameNode().getText());
        }
    }
    return locals;
}

// ── Pass 1: the renamed exports, and the names a part slot is read by ────

function renameEdits(file: SourceFile, tsm: TsMorph, leftovers: SlotLeftover[]): Edit[] {
    const { Node: N } = tsm;
    const edits: Edit[] = [];
    const replace = (node: Node, text: string) => edits.push({ start: node.getStart(), end: node.getEnd(), text });
    /** Local names bound to a renamed export → the name each becomes, and whether a use is a list. */
    const locals = new Map<string, { next: string; list: boolean; exported: string }>();
    /** Local names the part-slot hook is imported under (old or new). */
    const hooks = new Set<string>();

    for (const declaration of file.getImportDeclarations()) {
        const from = declaration.getModuleSpecifierValue();
        const renames = SLOT_PACKAGES.test(from) ? SLOT_RENAMED_EXPORTS : FORMS.test(from) ? FORMS_RENAMED_EXPORTS : undefined;
        if (!renames) continue;
        const specifiers = declaration.getNamedImports();
        let changed = false;
        const seen = new Set<string>();
        const written: string[] = [];
        for (const specifier of specifiers) {
            const imported = specifier.getNameNode().getText();
            const alias = specifier.getAliasNode()?.getText();
            const typeOnly = specifier.isTypeOnly() ? "type " : "";
            if (imported === "useComponentOverride" || imported === "useSlotComponent") hooks.add(alias ?? imported);
            const removed = renames === SLOT_RENAMED_EXPORTS ? own(SLOT_REMOVED_EXPORTS, imported) : undefined;
            if (removed !== undefined) {
                leftovers.push({ line: specifier.getStartLineNumber(), message: `\`${imported}\` is gone in 1.0: ${removed}.` });
            }
            const next = own(renames, imported);
            if (next === undefined) {
                seen.add(alias ?? imported);
                written.push(specifier.getText());
                continue;
            }
            changed = true;
            if (!alias) locals.set(imported, { next, list: renames === SLOT_RENAMED_EXPORTS && LIST_TYPES.has(imported), exported: imported });
            else locals.set(alias, { next: alias, list: false, exported: imported });
            const local = alias ?? next;
            // Two old names that are one new name (`AppComponentName`, `CollectionComponentName`): one import.
            if (seen.has(local)) continue;
            seen.add(local);
            written.push(`${typeOnly}${next}${alias ? ` as ${alias}` : ""}`);
            if (alias && renames === SLOT_RENAMED_EXPORTS && LIST_TYPES.has(imported)) {
                leftovers.push({ line: specifier.getStartLineNumber(), message: `\`${imported}\` (imported as \`${alias}\`) is a list now: \`${next}[]\`. Write \`${alias}[]\` where it is used.` });
            }
        }
        const bindings = declaration.getImportClause()?.getNamedBindings();
        if (changed && bindings) replace(bindings, `{ ${written.join(", ")} }`);
    }
    for (const declaration of file.getExportDeclarations()) {
        const from = declaration.getModuleSpecifierValue();
        if (from === undefined || !SLOT_PACKAGES.test(from)) continue;
        for (const specifier of declaration.getNamedExports()) {
            const exported = specifier.getNameNode().getText();
            const next = own(SLOT_RENAMED_EXPORTS, exported);
            if (next === undefined) continue;
            if (LIST_TYPES.has(exported)) {
                leftovers.push({ line: specifier.getStartLineNumber(), message: `\`${exported}\` is gone in 1.0: export \`type ${specifier.getAliasNode()?.getText() ?? exported} = ${next}[]\` instead.` });
                continue;
            }
            replace(specifier.getNameNode(), specifier.getAliasNode() ? next : `${next} as ${exported}`);
        }
    }

    /** The local names of the part-name types, as the file wrote them. */
    const partNameTypes = new Set([...locals].filter(([, local]) => local.next === "PartSlotName" || ["OverridableComponentName", "AppComponentName", "CollectionComponentName"].includes(local.exported)).map(([name]) => name));
    file.forEachDescendant(node => {
        if (N.isTypeReference(node)) {
            const typeName = node.getTypeName().getText();
            const local = locals.get(typeName);
            if (local && local.next !== typeName) {
                // `ComponentOverride<Props>` and the maps take no props now.
                if (local.list || local.exported === "ComponentOverride") replace(node, local.list ? `${local.next}[]` : local.next);
                else replace(node.getTypeName(), local.next);
                return undefined;
            }
        }
        if (N.isIdentifier(node)) {
            const text = node.getText();
            const local = locals.get(text);
            const parent = node.getParent();
            if (local && local.next !== text && parent && !N.isImportSpecifier(parent) && !N.isExportSpecifier(parent) && !N.isTypeReference(parent)) {
                const isMemberName = (N.isPropertyAccessExpression(parent) || N.isQualifiedName(parent)) && parent.getChildAtIndex(parent.getChildCount() - 1) === node;
                const isKey = (N.isPropertyAssignment(parent) || N.isPropertySignature(parent) || N.isMethodDeclaration(parent) || N.isPropertyDeclaration(parent) || N.isJsxAttribute(parent)) && parent.getNameNode() === node;
                if (N.isShorthandPropertyAssignment(parent)) replace(node, `${text}: ${local.next}`);
                else if (!isMemberName && !isKey) replace(node, local.next);
            }
        }
        // A part's name: the hook's first argument, or a value typed as one.
        const named = N.isCallExpression(node) && hooks.has(node.getExpression().getText())
            ? node.getArguments()[0]
            : N.isVariableDeclaration(node) && partNameTypes.has(node.getTypeNode()?.getText() ?? "")
                ? node.getInitializer()
                : undefined;
        if (named && (N.isStringLiteral(named) || N.isNoSubstitutionTemplateLiteral(named))) {
            const next = own(PART_SLOT_NAMES, named.getLiteralText());
            if (next !== undefined) replace(named, `${named.getText()[0]}${next}${named.getText()[0]}`);
        }
        return undefined;
    });
    return edits;
}

// ── Pass 2: override maps become lists, `components` becomes `slots` ────

/** The old part name a property of an override map is keyed by, or undefined when it is not one. */
function overrideKey(property: Node, tsm: TsMorph): string | undefined {
    const { Node: N } = tsm;
    if (!N.isPropertyAssignment(property)) return undefined;
    const key = property.getNameNode();
    const name = N.isStringLiteral(key) || N.isNoSubstitutionTemplateLiteral(key) ? key.getLiteralText() : N.isIdentifier(key) ? key.getText() : undefined;
    return name !== undefined && own(PART_SLOT_NAMES, name) !== undefined ? name : undefined;
}

/**
 * Whether an object literal is an override map: every property one of the
 * part names, holding `{ Component, … }` — or, for a dotted name no other
 * object is keyed by, any value.
 */
function isOverrideMap(object: ObjectLiteralExpression, tsm: TsMorph): boolean {
    const { Node: N } = tsm;
    const properties = object.getProperties();
    return properties.length > 0 && properties.every(property => {
        const key = overrideKey(property, tsm);
        if (key === undefined || !N.isPropertyAssignment(property)) return false;
        const value = property.getInitializer();
        if (value && N.isObjectLiteralExpression(value)) {
            return value.getProperties().some(entry => (N.isPropertyAssignment(entry) || N.isShorthandPropertyAssignment(entry)) && entry.getName() === "Component");
        }
        return key.includes(".");
    });
}

/** An override map's entries as slot contributions, each `{ slot, … }`. */
function contributions(object: ObjectLiteralExpression, tsm: TsMorph): string[] {
    const { Node: N } = tsm;
    return object.getProperties().map(property => {
        const key = overrideKey(property, tsm);
        if (key === undefined || !N.isPropertyAssignment(property)) return property.getText();
        const slot = `slot: ${JSON.stringify(PART_SLOT_NAMES[key])}`;
        const value = property.getInitializer();
        if (value && N.isObjectLiteralExpression(value)) {
            const kept = value.getProperties().filter(entry => !(N.isPropertyAssignment(entry) || N.isShorthandPropertyAssignment(entry)) || entry.getName() !== "wrap");
            return `{ ${[slot, ...kept.map(entry => entry.getText())].join(", ")} }`;
        }
        const text = value?.getText() ?? "undefined";
        return `{ ${slot}, ...${N.isIdentifier(value) ? text : `(${text})`} }`;
    });
}

/** A list's text from its entries, on one line or one entry a line as the original object was written. */
function listText(entries: string[], original: Node): string {
    if (!original.getText().includes("\n")) return `[${entries.join(", ")}]`;
    const indent = /\n([ \t]*)\S/.exec(original.getText())?.[1] ?? "    ";
    const closing = indent.replace(/( {4}|\t)$/, "");
    return `[\n${entries.map(entry => `${indent}${entry}`).join(",\n")}\n${closing}]`;
}

/** The text of `value` read as a list's entries: spread when it is not a list literal. */
function asEntries(value: Node, tsm: TsMorph): string[] {
    const { Node: N } = tsm;
    if (N.isArrayLiteralExpression(value)) return value.getElements().map(element => element.getText());
    const text = value.getText();
    return [`...${N.isIdentifier(value) || N.isPropertyAccessExpression(value) ? text : `(${text})`}`];
}

/** The range that removes one of `siblings` with its separator; `before` is what precedes the first (a JSX tag's name). */
function removal(node: Node, siblings: Node[], before?: Node): Edit {
    const index = siblings.indexOf(node);
    if (index < siblings.length - 1) return { start: node.getStart(), end: siblings[index + 1].getStart(), text: "" };
    if (index > 0) return { start: siblings[index - 1].getEnd(), end: node.getEnd(), text: "" };
    return { start: before ? before.getEnd() : node.getStart(), end: node.getEnd(), text: "" };
}

function overrideMapEdits(file: SourceFile, tsm: TsMorph): Edit[] {
    const { Node: N } = tsm;
    const edits: Edit[] = [];
    const appLocals = importedLocals(file, SLOT_PACKAGES);
    const corabaseTags = new Set([appLocals.get("Corabase")].filter((tag): tag is string => tag !== undefined));
    const customizeTable = appLocals.get("customizeTable");

    /** The converted text of each override map, by the node's start. */
    const converted = new Map<number, { node: ObjectLiteralExpression; text: string; entries: string[] }>();
    file.forEachDescendant(node => {
        if (N.isObjectLiteralExpression(node) && isOverrideMap(node, tsm)) {
            const entries = contributions(node, tsm);
            converted.set(node.getStart(), { node, text: listText(entries, node), entries });
            return undefined;
        }
        return undefined;
    });
    const consumed = new Set<number>();
    /** The value's text as a list, the override map converted. */
    const valueText = (value: Node): string => {
        const map = converted.get(value.getStart());
        if (map && map.node === value) {
            consumed.add(value.getStart());
            return map.text;
        }
        return value.getText();
    };
    const valueEntries = (value: Node): string[] => {
        const map = converted.get(value.getStart());
        if (map && map.node === value) {
            consumed.add(value.getStart());
            return map.entries;
        }
        return asEntries(value, tsm);
    };

    // `components` in an object: a collection's, `customizeTable`'s, or holding an override map.
    file.forEachDescendant(node => {
        if (!N.isObjectLiteralExpression(node)) return undefined;
        const properties = node.getProperties();
        const components = properties.find(property => (N.isPropertyAssignment(property) || N.isShorthandPropertyAssignment(property)) && property.getName() === "components");
        if (!components) return undefined;
        const value = N.isPropertyAssignment(components) ? components.getInitializer() : undefined;
        const holdsMap = value !== undefined && N.isObjectLiteralExpression(value) && converted.has(value.getStart());
        const call = node.getParent();
        const isCustomizeTable = call !== undefined && N.isCallExpression(call) && customizeTable !== undefined && call.getExpression().getText() === customizeTable && call.getArguments()[1] === node;
        if (!holdsMap && !isCustomizeTable) return undefined;
        const slots = properties.find(property => (N.isPropertyAssignment(property) || N.isShorthandPropertyAssignment(property)) && property.getName() === "slots");
        if (!slots) {
            if (N.isShorthandPropertyAssignment(components)) edits.push({ start: components.getStart(), end: components.getEnd(), text: "slots: components" });
            else if (N.isPropertyAssignment(components)) {
                edits.push({ start: components.getNameNode().getStart(), end: components.getNameNode().getEnd(), text: "slots" });
                if (value) edits.push({ start: value.getStart(), end: value.getEnd(), text: valueText(value) });
            }
            return undefined;
        }
        // Both: one list, the slots first.
        const slotsValue = N.isPropertyAssignment(slots) ? slots.getInitializer() : N.isShorthandPropertyAssignment(slots) ? slots.getNameNode() : undefined;
        const componentsValue = value ?? (N.isShorthandPropertyAssignment(components) ? components.getNameNode() : undefined);
        if (!slotsValue || !componentsValue) return undefined;
        const merged = [...asEntries(slotsValue, tsm), ...valueEntries(componentsValue)];
        edits.push({ start: slots.getStart(), end: slots.getEnd(), text: `slots: ${listText(merged, slotsValue)}` });
        edits.push(removal(components, properties));
        return undefined;
    });

    // `<Corabase components>`.
    file.forEachDescendant(node => {
        if (!(N.isJsxOpeningElement(node) || N.isJsxSelfClosingElement(node))) return undefined;
        if (!corabaseTags.has(node.getTagNameNode().getText())) return undefined;
        const attributes = node.getAttributes();
        const components = attributes.find((attribute): attribute is JsxAttribute => N.isJsxAttribute(attribute) && attribute.getNameNode().getText() === "components");
        if (!components) return undefined;
        const initializer = components.getInitializer();
        const expression = initializer && N.isJsxExpression(initializer) ? initializer.getExpression() : undefined;
        const slots = attributes.find((attribute): attribute is JsxAttribute => N.isJsxAttribute(attribute) && attribute.getNameNode().getText() === "slots");
        const slotsInitializer = slots?.getInitializer();
        const slotsExpression = slotsInitializer && N.isJsxExpression(slotsInitializer) ? slotsInitializer.getExpression() : undefined;
        if (!slots || !slotsExpression) {
            edits.push({ start: components.getNameNode().getStart(), end: components.getNameNode().getEnd(), text: "slots" });
            if (expression) edits.push({ start: expression.getStart(), end: expression.getEnd(), text: valueText(expression) });
            return undefined;
        }
        if (!expression) return undefined;
        const merged = [...asEntries(slotsExpression, tsm), ...valueEntries(expression)];
        edits.push({ start: slotsExpression.getStart(), end: slotsExpression.getEnd(), text: listText(merged, slotsExpression) });
        edits.push(removal(components, attributes, node.getTagNameNode()));
        return undefined;
    });

    // An override map anywhere else (a variable, a collection built elsewhere): the list.
    for (const [start, map] of converted) {
        if (consumed.has(start)) continue;
        if (edits.some(edit => edit.start <= start && map.node.getEnd() <= edit.end)) continue;
        edits.push({ start, end: map.node.getEnd(), text: map.text });
    }
    return edits;
}

// ── Pass 3: the element props move into `<Corabase slots>` ──────────────

function elementPropEdits(file: SourceFile, tsm: TsMorph, leftovers: SlotLeftover[]): Edit[] {
    const { Node: N } = tsm;
    const edits: Edit[] = [];
    const locals = importedLocals(file, ELEMENT_PACKAGES);
    /** Local tag name → the component it is. */
    const tags = new Map<string, string>();
    for (const component of Object.keys(ELEMENT_PROP_SLOTS)) {
        const local = locals.get(component);
        if (local) tags.set(local, component);
    }
    if (tags.size === 0) return edits;
    const corabaseTag = locals.get("Corabase");

    const corabaseElements: (JsxOpeningElement | JsxSelfClosingElement)[] = [];
    /** `prop={<Home />}`: the component itself is what the slot takes. */
    const movable: { slot: string; component: string; prop: string; owner: string; edit: Edit; line: number }[] = [];
    file.forEachDescendant(node => {
        if (!(N.isJsxOpeningElement(node) || N.isJsxSelfClosingElement(node))) return undefined;
        const tag = node.getTagNameNode().getText();
        if (corabaseTag !== undefined && tag === corabaseTag) corabaseElements.push(node);
        const owner = tags.get(tag);
        if (!owner) return undefined;
        const attributes = node.getAttributes();
        for (const attribute of attributes) {
            if (!N.isJsxAttribute(attribute)) continue;
            const prop = attribute.getNameNode().getText();
            const slot = own(ELEMENT_PROP_SLOTS[owner], prop);
            if (slot === undefined) continue;
            const initializer = attribute.getInitializer();
            const expression = initializer && N.isJsxExpression(initializer) ? initializer.getExpression() : undefined;
            if (expression && N.isIdentifier(expression) && expression.getText() === "undefined") {
                edits.push(removal(attribute, attributes, node.getTagNameNode()));
                continue;
            }
            if (expression && N.isJsxSelfClosingElement(expression) && expression.getAttributes().length === 0) {
                movable.push({ slot, component: expression.getTagNameNode().getText(), prop, owner, edit: removal(attribute, attributes, node.getTagNameNode()), line: attribute.getStartLineNumber() });
                continue;
            }
            leftovers.push({
                line: attribute.getStartLineNumber(),
                message: `\`<${owner} ${prop}>\` is gone in 1.0: put the component in the \`${slot}\` slot, \`<Corabase slots={[{ slot: "${slot}", Component }]}>\`. It is handed its props there.`
            });
        }
        return undefined;
    });
    if (movable.length === 0) return edits;
    if (corabaseElements.length !== 1) {
        // No `<Corabase>` in this file, or several: the move is the project's to make.
        for (const { slot, component, prop, owner, line } of movable) {
            leftovers.push({ line, message: `\`<${owner} ${prop}>\` is gone in 1.0: put \`${component}\` in the \`${slot}\` slot, \`<Corabase slots={[{ slot: "${slot}", Component: ${component} }]}>\`.` });
        }
        return edits;
    }
    edits.push(...movable.map(({ edit }) => edit));
    const entries = movable.map(({ slot, component }) => `{ slot: ${JSON.stringify(slot)}, Component: ${component} }`);
    const corabase = corabaseElements[0];
    const slotsAttribute = corabase.getAttributes().find((attribute): attribute is JsxAttribute => N.isJsxAttribute(attribute) && attribute.getNameNode().getText() === "slots");
    const initializer = slotsAttribute?.getInitializer();
    const expression = initializer && N.isJsxExpression(initializer) ? initializer.getExpression() : undefined;
    if (expression) {
        edits.push({ start: expression.getStart(), end: expression.getEnd(), text: listText([...asEntries(expression, tsm), ...entries], expression) });
    } else {
        const tagName = corabase.getTagNameNode();
        edits.push({ start: tagName.getEnd(), end: tagName.getEnd(), text: ` slots={[${entries.join(", ")}]}` });
    }
    return edits;
}

/**
 * Prose that names the overrides: the agent instruction files a project keeps
 * (`AGENTS.md`, `ai-instructions.md`, …). An override name only where it is
 * quoted (`` `Entity.Form` ``, `"Entity.Form"`), the renamed exports as
 * words, and `<Corabase components>`.
 */
export function rewriteSlotsInProse(text: string): string {
    const names = Object.keys(PART_SLOT_NAMES).sort((a, b) => b.length - a.length).map(name => name.replace(/\./g, "\\."));
    const quoted = new RegExp(`([\`"])(${names.join("|")})\\1`, "g");
    const exports = { ...SLOT_RENAMED_EXPORTS };
    const words = new RegExp(`(?<![\\w$/.-])(${Object.keys(exports).sort((a, b) => b.length - a.length).join("|")})(?![\\w$])`, "g");
    return text
        .replace(/<Corabase components\b/g, "<Corabase slots")
        .replace(quoted, (_match: string, quote: string, name: string) => `${quote}${PART_SLOT_NAMES[name]}${quote}`)
        .replace(words, (match: string) => (LIST_TYPES.has(match) ? `${exports[match]}[]` : exports[match] ?? match));
}
