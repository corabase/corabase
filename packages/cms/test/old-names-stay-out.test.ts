import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "@jest/globals";

/**
 * Our own code writes the names the panel's props have now.
 *
 * The names they had before still work, for a project written against them, so
 * nothing breaks when one of ours goes on using them: it warns in every app,
 * about code the app cannot change. And an object handed to an app without its
 * old names breaks only the apps that read them.
 */
const ROOT = path.resolve(__dirname, "../../..");
const SOURCES = [
    ...["app", "cms", "cms-types", "studio", "ui", "types", "common", "firebase", "mcp-apps", "plugin-ai", "plugin-insights", "plugin-review", "server", "server-postgres"]
        .flatMap(name => [`packages/${name}/src`, `packages/${name}/test`]),
    "packages/cms/recipes",
    "app/frontend/src"
];

/** Names that nothing else has. */
const OLD_NAMES = new Set([
    "parentEntityIds", "onEntityClick", "highlightedEntities", "selectedEntityId",
    "collectionEntitiesCount", "entitiesDisplayedFirst", "EntityFormActionsComponent"
]);
const OLD_TYPES = new Set(["EntityStatus", "EntityHistoryEntry"]);

/**
 * What takes a record as the admin holds it as `adminRow`, and its id as
 * `rowId`. `entity`, `entityId` and `row` are good names anywhere else: a
 * `row` is the one the server sends, and here it is a mistake that compiles
 * wherever the record is optional.
 */
const TAKES_A_ROW = new Set([
    "AdminRowForm", "CollectionRowActions", "DetailViewBinding", "EditFormActions", "EditViewBinding", "EntityFormActions",
    "PropertyTableCell", "RowCardBinding", "RowFormBinding", "RowPreviewBinding", "RowViewBinding",
    "useEntityDisplay", "useEntityDisplayValues", "useHistory", "useRowTitle"
]);

/** The names of those that are one mistake or another in {@link TAKES_A_ROW}. */
const NOT_THE_ADMINS = new Set(["entity", "entityId", "row"]);
/** The forms, which take the row the server sends. */
const TAKES_THE_SERVERS = new Set(["AdminRowForm", "RowFormBinding"]);

/** The callbacks of an app's that are handed an object with a renamed member. A test may stand in for the panel. */
const HANDED = new Set([
    "barActions", "customFieldValidator", "exportAllowed", "getPropertyFor", "onColumnsReorder", "onKanbanColumnsReorder",
    "onTabChange", "tableRowActionsBuilder", "uniqueFieldValidator", "validator"
]);

/** `<file>#<name>`: where the old name has to be written. */
const EXEMPT = new Set([
    // Which slots' props have an old name, said in a type.
    "packages/cms-types/src/types/slots.tsx#parentEntityIds",
    "packages/cms/src/types/slots.ts#parentEntityIds",
    "packages/cms/src/components/CollectionViewBinding/builtin_action_props.ts#parentEntityIds",
    // The kit has no dependency to take the helper from, and reads the old prop itself.
    "packages/ui/src/views/ListView.tsx#selectedEntityId",
    // It is not `onRowClick` by another name: this is what tells them apart.
    "packages/app/src/hooks/useRowClick.ts#onEntityClick",
    "packages/app/src/hooks/slot_old_names.ts#onEntityClick",
    // The tests that the old names work.
    "packages/cms/test/components/row_click_is_one_shape.test.tsx#onEntityClick",
    "packages/cms/test/components/slot_components_of_043.test.tsx#parentEntityIds",
    ...[...OLD_NAMES].filter(name => name !== "onEntityClick").map(name => `packages/cms/test/old_prop_names.test.tsx#${name}`),
    "packages/cms/test/old_prop_names.test.tsx#entityId",
    "packages/app/test/hooks/slot_old_names.test.tsx#parentEntityIds",
    "packages/cms-types/test/renamed_members.test.ts#parentEntityIds",
    "packages/cms-types/test/renamed_members.test.ts#EntityStatus",
    "packages/cms-types/test/renamed_members.test.ts#EntityHistoryEntry",
    "packages/ui/test/list_view_old_name.test.tsx#selectedEntityId"
]);

function sources(directory: string): string[] {
    if (!fs.existsSync(directory)) return [];
    return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
        const file = path.join(directory, entry.name);
        if (entry.isDirectory()) return entry.name === "node_modules" ? [] : sources(file);
        return /\.tsx?$/.test(entry.name) && !entry.name.endsWith(".d.ts") ? [file] : [];
    });
}

const isDeprecated = (node: ts.Node): boolean => {
    for (let at: ts.Node | undefined = node; at && !ts.isSourceFile(at); at = at.parent) {
        if (ts.getJSDocDeprecatedTag(at)) return true;
    }
    return false;
};

/** `{ parentEntityIds: "parentRowIds" }`: the table a helper reads. */
const isTableKey = (node: ts.Node): boolean =>
    ts.isPropertyAssignment(node.parent) && node.parent.name === node && ts.isStringLiteral(node.parent.initializer);

const lastName = (expression: ts.Expression): string | undefined => {
    if (ts.isNonNullExpression(expression)) return lastName(expression.expression);
    if (ts.isPropertyAccessExpression(expression)) return expression.name.text;
    return ts.isIdentifier(expression) ? expression.text : undefined;
};

/** The object an argument is, written in place or as a `const` of the same file. */
function literal(argument: ts.Expression | undefined, source: ts.SourceFile): ts.ObjectLiteralExpression | undefined {
    if (!argument || ts.isObjectLiteralExpression(argument)) return argument;
    if (!ts.isIdentifier(argument)) return undefined;
    let found: ts.ObjectLiteralExpression | undefined;
    const visit = (node: ts.Node) => {
        if (ts.isVariableDeclaration(node) && node.name.getText(source) === argument.text && node.initializer
            && ts.isObjectLiteralExpression(node.initializer)) found = node.initializer;
        ts.forEachChild(node, visit);
    };
    visit(source);
    return found;
}

/** The function an initializer is, through `useCallback(…)` and the like. */
function functionIn(node: ts.Node | undefined): ts.ArrowFunction | ts.FunctionExpression | undefined {
    if (!node) return undefined;
    if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return node;
    if (ts.isJsxExpression(node)) return functionIn(node.expression);
    return ts.isCallExpression(node) ? functionIn(node.arguments[0]) : undefined;
}

interface Finding { name: string; line: number; what: string }

function oldNamesIn(text: string, fileName = "x.tsx"): Finding[] {
    const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, fileName.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const found: Finding[] = [];
    const add = (node: ts.Node, name: string, what: string) =>
        found.push({ name, what, line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1 });
    const visit = (node: ts.Node) => {
        if ((ts.isIdentifier(node) || ts.isStringLiteralLike(node)) && OLD_NAMES.has(node.text) && !isTableKey(node) && !isDeprecated(node)) {
            add(node, node.text, "is an old name");
        }
        if (ts.isImportSpecifier(node) && OLD_TYPES.has((node.propertyName ?? node.name).text)
            && /["']@corabase\/types["']/.test(node.parent.parent.parent.getText(source))) {
            add(node, (node.propertyName ?? node.name).text, "is an old name");
        }
        if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && TAKES_A_ROW.has(node.tagName.getText(source))) {
            for (const attribute of node.attributes.properties) {
                const name = attribute.name?.getText(source);
                if (name && NOT_THE_ADMINS.has(name) && !(name === "row" && TAKES_THE_SERVERS.has(node.tagName.getText(source)))) add(attribute, name, `is not a prop of ${node.tagName.getText(source)}`);
            }
        }
        if ((ts.isVariableDeclaration(node) || ts.isJsxAttribute(node) || ts.isPropertyAssignment(node)) && HANDED.has(node.name.getText(source))) {
            const parameter = functionIn(node.initializer)?.parameters[0]?.name;
            for (const element of parameter && ts.isObjectBindingPattern(parameter) ? parameter.elements : []) {
                const name = (element.propertyName ?? element.name).getText(source);
                if (NOT_THE_ADMINS.has(name)) add(element, name, `is not a name of what ${node.name.getText(source)} is handed`);
            }
        }
        if (ts.isCallExpression(node)) {
            const callee = lastName(node.expression) ?? "";
            if (TAKES_A_ROW.has(callee)) {
                for (const argument of node.arguments) {
                    for (const property of literal(argument, source)?.properties ?? []) {
                        const name = property.name?.getText(source);
                        if (name && NOT_THE_ADMINS.has(name)) add(property, name, `is not a name of what ${callee} takes`);
                    }
                }
            }
            if (HANDED.has(callee) && node.arguments[0] && ts.isObjectLiteralExpression(node.arguments[0])) {
                add(node, callee, "is handed its argument without the names it had before: wrap it in withOldNames");
            }
        }
        ts.forEachChild(node, visit);
    };
    visit(source);
    return found;
}

describe("the names the panel's props had before", () => {
    it("are recognised wherever they can be written", () => {
        const names = (text: string) => oldNamesIn(text).map(({ name }) => name);
        expect(names("const a = <X parentEntityIds={[]}/>;")).toEqual(["parentEntityIds"]);
        expect(names("const { onEntityClick } = props; type T = Omit<P, \"highlightedEntities\">;")).toEqual(["onEntityClick", "highlightedEntities"]);
        expect(names("import type { EntityStatus } from \"@corabase/types\";")).toEqual(["EntityStatus"]);
        expect(names("const a = [<RowCardBinding entity={e}/>, <RowMeta entity={e}/>];")).toEqual(["entity"]);
        expect(names("const params = { collection, row: entity }; useEntityDisplay(\"title\", params);")).toEqual(["row"]);
        expect(names("const params = { collection, entity }; useEntityDisplay(\"title\", params);")).toEqual(["entity"]);
        expect(names("useHistory({ slug, entityId: id }); barActions?.({ path }); plugin.hooks!.onColumnsReorder!({ path });"))
            .toEqual(["entityId", "barActions", "onColumnsReorder"]);
    });

    it("are recognised where one of our functions reads them from what it is handed", () => {
        const names = (text: string) => oldNamesIn(text).map(({ name }) => name);
        expect(names("const tableRowActionsBuilder = useCallback(({ entity, size }) => null, []);")).toEqual(["entity"]);
        expect(names("const a = <X onTabChange={({ entityId: id }) => go(id)}/>;")).toEqual(["entityId"]);
        expect(names("const tableRowActionsBuilder = ({ adminRow: entity }) => null;")).toEqual([]);
    });

    it("may be declared deprecated, and written in a table for the helpers", () => {
        expect(oldNamesIn("interface P {\n/** @deprecated Use `rowCount` instead. */\ncollectionEntitiesCount?: number }")).toEqual([]);
        expect(oldNamesIn("const TABLE = { onEntityClick: \"onRowClick\" } as const; barActions(withOldNames(\"barActions\", { path }, TABLE));")).toEqual([]);
    });

    it("are written nowhere else in our own code", () => {
        const files = SOURCES.flatMap(directory => sources(path.join(ROOT, directory)));
        expect(files.length).toBeGreaterThan(1500);
        const used = new Set<string>();
        const left = files.flatMap(file => {
            if (file === __filename) return [];
            const text = fs.readFileSync(file, "utf-8");
            const place = path.relative(ROOT, file).split(path.sep).join("/");
            return oldNamesIn(text, file)
                .filter(({ name }) => {
                    if (HANDED.has(name) && !place.includes("/src/")) return false;
                    if (!EXEMPT.has(`${place}#${name}`)) return true;
                    used.add(`${place}#${name}`);
                    return false;
                })
                .map(({ name, line, what }) => `${place}:${line} \`${name}\` ${what}`);
        });
        expect(left).toEqual([]);
        expect([...EXEMPT].filter(place => !used.has(place))).toEqual([]);
    }, 120_000);
});
