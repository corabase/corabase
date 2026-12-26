import fs from "node:fs";
import path from "node:path";
import ts from "typescript";
import { expect, test } from "@jest/globals";

/**
 * Every form control of the admin and Studio has a name.
 *
 * A checkbox, a switch or a select with a label drawn beside it, but not tied
 * to it, looks labelled and is announced as "checkbox, not checked", or for a
 * select as "Select an option". A name is a `label`, an `aria-label` or
 * `aria-labelledby`, a `Label` around it, or an `id` that a `Label` names.
 */
const PACKAGES = path.resolve(__dirname, "../..");
const SOURCES = ["app", "cms", "studio", "plugin-ai", "plugin-insights"];
const CONTROLS = new Set(["Checkbox", "BooleanSwitch", "BooleanSwitchWithLabel", "Select", "MultiSelect", "DateTimeField", "TextField", "TextareaAutosize", "input", "textarea", "select"]);
const NAMES = ["label", "aria-label", "aria-labelledby", "id"];

/** `<file>#<control>` */
const EXEMPT = new Set([
    // Its trigger is the cell's own preview, which names it with the values it shows.
    "cms/src/components/CollectionTableBinding/fields/VirtualTableSelect.tsx#MultiSelect"
]);

function sources(directory: string): string[] {
    return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
        const file = path.join(directory, entry.name);
        if (entry.isDirectory()) return entry.name === "debug" ? [] : sources(file);
        return entry.name.endsWith(".tsx") && !entry.name.endsWith(".test.tsx") ? [file] : [];
    });
}

function unnamedControls(file: string): string[] {
    const source = ts.createSourceFile(file, fs.readFileSync(file, "utf-8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const found: string[] = [];
    const visit = (node: ts.Node, inLabel: boolean) => {
        const opening = ts.isJsxElement(node) ? node.openingElement : ts.isJsxSelfClosingElement(node) ? node : undefined;
        const tag = opening?.tagName.getText(source);
        if (opening && tag && CONTROLS.has(tag) && !inLabel) {
            const properties = opening.attributes.properties;
            const hidden = properties.some(property => ts.isJsxAttribute(property)
                && /^(type="(hidden|file)"|hidden|aria-hidden.*)$/.test(property.getText(source)));
            const named = properties.some(property => ts.isJsxSpreadAttribute(property)
                || NAMES.includes(property.name.getText(source)));
            const place = `${path.relative(PACKAGES, file)}#${tag}`;
            if (!hidden && !named && !EXEMPT.has(place)) {
                found.push(`${place}:${source.getLineAndCharacterOfPosition(opening.getStart(source)).line + 1}`);
            }
        }
        const label = inLabel || tag === "Label" || tag === "label";
        ts.forEachChild(node, child => visit(child, label));
    };
    visit(source, false);
    return found;
}

test("every form control of the admin and Studio has a name", () => {
    const files = SOURCES.flatMap(name => sources(path.join(PACKAGES, name, "src")));
    expect(files.length).toBeGreaterThan(200);
    expect(files.flatMap(unnamedControls)).toEqual([]);
});
