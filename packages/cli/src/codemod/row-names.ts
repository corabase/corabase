/**
 * `cora upgrade`'s rewrite of the admin names renamed for 1.0: Entity and
 * Record became Row (decision 8 of the 1.0 API lock).
 *
 * In a project's own source, as a project writes it:
 *
 * - a name imported from `@corabase/cms`, `@corabase/cms-types` or
 *   `@corabase/app` ({@link ROW_RENAMED_EXPORTS}): the import and every use of
 *   it in the file, or the import only when it is imported `as` another name.
 *   A re-export keeps the project's own export name (`RowForm as RecordForm`);
 * - the `customizeTable` options and `<CorabaseCMS>` props of the same family
 *   ({@link ROW_RENAMED_OPTION_KEYS}): object keys, JSX attributes, property
 *   reads and destructuring, keeping the project's own variable names;
 * - `CollectionPanel`'s render prop `rowActions` (now `renderRowActions`,
 *   since `rowActions` is the option above);
 * - the slot names ({@link ROW_RENAMED_SLOTS}) where a string says one.
 *
 * Only files that import from a `@corabase/` package are read, and only
 * syntax is: nothing is type-checked, so a local of the same name as an
 * imported one in an inner scope would be renamed too.
 */
import type { Node, Project, SourceFile } from "ts-morph";

/** The ts-morph module, loaded lazily by the run. */
export type TsMorph = typeof import("ts-morph");

/** The exports renamed for 1.0, old → new. */
export const ROW_RENAMED_EXPORTS: Readonly<Record<string, string>> = {
    canCreateEntity: "canCreateRow",
    canDeleteEntity: "canDeleteRow",
    canEditEntity: "canEditRow",
    clearEntityDrafts: "clearRowDrafts",
    clearEntityMemoryCache: "clearRowMemoryCache",
    collectionEntityDataOptions: "collectionAdminRowDataOptions",
    convertDataToEntity: "convertDataToAdminRow",
    copyEntityAction: "copyRowAction",
    deleteEntityAction: "deleteRowAction",
    deleteEntityWithCallbacks: "deleteRowWithCallbacks",
    downloadEntitiesExport: "downloadRowsExport",
    DownloadEntitiesExportParams: "DownloadRowsExportParams",
    editEntityAction: "editRowAction",
    Entity: "AdminRow",
    ENTITY_DISPLAY_ROLES: "ROW_DISPLAY_ROLES",
    EntityAction: "RowAction",
    EntityActionClickProps: "RowActionClickProps",
    entityActionName: "rowActionName",
    EntityActionState: "RowActionState",
    EntityCardBinding: "RowCardBinding",
    EntityChildView: "RowChildView",
    EntityCustomView: "RowCustomView",
    EntityCustomViewParams: "RowCustomViewParams",
    EntityDataOptions: "AdminRowDataOptions",
    EntityDisplay: "RowDisplay",
    EntityDisplayCache: "RowDisplayCache",
    entityDisplayKey: "rowDisplayKey",
    EntityDisplayKey: "RowDisplayKey",
    EntityDisplayResolver: "RowDisplayResolver",
    EntityDisplayResolverParams: "RowDisplayResolverParams",
    EntityDisplayRole: "RowDisplayRole",
    EntityDisplaySource: "RowDisplaySource",
    EntityFieldSlotProps: "RowFieldSlotProps",
    EntityForm: "AdminRowForm",
    EntityFormActionsProps: "RowFormActionsProps",
    EntityFormBinding: "RowFormBinding",
    EntityFormBindingProps: "RowFormBindingProps",
    EntityFormPanel: "RowFormPanel",
    EntityFormPanelProps: "RowFormPanelProps",
    EntityFormPanelSavedParams: "RowFormPanelSavedParams",
    EntityFormProps: "AdminRowFormProps",
    EntityLinkBuilder: "RowLinkBuilder",
    entityOfRow: "adminRowOfRow",
    EntityPreviewBinding: "RowPreviewBinding",
    EntityPreviewLayout: "RowPreviewLayout",
    EntityPreviewSlots: "RowPreviewSlots",
    EntityReference: "RowReference",
    EntityReferenceProps: "RowReferenceProps",
    EntityRelation: "RowRelation",
    EntityRowActionsProps: "RowActionsSlotProps",
    EntitySelection: "AdminRowSelection",
    EntitySelectionController: "AdminSelectionController",
    entitySelectionControllerOf: "adminSelectionControllerOf",
    EntityTableCell: "RowTableCell",
    EntityTableCellOpener: "RowTableCellOpener",
    EntityTableCellProps: "RowTableCellProps",
    EntityTableController: "AdminTableController",
    EntityValues: "RowValues",
    EntityViewBinding: "RowViewBinding",
    EntityViewBindingProps: "RowViewBindingProps",
    fetchAllEntitiesForExport: "fetchAllRowsForExport",
    getAdminEntityChildViews: "getAdminRowChildViews",
    getEntityChildViews: "getRowChildViews",
    getEntityCSVExportableData: "getRowCSVExportableData",
    getEntityFromCache: "getRowFromCache",
    getEntityFromMemoryCache: "getRowFromMemoryCache",
    getEntityImagePreviewPropertyKey: "getRowImagePreviewPropertyKey",
    getEntityJsonExportableData: "getRowJsonExportableData",
    getEntityPreviewKeys: "getRowPreviewKeys",
    getEntityTitlePropertyKey: "getRowTitlePropertyKey",
    getEntityTitlePropertyKeyForEntity: "getRowTitlePropertyKeyForRow",
    getEntityViewWidth: "getRowViewWidth",
    getInitialEntityValues: "getInitialRowValues",
    getSharedEntityDisplayCache: "getSharedRowDisplayCache",
    hasEntityId: "hasRowId",
    InferEntityType: "InferPropertiesRow",
    InlineEntityListPreview: "InlineRowListPreview",
    InlineEntityListPreviewProps: "InlineRowListPreviewProps",
    mergeEntityActions: "mergeRowActions",
    NavigationViewEntityCustomInternal: "NavigationViewRowCustomInternal",
    NavigationViewEntityInternal: "NavigationViewRowInternal",
    NestedEntityPreviewBoundary: "NestedRowPreviewBoundary",
    normalizeToEntityRelation: "normalizeToRowRelation",
    RecordDetail: "RowDetail",
    RecordDetailOptions: "RowDetailOptions",
    RecordDetailProps: "RowDetailProps",
    RecordForm: "RowForm",
    RecordFormOptions: "RowFormOptions",
    RecordFormProps: "RowFormProps",
    RecordMeta: "RowMeta",
    RecordPanelCollection: "RowPanelCollection",
    removeEntityFromCache: "removeRowFromCache",
    removeEntityFromMemoryCache: "removeRowFromMemoryCache",
    ResolvedNavigationEntity: "ResolvedNavigationRow",
    resolveEntityAction: "resolveRowAction",
    resolveEntityActionState: "resolveRowActionState",
    resolveEntityView: "resolveRowView",
    rowOfEntity: "rowOfAdminRow",
    saveEntityToCache: "saveRowToCache",
    saveEntityToMemoryCache: "saveRowToMemoryCache",
    saveEntityWithCallbacks: "saveRowWithCallbacks",
    SaveEntityWithCallbacksProps: "SaveRowWithCallbacksProps",
    saveImportedEntities: "saveImportedRows",
    TableEntityAction: "TableRowAction",
    TableEntityActionProps: "TableRowActionProps",
    TableEntityView: "TableRowView",
    unlinkEntityAction: "unlinkRowAction",
    updateRecord: "updateRow",
    UseEntityDisplayParams: "UseRowDisplayParams",
    UseEntityHistoryResult: "UseRowHistoryResult",
    useEntitySlots: "useRowSlots",
    useEntityTitle: "useRowTitle",
    wrapAsEntityData: "wrapAsAdminRowData"
};

/** The `customizeTable` options and `<CorabaseCMS>` props renamed for 1.0, old → new. */
export const ROW_RENAMED_OPTION_KEYS: Readonly<Record<string, string>> = {
    defaultEntityAction: "defaultRowAction",
    entityActions: "rowActions",
    entityViews: "rowViews",
    hideFromEntityViews: "hideFromRowViews",
    includeEntityLink: "includeRowLink",
    openEntityMode: "openRowMode"
};

/** The slot names renamed for 1.0, old → new. */
export const ROW_RENAMED_SLOTS: Readonly<Record<string, string>> = {
    "entity.row.actions": "row.actions",
    "entity.field.before": "field.before",
    "entity.field.after": "field.after"
};

/** The packages whose exports were renamed. */
const RENAMED_FROM = /^@corabase\/(?:cms|cms-types|app)(?:\/.*)?$/;

/** One replacement in the file's text. */
interface Edit {
    start: number;
    end: number;
    text: string;
}

function renamedExport(name: string): string | undefined {
    return Object.hasOwn(ROW_RENAMED_EXPORTS, name) ? ROW_RENAMED_EXPORTS[name] : undefined;
}

function renamedOption(name: string): string | undefined {
    return Object.hasOwn(ROW_RENAMED_OPTION_KEYS, name) ? ROW_RENAMED_OPTION_KEYS[name] : undefined;
}

/**
 * The file's text with the names renamed for 1.0 spelled the new way, or the
 * text as it was when it names none of them. `fileName` picks the parser
 * (`.tsx`, `.jsx` read JSX).
 */
export function rewriteRowNamesInSource(text: string, fileName: string, tsm: TsMorph): string {
    if (!/@corabase\//.test(text)) return text;
    const file = projectFor(tsm).createSourceFile(fileName.replace(/\.(mjs|cjs)$/, ".js").replace(/\.(mts|cts)$/, ".ts"), text, { overwrite: true });
    const edits = rowNameEdits(file, tsm);
    file.getProject().removeSourceFile(file);
    if (edits.length === 0) return text;
    let out = text;
    for (const edit of [...edits].sort((a, b) => b.start - a.start)) {
        out = out.slice(0, edit.start) + edit.text + out.slice(edit.end);
    }
    return out;
}

/** One in-memory project per ts-morph module: syntax only, nothing resolved. */
const projects = new WeakMap<TsMorph, Project>();
function projectFor(tsm: TsMorph): Project {
    let project = projects.get(tsm);
    if (!project) {
        project = new tsm.Project({ useInMemoryFileSystem: true, compilerOptions: { allowJs: true, jsx: tsm.ts.JsxEmit.Preserve } });
        projects.set(tsm, project);
    }
    return project;
}

function rowNameEdits(file: SourceFile, tsm: TsMorph): Edit[] {
    const { Node: N } = tsm;
    const edits = new Map<number, Edit>();
    const replace = (node: Node, text: string): void => {
        edits.set(node.getStart(), { start: node.getStart(), end: node.getEnd(), text });
    };

    /** Local names bound to a renamed export, with the name each becomes; and the namespace imports. */
    const locals = new Map<string, string>();
    const namespaces = new Set<string>();
    /** Local names `CollectionPanel` is imported under. */
    const panels = new Set<string>();

    for (const declaration of file.getImportDeclarations()) {
        if (!RENAMED_FROM.test(declaration.getModuleSpecifierValue())) continue;
        const namespace = declaration.getNamespaceImport();
        if (namespace) namespaces.add(namespace.getText());
        for (const specifier of declaration.getNamedImports()) {
            const imported = specifier.getNameNode();
            const name = imported.getText();
            if (name === "CollectionPanel") panels.add(specifier.getAliasNode()?.getText() ?? name);
            const next = renamedExport(name);
            if (next === undefined) continue;
            replace(imported, next);
            if (!specifier.getAliasNode()) locals.set(name, next);
        }
    }
    for (const declaration of file.getExportDeclarations()) {
        const from = declaration.getModuleSpecifierValue();
        if (from === undefined || !RENAMED_FROM.test(from)) continue;
        for (const specifier of declaration.getNamedExports()) {
            const exported = specifier.getNameNode();
            const next = renamedExport(exported.getText());
            if (next === undefined) continue;
            // The project's own export keeps its name: its importers are not rewritten.
            replace(exported, specifier.getAliasNode() ? next : `${next} as ${exported.getText()}`);
        }
    }
    const importsCorabase = file.getImportDeclarations().some(d => d.getModuleSpecifierValue().startsWith("@corabase/"))
        || file.getExportDeclarations().some(d => d.getModuleSpecifierValue()?.startsWith("@corabase/") === true);
    if (!importsCorabase) return [...edits.values()];

    file.forEachDescendant(node => {
        if (N.isIdentifier(node)) {
            const text = node.getText();
            const parent = node.getParent();
            // A use of an imported name, not a property of something else.
            const next = locals.get(text);
            if (next !== undefined && parent && !edits.has(node.getStart())) {
                const isMemberName = (N.isPropertyAccessExpression(parent) || N.isQualifiedName(parent)) && parent.getChildAtIndex(parent.getChildCount() - 1) === node;
                const isKey = (N.isPropertyAssignment(parent) || N.isPropertySignature(parent) || N.isMethodDeclaration(parent) || N.isPropertyDeclaration(parent) || N.isJsxAttribute(parent)) && parent.getNameNode() === node;
                const isSpecifier = N.isImportSpecifier(parent) || N.isExportSpecifier(parent);
                if (N.isShorthandPropertyAssignment(parent)) {
                    replace(node, `${text}: ${next}`);
                } else if (!isMemberName && !isKey && !isSpecifier) {
                    replace(node, next);
                }
            }
            // `cms.RecordForm`, `cms.Entity` (a type): through a namespace import.
            if (parent && (N.isPropertyAccessExpression(parent) || N.isQualifiedName(parent))) {
                const left = N.isPropertyAccessExpression(parent) ? parent.getExpression() : parent.getLeft();
                const right = N.isPropertyAccessExpression(parent) ? parent.getNameNode() : parent.getRight();
                const renamed = renamedExport(text);
                if (right === node && renamed !== undefined && namespaces.has(left.getText())) replace(node, renamed);
            }
        }
        // `CollectionPanel`'s render prop: `rowActions` is now the option list.
        if (N.isJsxAttribute(node)) {
            const name = node.getNameNode().getText();
            const element = node.getParent()?.getParent();
            const tag = element && (N.isJsxOpeningElement(element) || N.isJsxSelfClosingElement(element)) ? element.getTagNameNode().getText() : undefined;
            if (name === "rowActions" && tag !== undefined && panels.has(tag)) replace(node.getNameNode(), "renderRowActions");
            const next = renamedOption(name);
            if (next !== undefined) replace(node.getNameNode(), next);
        }
        // Option keys: an object key, a property read, a destructured property.
        if (N.isPropertyAssignment(node)) {
            const key = node.getNameNode();
            const name = N.isStringLiteral(key) ? key.getLiteralText() : key.getText();
            const next = renamedOption(name);
            if (next !== undefined) replace(key, N.isStringLiteral(key) ? JSON.stringify(next) : next);
        }
        if (N.isShorthandPropertyAssignment(node)) {
            const next = renamedOption(node.getName());
            if (next !== undefined) replace(node.getNameNode(), `${next}: ${node.getName()}`);
        }
        if (N.isPropertyAccessExpression(node)) {
            const next = renamedOption(node.getName());
            if (next !== undefined) replace(node.getNameNode(), next);
        }
        if (N.isBindingElement(node) && N.isObjectBindingPattern(node.getParent())) {
            const property = node.getPropertyNameNode();
            if (property) {
                const next = renamedOption(property.getText());
                if (next !== undefined) replace(property, next);
            } else {
                const next = renamedOption(node.getName());
                if (next !== undefined && !node.getDotDotDotToken()) replace(node.getNameNode(), `${next}: ${node.getName()}`);
            }
        }
        // A slot name, where a string says one.
        if (N.isStringLiteral(node) || N.isNoSubstitutionTemplateLiteral(node)) {
            const value = node.getLiteralText();
            if (Object.hasOwn(ROW_RENAMED_SLOTS, value)) {
                const quote = node.getText()[0];
                replace(node, `${quote}${ROW_RENAMED_SLOTS[value]}${quote}`);
            }
        }
        return undefined;
    });
    return [...edits.values()];
}

/**
 * Prose that names the renamed exports and options: the agent instruction
 * files a project keeps (`AGENTS.md`, `ai-instructions.md`, …). Whole words
 * only, and never the bare `Entity`, which prose uses for other things.
 */
export function rewriteRowNamesInProse(text: string): string {
    const names: Record<string, string> = { ...ROW_RENAMED_EXPORTS, ...ROW_RENAMED_OPTION_KEYS };
    delete names.Entity;
    const pattern = new RegExp(`(?<![\\w$/.-])(${Object.keys(names).sort((a, b) => b.length - a.length).join("|")})(?![\\w$])`, "g");
    return text.replace(pattern, (match: string) => names[match] ?? match);
}
