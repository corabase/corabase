import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { expect, test } from "@jest/globals";

/**
 * What the kit, the admin and Studio show is written in the seven locales.
 *
 * A sentence typed into a component is English in a German panel, and nothing
 * else notices. Read here: the text of an element, the attributes and options
 * that end on screen or in a screen reader (`title`, `placeholder`,
 * `aria-label`, `message`…), and their defaults. `t("key") ?? "English"` is a
 * translated text with a fallback and passes.
 *
 * The kit has no locales of its own: its words are in `UiLabels`, in English
 * for an app without translations and filled by the panel.
 */
const PACKAGES = path.resolve(__dirname, "../..");
const SOURCES = ["ui", "app", "cms", "studio"];
const SHOWN = new Set([
    "title", "subtitle", "label", "placeholder", "alt", "aria-label", "aria-description", "aria-roledescription", "description",
    "helperText", "helpText", "hint", "tooltip", "error", "errorText", "message", "body", "text", "emptyText", "emptyComponent", "emptyMessage", "caption",
    "heading", "confirmLabel", "cancelLabel", "confirmText", "cancelText", "uploadDescription", "previewDescription", "searchPlaceholder", "noResultsText",
    "loadingText", "saveLabel", "header", "deniedTitle", "deniedHint", "closeLabel", "ariaLabel", "name", "reason", "disabledReason"
]);

/** A file, or a folder with its slash, and why its English stays. */
const EXEMPT: Record<string, string> = {
    "ui/src/hooks/UiLabelsContext.tsx": "the kit's own words, in English for an app without translations",
    "ui/src/util/lazy_chunk.ts": "the error's own message; the screen says it in the panel's language",
    "app/src/backend_guard.ts": "a build error, for the developer",
    "app/src/vitePlugin.ts": "a build warning, for the developer",
    "app/src/util/createFormexStub.tsx": "for the developer who calls it",
    "app/src/hooks/useClipboard.tsx": "for the developer who calls it",
    "app/src/hooks/data/useAggregate.tsx": "for the developer who calls it",
    "app/src/auth/google-sign-in.ts": "raised where there is no page to show it on",
    "app/src/auth/api.ts": "the browser's message, to recognise it",
    "app/src/components/SchemaDriftBanner.tsx": "the server's message, to recognise it",
    "app/src/collections/form-layout.ts": "a section's fallback title, translated where it is drawn",
    "cms/src/util/in_english.ts": "a copy of the English catalogue, held to it by a test",
    "cms/src/util/resolutions.ts": "a tab's fallback name, translated where it is drawn",
    "cms/src/components/field_configs.tsx": "a field kind's English name; `fieldKindName` translates it",
    "cms/src/saved_apps/SavedAppsView.tsx": "a view an app registers and names itself",
    "cms/src/saved_apps/saved_app_frame.tsx": "refusals read by the app in the frame",
    "cms/src/mcp_view/": "drawn inside Claude, without the panel or its language",
    "cms/src/tables/customize_table.ts": "for the developer who calls it",
    "cms/src/collection_editor/ConfigControllerProvider.tsx": "for the developer who calls it",
    "cms/src/collection_editor/liveSchemaClient.ts": "a reason no screen of the panel shows",
    "cms/src/collection_editor/useLocalCollectionsConfigController.tsx": "a reason no screen of the panel shows",
    "cms/src/collection_editor/relation_kinds.ts": "used by nothing",
    "cms/src/editor/selectors/color-selector.tsx": "used by nothing",
    "cms/src/data_export/export/fetch_export_data.ts": "thrown by a published reader, for its caller",
    "cms/src/selection/resolve_selection.ts": "thrown by a published reader, for its caller",
    "cms/src/data_import/utils/save_entities.ts": "the server's message, with its row counted as in the file",
    "studio/src/components/RLSEditor/policy-presets.ts": "a policy's name in Postgres",
    "studio/src/components/RLSEditor/saveRules.ts": "a cancellation, recognised by its name and not shown",
    "studio/src/components/ApiKeys/ApiKeysView.tsx": "a role's name",
    "studio/src/components/StorageView/StoragePoliciesPanel.tsx": "an example of roles' names"
};

const exemption = (relative: string) => Object.keys(EXEMPT).find(place => place.endsWith("/") ? relative.startsWith(place) : relative === place);
const used = new Set<string>();

function sources(directory: string): string[] {
    return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
        const file = path.join(directory, entry.name);
        if (entry.isDirectory()) return entry.name === "debug" || entry.name === "locales" ? [] : sources(file);
        return /\.tsx?$/.test(entry.name) && !/\.(test|d)\.tsx?$/.test(entry.name) ? [file] : [];
    });
}

/** A sample: an assignment, a comparison, a setting, SQL, a path or a file. */
const CODE = /\w \W?= |[<>]= |^[A-Z_]+=|^\w+: \{|^(SELECT|INSERT|UPDATE|DELETE|CREATE) |^\/\w|^\w+\.\w+$/;

/** Words for a person: a letter-only word of two letters or more, and not one token of code. */
function isProse(text: string, inElement: boolean): boolean {
    const trimmed = text.trim();
    if (!/[A-Za-z]{2,}/.test(trimmed)) return false;
    if (/^(text|bg|border)-/.test(trimmed)) return false;
    if (CODE.test(trimmed)) return false;
    if ((trimmed.match(/[A-Za-z]+/g) ?? []).every(word => SAME_EVERYWHERE.has(word))) return false;
    return inElement || /\s/.test(trimmed) || /^[A-Z][a-z]+[.…!?]*$/.test(trimmed);
}

const isTranslationCall = (node: ts.Node) => ts.isCallExpression(node) && /^(\w+\.)*(t|translate)$/.test(node.expression.getText());

function isTranslation(node: ts.Node): boolean {
    let found = false;
    const visit = (child: ts.Node) => {
        if (isTranslationCall(child)) found = true;
        if (!found) ts.forEachChild(child, visit);
    };
    visit(node);
    return found;
}

/** The literals an expression can come out as. */
function literals(node: ts.Node | undefined): ts.Node[] {
    if (!node) return [];
    if (ts.isStringLiteralLike(node)) return [node];
    if (ts.isTemplateExpression(node)) return [node];
    if (ts.isJsxExpression(node) || ts.isParenthesizedExpression(node)) return literals(node.expression);
    if (ts.isConditionalExpression(node)) return [...literals(node.whenTrue), ...literals(node.whenFalse)];
    if (ts.isBinaryExpression(node)) {
        const operator = node.operatorToken.kind;
        if (operator === ts.SyntaxKind.AmpersandAmpersandToken) return literals(node.right);
        if (operator === ts.SyntaxKind.PlusToken) return [...literals(node.left), ...literals(node.right)];
        if (operator === ts.SyntaxKind.BarBarToken || operator === ts.SyntaxKind.QuestionQuestionToken) {
            return isTranslation(node.left) ? [] : [...literals(node.left), ...literals(node.right)];
        }
    }
    return [];
}

/** A sentence typed anywhere but where a developer reads it: an error thrown, a log line. */
const isSentence = (text: string) => /^[A-Z][a-z'’]+,? ([a-z'’]+|…)/.test(text) || /^\S.* (is|are|was|not|cannot|could|must) /.test(text);
const FOR_DEVELOPERS = /^(console\.\w+|[A-Z]\w*Error|warn\w*|\w*Warn\w*|deprecat\w*|invariant|logger\.\w+)$/;

/** Names and terms written the same in every language: brands, SQL, formats, units. */
const SAME_EVERYWHERE = new Set(("Corabase Studio Google Apple GitHub LinkedIn TypeScript Markdown Esc " +
    "NULL NOT PK NN FK UNIQUE IDENTITY GENERATED USING WITH CHECK SELECT POST public enum uid " +
    "SQL RLS STORAGE REST WS MCP API JSON URL ERR ms GB MB KB Bearer").split(" "));

function untranslated(file: string): string[] {
    const text = fs.readFileSync(file, "utf-8");
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const relative = path.relative(PACKAGES, file);
    const found: string[] = [];
    const report = (node: ts.Node, inElement: boolean) => {
        const written = ts.isTemplateExpression(node)
            ? [node.head.text, ...node.templateSpans.map(span => span.literal.text)].join("…")
            : ts.isJsxText(node) || ts.isStringLiteralLike(node) ? node.text : "";
        const words = written.replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
        if (!isProse(words, inElement)) return;
        const exempt = exemption(relative);
        if (exempt) {
            used.add(exempt);
            return;
        }
        found.push(`${relative}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1} ${words}`);
    };
    const sentence = (node: ts.StringLiteralLike | ts.TemplateExpression) => {
        const fallback = ts.isBinaryExpression(node.parent) && node.parent.right === node && isTranslation(node.parent.left);
        const words = ts.isTemplateExpression(node) ? [node.head.text, ...node.templateSpans.map(span => span.literal.text)].join("…") : node.text;
        if (!fallback && isSentence(words)) report(node, false);
    };
    const visit = (node: ts.Node) => {
        // A sample of code is the same in every language.
        if (ts.isJsxElement(node) && /^(code|pre|kbd)$/.test(node.openingElement.tagName.getText(source))) return;
        // `name: "Edit", nameKey: "edit"`: the key translates it, the name is its fallback.
        if (ts.isPropertyAssignment(node) && ts.isObjectLiteralExpression(node.parent)) {
            const key = `${node.name.getText(source)}Key`;
            if (node.parent.properties.some(property => property.name?.getText(source) === key)) return;
        }
        if (ts.isJsxText(node)) report(node, true);
        else if (ts.isJsxExpression(node) && (ts.isJsxElement(node.parent) || ts.isJsxFragment(node.parent))) {
            literals(node).forEach(literal => report(literal, true));
        } else if (ts.isJsxAttribute(node) && SHOWN.has(node.name.getText(source)) && !/^\w*Icon\w*$/.test(node.parent.parent.tagName.getText(source))) {
            literals(node.initializer).forEach(literal => report(literal, false));
        } else if ((ts.isPropertyAssignment(node) || ts.isBindingElement(node)) && SHOWN.has((ts.isBindingElement(node) ? node.propertyName ?? node.name : node.name).getText(source).replace(/["']/g, ""))) {
            literals(node.initializer).forEach(literal => report(literal, false));
        }
        else if (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) sentence(node);
        if ((ts.isCallExpression(node) || ts.isNewExpression(node)) && (FOR_DEVELOPERS.test(node.expression.getText(source)) || isTranslationCall(node))) return;
        if (ts.isThrowStatement(node) || ts.isTypeNode(node)) return;
        ts.forEachChild(node, visit);
    };
    visit(source);
    return [...new Set(found)];
}

test("the text the kit, the admin and Studio show is translated", () => {
    const files = SOURCES.flatMap(name => sources(path.join(PACKAGES, name, "src")));
    expect(files.length).toBeGreaterThan(300);
    expect(files.flatMap(untranslated)).toEqual([]);
    // An exemption nothing needs any more goes.
    expect(Object.keys(EXEMPT).filter(place => !used.has(place))).toEqual([]);
});
