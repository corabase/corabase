/**
 * `cora upgrade`'s rewrite of what 0.43 took off the things a project is
 * handed or calls: `rebase` on a backend and on a function's or cron job's
 * context, the positional arguments of the Postgres driver's factories, and
 * the props and options that went with their replacement in place.
 *
 * Which `rebase` is Corabase's is a question of types, so the project's source
 * is type-checked against {@link AMBIENT}: the removed members, on the types
 * that had them, each tagged with what to do about it. A project's own
 * interface with a `rebase` in it is another type, and stays.
 *
 * The same types carry what a later release renamed and keeps under its old
 * name, deprecated: a project moving to it is written in the new one.
 *
 * Run after `rewriteRemovedExports`: the ambient types have today's names.
 */
import type { ts as TS } from "ts-morph";
import { applyChanges, declaredNames, eachNode, lineOf, projectProgram, type ProjectProgram, type TextChange } from "./project-program";
import { renameBinding, type NameLeftover, type NamesRewrite } from "./removed-names";
import type { TsMorph } from "./row-names";

/**
 * The types that lost a member, with the member: `@now name` is a rename, and
 * `@gone what to do` is the project's to finish. A function tagged
 * `@options a b c` takes one object of those keys where it took them in order.
 * `@since version` is the release with the new name: a project moving to an
 * older one keeps the old name. `@yours what to write` is a member that still
 * works, deprecated, and whose successor is not the same thing by a new name:
 * `onRowClick` is handed the row and its id, where `onEntityClick` had a record.
 */
const AMBIENT = takingTypeArguments(`
interface Array<T> { [index: number]: T; length: number; forEach(each: (value: T, index: number) => void): void; map<U>(each: (value: T, index: number) => U): U[]; filter(each: (value: T, index: number) => unknown): T[]; }
interface ReadonlyArray<T> { readonly [index: number]: T; }
interface Promise<T> { then<U>(done: (value: T) => U | Promise<U>, failed?: (error: any) => any): Promise<U>; catch(failed: (error: any) => any): Promise<T>; }
interface PromiseLike<T> { then<U>(done: (value: T) => U): PromiseLike<U>; }
interface Boolean {} interface CallableFunction {} interface Function {} interface IArguments {} interface NewableFunction {} interface Number {} interface Object {} interface RegExp {} interface String {}
declare const process: { env: { [name: string]: string | undefined } };
declare namespace JSX { interface Element {} interface ElementAttributesProperty { props: {} } interface IntrinsicElements { [tag: string]: any } }

declare module "corabase:members" {
    interface HasServerClient {
        /** @now corabase */
        rebase: any;
        corabase: any;
    }
    export interface CorabaseBackend extends HasServerClient { [member: string]: any }
    export interface CorabaseBackendInstance extends HasServerClient { [member: string]: any }
    export interface CorabaseFunctionContext extends HasServerClient { [member: string]: any }
    export interface CronJobContext extends HasServerClient { log: any; [member: string]: any }
    export interface Remediation extends HasServerClient {}
    export interface CronJobDefinition { handler: (ctx: CronJobContext) => any; [member: string]: any }

    interface BackendOptions {
        /** @gone say it with \`provision\`, or with \`CORABASE_PROVISION\` in the environment */
        provisionSchema?: any;
        /** @gone it was the server's own: leave it out */
        provisioningDriverResult?: any;
        /** @gone it was the server's own: leave it out */
        functionsSelection?: any;
        /** @gone it was the server's own: leave it out */
        functionsUpstream?: any;
        /** @gone it was the server's own: leave it out */
        corsHandled?: any;
        /** @gone it was the server's own: leave it out */
        runtimeVersion?: any;
        [option: string]: any;
    }
    export type CorabaseBackendConfig = BackendOptions;
    export type CreateCorabaseBackendOptions = BackendOptions;
    export function createCorabaseBackend(options: BackendOptions): Promise<CorabaseBackend>;
    export function initializeCorabaseBackend(options: BackendOptions): Promise<CorabaseBackendInstance>;
    export function defineFunction(definition: (app: any, ctx: CorabaseFunctionContext) => any, options?: any): any;
    export function defineCron(definition: CronJobDefinition): CronJobDefinition;

    interface BucketOptions {
        /** @gone nothing ever applied it: give the source a bucket of its own (\`S3_BUCKET__<KEY>\`), or put the folder in the property's \`storagePath\` */
        prefix?: any;
        [option: string]: any;
    }
    export function bucket(options?: BucketOptions): any;
    export function bucket(key?: string, options?: BucketOptions): any;

    /** @options connectionString schema poolConfig env */
    export function createPostgresDatabaseConnection(...args: any[]): any;
    /** @options connectionString schema poolConfig */
    export function createDirectDatabaseConnection(...args: any[]): any;
    /** @options connectionString schema poolConfig */
    export function createReadReplicaConnection(...args: any[]): any;
    /** @options server realtimeService driver auth authAdapter ... */
    export function createPostgresWebSocket(...args: any[]): any;
    /** @options - env sourceKey */
    export function postgresDriverConfigFromEnv(...args: any[]): any;

    interface CorabaseSocket {
        /** @gone call it on the client itself, \`client.setAuthTokenGetter()\`: it covers HTTP and the socket */
        setAuthTokenGetter(getter: any): void;
        [member: string]: any;
    }
    export interface CorabaseClient { ws: CorabaseSocket; [member: string]: any }
    export function createCorabaseClient(options: any): CorabaseClient;

    interface OpensRow {
        /** @now id */
        entityId?: any;
        id?: any;
        /** @gone it is \`onSaved\`, which is handed \`{ row, id }\` in place of \`{ entity }\` */
        onUpdate?: any;
        [option: string]: any;
    }
    export type SidePanelBindingProps = OpensRow;
    export interface SidePanelController { close(): void; open(props: OpensRow): void; replace(props: OpensRow): void }
    export function useSidePanel(): SidePanelController;
    export function useStudioSidePanelController(): SidePanelController;
    export interface HasSidePanel { sidePanelController: SidePanelController; [member: string]: any }
    export function useAdminContext(): HasSidePanel;
    export type CorabaseContext = HasSidePanel;
    export interface RowActionClickProps extends HasSidePanel { context: HasSidePanel }
    export interface TableRowActionProps extends HasSidePanel { context: HasSidePanel }

    interface HasRowId {
        /** @now id */
        entityId?: any;
        id?: any;
        [member: string]: any;
    }
    export type PropertyBuilderProps = HasRowId;
    export type FieldBuilderProps = HasRowId;
    export type UploadedFileContext = HasRowId;

    export interface OnSavedParams {
        /** @gone read \`row\` (its values) and \`id\` */
        entity: any;
        row: any;
        id: any;
        [member: string]: any;
    }
    export interface RowFormProps {
        /** @now id */
        entityId?: any;
        id?: any;
        onSaved?: (params: OnSavedParams) => void;
        [prop: string]: any;
    }
    export function RowForm(props: RowFormProps): JSX.Element;
    interface PanelOptions {
        /** @now orderBy */
        sort?: any;
        orderBy?: any;
        [prop: string]: any;
    }
    export type CollectionPanelProps = PanelOptions;
    export type CollectionPanelOptions = PanelOptions;
    export function CollectionPanel(props: PanelOptions): JSX.Element;

    interface HasParents {
        /** @now parentRowIds
         * @since 0.44.0 */
        parentEntityIds?: any;
        parentRowIds?: any;
        [member: string]: any;
    }
    interface HasAdminRow {
        /** @now adminRow
         * @since 0.44.0 */
        entity?: any;
        adminRow?: any;
        [member: string]: any;
    }
    interface HasRowsId {
        /** @now rowId
         * @since 0.44.0 */
        entityId?: any;
        rowId?: any;
        [member: string]: any;
    }
    interface HasRowClick {
        /** @yours \`onEntityClick\` is deprecated: write \`onRowClick\`, which is handed \`(row, id)\`, the row as the server sends it, where this was handed the panel's \`{ id, path, values }\`
         * @since 0.44.0 */
        onEntityClick?: any;
        onRowClick?: any;
        [member: string]: any;
    }
    interface HasHighlights {
        /** @now highlightedRows
         * @since 0.44.0 */
        highlightedEntities?: any;
        highlightedRows?: any;
        [member: string]: any;
    }
    export interface CollectionActionsProps extends HasParents {
        /** @now rowCount
         * @since 0.44.0 */
        collectionEntitiesCount?: any;
        rowCount?: any;
    }
    export type CollectionToolbarProps = HasParents;
    export type CollectionCustomViewParams = HasParents;
    export type RowCustomViewParams = HasParents;
    export type CollectionEmptyStateProps = HasParents;
    export type CollectionHeaderActionProps = HasParents;
    export type CollectionAddColumnProps = HasParents;
    export type CollectionErrorProps = HasParents;
    export type CollectionWidgetsSlotProps = HasParents;
    export type KanbanSetupProps = HasParents;
    export type KanbanAddColumnProps = HasParents;
    export type PluginFormActionProps = HasParents;
    export type RowFormActionsProps = HasAdminRow;
    export type RowPreviewSlots = HasRowsId;
    export type GetPropertyForProps = HasAdminRow;
    export type UniqueFieldValidator = (params: HasRowsId) => any;
    export type CustomFieldValidator = (params: HasRowsId) => any;
    export type NavigationViewRowInternal = HasRowsId;
    export type NavigationViewRowCustomInternal = HasRowsId;
    export interface ResolvedNavigationRow extends HasAdminRow, HasRowsId {}

    interface ViewsOfRow {
        /** @now selectedRowId
         * @since 0.44.0 */
        selectedEntityId?: any;
        selectedRowId?: any;
        [member: string]: any;
    }
    export interface CollectionViewBindingProps extends HasParents, ViewsOfRow {}
    export function CollectionViewBinding(props: CollectionViewBindingProps): JSX.Element;
    export type ListViewProps = ViewsOfRow;
    export function ListView(props: ListViewProps): JSX.Element;

    export interface RecordViewProps extends HasParents, HasRowsId {
        onTabChange?: (params: HasRowsId) => any;
        barActions?: (params: HasRowsId) => any;
    }
    export type DetailViewBindingProps = RecordViewProps;
    export type EditViewBindingProps = RecordViewProps;
    export function DetailViewBinding(props: RecordViewProps): JSX.Element;
    export function EditViewBinding(props: RecordViewProps): JSX.Element;

    interface RowFormOfTheAdmin extends HasParents {
        /** @now RowFormActionsComponent
         * @since 0.44.0 */
        EntityFormActionsComponent?: (props: RowFormActionsProps) => any;
        RowFormActionsComponent?: (props: RowFormActionsProps) => any;
        uniqueFieldValidator?: (params: HasRowsId) => any;
    }
    export type AdminRowFormProps = RowFormOfTheAdmin;
    export type RowFormBindingProps = RowFormOfTheAdmin;
    export function AdminRowForm(props: RowFormOfTheAdmin): JSX.Element;
    export function RowFormBinding(props: RowFormOfTheAdmin): JSX.Element;

    export type RowViewBindingProps = HasAdminRow;
    export type RowCardBindingProps = HasAdminRow;
    export type RowPreviewBindingProps = HasAdminRow;
    export type PropertyTableCellProps = HasAdminRow;
    export type UseRowDisplayParams = HasAdminRow;
    export function RowViewBinding(props: HasAdminRow): JSX.Element;
    export function RowCardBinding(props: HasAdminRow): JSX.Element;
    export function RowPreviewBinding(props: HasAdminRow): JSX.Element;
    export function PropertyTableCell(props: HasAdminRow): JSX.Element;
    export function CollectionRowActions(props: HasAdminRow): JSX.Element;
    export function useRowTitle(params: HasAdminRow): any;
    export function useRowSlots(...args: any[]): HasRowsId;
    export function useHistory(params: HasRowsId): any;

    export interface SelectableTableProps extends HasRowClick {
        [member: string]: any;
        tableRowActionsBuilder?: (params: HasAdminRow) => any;
    }
    export interface CollectionTableBindingProps extends SelectableTableProps, HasHighlights {
        getPropertyFor?: (params: HasAdminRow) => any;
        uniqueFieldValidator?: (params: HasRowsId) => any;
    }
    export interface CollectionCardViewBindingProps extends HasHighlights, HasRowClick {}
    export function SelectableTable(props: SelectableTableProps): JSX.Element;
    export function CollectionTableBinding(props: CollectionTableBindingProps): JSX.Element;
    export function CollectionCardViewBinding(props: CollectionCardViewBindingProps): JSX.Element;
    export interface ExportCollectionActionProps extends CollectionActionsProps {
        exportAllowed?: (params: CollectionActionsProps) => any;
    }
    export function ExportCollectionAction(props: ExportCollectionActionProps): JSX.Element;
    interface TableControllerOptions {
        /** @now rowsDisplayedFirst
         * @since 0.44.0 */
        entitiesDisplayedFirst?: any;
        rowsDisplayedFirst?: any;
        [option: string]: any;
    }
    export type DataTableControllerProps = TableControllerOptions;
    export function useDataTableController(options: TableControllerOptions): any;

    interface SlotOfRow extends HasAdminRow { OriginalComponent: (props: HasAdminRow) => any }
    interface SlotOfRowsId extends HasParents, HasRowsId { OriginalComponent: (props: RecordViewProps) => any }
    interface SlotOfTable extends CollectionTableBindingProps { OriginalComponent: (props: CollectionTableBindingProps) => any }
    interface SlotOfForm extends RowFormOfTheAdmin { OriginalComponent: (props: RowFormOfTheAdmin) => any }
    interface SlotOfCollection extends CollectionActionsProps, ViewsOfRow { OriginalComponent: (props: SlotOfCollection) => any }
    type RowSlot = "collection.card" | "form.action-bar" | "row.preview";
    type CollectionSlot = "collection.actions" | "collection.actions.start" | "collection.action-bar" | "collection.header.action" | "collection.add-column"
        | "collection.error" | "collection.toolbar" | "collection.widgets" | "collection.empty-state" | "collection.view" | "kanban.setup" | "kanban.add-column"
        | "form.actions" | "form.actions.top" | "form.before" | "form.after";
    export type SlotComponentProps<K> = K extends RowSlot ? SlotOfRow
        : K extends "row.detail" ? SlotOfRowsId
        : K extends "collection.table" ? SlotOfTable
        : K extends "row.form" ? SlotOfForm
        : K extends CollectionSlot ? SlotOfCollection
        : any;
    interface Contribution<K, P> { slot: K; Component: (props: P) => any; [member: string]: any }
    export type SlotContribution = Contribution<RowSlot, SlotOfRow> | Contribution<"row.detail", SlotOfRowsId> | Contribution<"collection.table", SlotOfTable>
        | Contribution<"row.form", SlotOfForm> | Contribution<CollectionSlot, SlotOfCollection>;
    interface View<P> { Builder?: (props: P) => any; [member: string]: any }
    interface TableOptions {
        Actions?: ((props: CollectionActionsProps) => any)[];
        rowViews?: View<RowCustomViewParams>[];
        formView?: View<RowCustomViewParams>;
        views?: View<CollectionCustomViewParams>[];
        slots?: SlotContribution[];
        [option: string]: any;
    }
    export function customizeTable<T>(slug: string, options: TableOptions): any;

    export interface PluginHooks {
        onColumnsReorder?: (params: HasParents) => any;
        onKanbanColumnsReorder?: (params: HasParents) => any;
        /** @gone nothing called it: use \`modifyCollection\` */
        modifyCollectionAsync?: any;
        [hook: string]: any;
    }
    export interface PluginLifecycle {
        /** @gone nothing called it: subscribe from \`lifecycle.onMount\` */
        onCollectionChange?: any;
        [hook: string]: any;
    }
    export interface CorabasePlugin { slots?: SlotContribution[]; hooks?: PluginHooks; lifecycle?: PluginLifecycle; [member: string]: any }
    interface MountsRoutes {
        /** @gone nothing called it: export a route factory for the app to mount */
        mountRoutes?: any;
        [member: string]: any;
    }
    export type BackendBootstrapper = MountsRoutes;
    export type DatabaseAdapter = MountsRoutes;
}
${["server", "server/functions", "types", "client", "server-postgres", "rls-check", "app", "cms", "cms-types", "studio", "ui"]
        .map(entry => `declare module "@corabase/${entry}" { export * from "corabase:members"; }`).join("\n")}
`);

/**
 * `text` with every exported type taking type arguments, or none. A project
 * writes `RowViewBindingProps<Post>`, and a type that takes no argument is an
 * error there: the checker reads it as `any`, and nothing in it is found.
 */
function takingTypeArguments(text: string): string {
    return text.replace(/^( +export (?:type|interface) \w+)(?=[ =])/gm, "$1<_A = any, _B = any, _C = any, _D = any>");
}

/** The options whose function is handed a context with the row's id: written inside `customizeTable` or a column, which nothing here types. */
const HANDED_ROW_ID = new Set(["dynamicProps", "storagePath", "fileName"]);
/** `sidePanel.open({ … })`, `context.sidePanelController.replace({ … })`, on a value of no known type. */
const SIDE_PANEL = /sidePanel(?:Controller)?\??$/i;

const SERVICE_EMAIL = "service@rebase.internal";
const SERVICE_EMAIL_NOW = "service@corabase.internal";

export interface MembersOptions {
    /**
     * The project comes from a release whose factories took positional
     * arguments, so a lone argument of unknown type is one, and not already
     * the options object.
     */
    positional: boolean;
    /** Whether the release the project moves to has what `version` brought. */
    has: (version: string) => boolean;
}

/** Rename the removed members `files` read or pass (path → text), and report the ones with no new name. */
export function rewriteRemovedMembers(files: ReadonlyMap<string, string>, tsm: TsMorph, options: MembersOptions): NamesRewrite {
    const texts = new Map<string, string>();
    const leftovers = new Map<string, NameLeftover[]>();
    // Nothing of Corabase in the project's source: nothing here is handed anything of it.
    if (![...files.values()].some(text => text.includes("@corabase/"))) return { texts, leftovers };
    const program = projectProgram(files, tsm, AMBIENT);
    for (const [name, text] of files) {
        const file = program.file(name);
        if (!file) continue;
        const left: NameLeftover[] = [];
        const next = applyChanges(text, new MembersOfFile(program, file, left, options).changes());
        if (next !== text) texts.set(name, next);
        if (left.length > 0) leftovers.set(name, left);
    }
    return { texts, leftovers };
}

type Verdict = { now: string } | { gone: string; /** The message says it all: the member is still there. */ kept?: true };

class MembersOfFile {
    private readonly out: TextChange[] = [];
    private readonly declared: Map<string, TS.Identifier[]>;
    private readonly ts: typeof TS;
    private readonly checker: TS.TypeChecker;

    constructor(
        private readonly program: ProjectProgram,
        private readonly file: TS.SourceFile,
        private readonly left: NameLeftover[],
        private readonly options: MembersOptions
    ) {
        this.ts = program.ts;
        this.checker = program.checker;
        this.declared = declaredNames(program.ts, file);
    }

    changes(): TextChange[] {
        const { ts, file } = this;
        eachNode(ts, file, node => {
            if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.name)) this.read(node.name, node.expression);
            else if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) this.read(node.argumentExpression, node.expression);
            else if (ts.isIndexedAccessTypeNode(node)) this.indexedType(node);
            else if (ts.isBindingElement(node)) this.unpacked(node);
            else if (ts.isObjectLiteralExpression(node)) this.passed(node);
            else if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) this.element(node);
            else if (ts.isCallExpression(node)) this.call(node);
            else if (ts.isStringLiteralLike(node) && node.text === SERVICE_EMAIL && !file.text.includes(SERVICE_EMAIL_NOW)) {
                this.report(node, `\`${SERVICE_EMAIL}\` is \`${SERVICE_EMAIL_NOW}\` since 0.42, so this never matches. Compare with the new one, or with both while instances of both releases run.`);
            }
        });
        return this.out;
    }

    private replace(node: TS.Node, text: string): void {
        this.out.push({ start: node.getStart(this.file), end: node.getEnd(), text });
    }

    private report(node: TS.Node, message: string): void {
        this.left.push({ line: lineOf(node), message });
    }

    /** What the ambient declaration of a member says about it. */
    private verdict(symbol: TS.Symbol | undefined): Verdict | undefined {
        const { ts, program } = this;
        for (const declaration of symbol?.declarations ?? []) {
            if (!program.isAmbient(declaration)) continue;
            const tags = ts.getJSDocTags(declaration);
            const since = tags.find(tag => tag.tagName.text === "since");
            if (since && !this.options.has(String(since.comment).trim())) continue;
            for (const tag of tags) {
                const text = (typeof tag.comment === "string" ? tag.comment : ts.getTextOfJSDocComment(tag.comment)) ?? "";
                if (tag.tagName.text === "now") return { now: text.trim() };
                if (tag.tagName.text === "gone") return { gone: text.trim() };
                if (tag.tagName.text === "yours") return { gone: `${text.trim()}.`, kept: true };
            }
        }
        return undefined;
    }

    private memberOf(type: TS.Type | undefined, name: string): Verdict | undefined {
        return type && this.verdict(this.checker.getNonNullableType(type).getProperty(name));
    }

    private isAny(node: TS.Node): boolean {
        return (this.checker.getTypeAtLocation(node).flags & this.ts.TypeFlags.Any) !== 0;
    }

    /** Whether nothing says what an unpacked parameter is: the pattern itself reads as a type, of `any`s. */
    private isUntyped(parameter: TS.ParameterDeclaration): boolean {
        const { ts, checker } = this;
        if (parameter.type) return this.isAny(parameter.type);
        const handler = parameter.parent;
        const expected = ts.isArrowFunction(handler) || ts.isFunctionExpression(handler) ? checker.getContextualType(handler) : undefined;
        return !expected || (expected.flags & ts.TypeFlags.Any) !== 0;
    }

    private goneMessage(name: string, { gone, kept }: { gone: string; kept?: true }): string {
        return kept ? gone : `\`${name}\` is gone in 0.43: ${gone}.`;
    }

    // ── Reading a member ────────────────────────────────────────────────

    private read(name: TS.Identifier | TS.StringLiteralLike, from: TS.Expression): void {
        const { ts } = this;
        const verdict = this.memberOf(this.checker.getTypeAtLocation(from), name.text) ?? this.untyped(name.text, from);
        if (!verdict) return;
        if ("now" in verdict) this.replace(name, ts.isIdentifier(name) ? verdict.now : JSON.stringify(verdict.now));
        else this.report(name, verdict.gone);
    }

    private indexedType(node: TS.IndexedAccessTypeNode): void {
        const { ts } = this;
        if (!ts.isLiteralTypeNode(node.indexType) || !ts.isStringLiteral(node.indexType.literal)) return;
        const verdict = this.memberOf(this.checker.getTypeFromTypeNode(node.objectType), node.indexType.literal.text);
        if (verdict && "now" in verdict) this.replace(node.indexType.literal, JSON.stringify(verdict.now));
        else if (verdict) this.report(node, this.goneMessage(node.indexType.literal.text, verdict));
    }

    /** `{ rebase }`, `{ rebase: db }`: the member unpacked into a variable. */
    private unpacked(element: TS.BindingElement): void {
        const { ts, program, file } = this;
        const pattern = element.parent;
        const read = element.propertyName ?? element.name;
        if (element.dotDotDotToken || !ts.isObjectBindingPattern(pattern) || !(ts.isIdentifier(read) || ts.isStringLiteral(read))) return;
        const verdict = this.memberOf(this.checker.getTypeAtLocation(pattern), read.text) ?? this.untyped(read.text, pattern);
        if (!verdict) return;
        if ("gone" in verdict) this.report(read, verdict.gone);
        else if (element.propertyName) this.replace(read, verdict.now);
        else if (ts.isIdentifier(element.name)) this.out.push(...renameBinding(program, file, element, element.name, verdict.now, this.declared));
    }

    /**
     * A member read from a value nothing here types: a function's parameter.
     * The one place its type is not in question is an option that is only
     * ever handed one thing ({@link HANDED_ROW_ID}); a `rebase` read from any
     * other is reported, since the compiler will not.
     */
    private untyped(name: string, from: TS.Expression | TS.ObjectBindingPattern): Verdict | undefined {
        const { ts } = this;
        if (name !== "rebase" && name !== "entityId") return undefined;
        let parameter: TS.Declaration | undefined;
        if (ts.isObjectBindingPattern(from)) parameter = from.parent;
        else if (ts.isIdentifier(from)) parameter = this.checker.getSymbolAtLocation(from)?.valueDeclaration;
        if (!parameter || !ts.isParameter(parameter) || !(ts.isObjectBindingPattern(from) ? this.isUntyped(parameter) : this.isAny(from))) return undefined;
        if (name === "rebase") {
            return { gone: "`rebase` on a backend and on a function's or cron job's context is `corabase` in 0.43. This value has no type to tell by: if it is one of those, write `corabase`." };
        }
        const owner = parameter.parent;
        const holder = ts.isMethodDeclaration(owner) ? owner : owner.parent;
        const option = (ts.isMethodDeclaration(holder) || ts.isPropertyAssignment(holder)) && ts.isIdentifier(holder.name) ? holder.name.text : "";
        return parameter === owner.parameters[0] && HANDED_ROW_ID.has(option) ? { now: "id" } : undefined;
    }

    // ── Passing one ─────────────────────────────────────────────────────

    /** The keys of an object written where a type of Corabase's is expected. */
    private passed(object: TS.ObjectLiteralExpression): void {
        const { ts } = this;
        const expected = this.checker.getContextualType(object) ?? undefined;
        const call = object.parent;
        const opensPanel = ts.isCallExpression(call) && ts.isPropertyAccessExpression(call.expression)
            && /^(?:open|replace)$/.test(call.expression.name.text) && SIDE_PANEL.test(call.expression.expression.getText(this.file));
        for (const property of object.properties) {
            const name = property.name;
            if (!name || !(ts.isIdentifier(name) || ts.isStringLiteral(name))) continue;
            const verdict = this.memberOf(expected, name.text)
                ?? (opensPanel && name.text === "entityId" ? { now: "id" } : undefined);
            if (!verdict) continue;
            if ("gone" in verdict) this.report(name, this.goneMessage(name.text, verdict));
            else if (ts.isShorthandPropertyAssignment(property)) this.replace(name, `${verdict.now}: ${name.text}`);
            else this.replace(name, verdict.now);
        }
    }

    private element(element: TS.JsxOpeningElement | TS.JsxSelfClosingElement): void {
        const { ts } = this;
        const component = this.checker.getTypeAtLocation(element.tagName).getCallSignatures()[0]?.parameters[0];
        const declaration = component?.valueDeclaration;
        if (!component || !declaration || !this.program.isAmbient(declaration)) return;
        const props = this.checker.getTypeOfSymbolAtLocation(component, element);
        const names = new Map<string, TS.JsxAttribute>();
        let spread = false;
        for (const attribute of element.attributes.properties) {
            if (!ts.isJsxAttribute(attribute)) { spread = true; continue; }
            if (!ts.isIdentifier(attribute.name)) continue;
            names.set(attribute.name.text, attribute);
            const verdict = this.memberOf(props, attribute.name.text);
            if (verdict && "now" in verdict) this.replace(attribute.name, verdict.now);
            else if (verdict) this.report(attribute, this.goneMessage(attribute.name.text, verdict));
        }
        // `<CollectionPanel path="orders">`: the path was the collection where that was not given.
        const path = names.get("path");
        const isPanel = declaration.parent && ts.isFunctionDeclaration(declaration.parent) && declaration.parent.name?.text === "CollectionPanel";
        if (isPanel && path && !names.has("collection") && !spread) this.replace(path.name, "collection");
    }

    // ── Calling one ─────────────────────────────────────────────────────

    private call(call: TS.CallExpression): void {
        const { ts, checker, program } = this;
        const callee = ts.isPropertyAccessExpression(call.expression) ? call.expression.name : call.expression;
        let symbol = checker.getSymbolAtLocation(callee);
        if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
        const declaration = symbol?.declarations?.find(candidate => program.isAmbient(candidate));
        const tag = declaration && ts.getJSDocTags(declaration).find(({ tagName }) => tagName.text === "options");
        if (!tag || !symbol) return;
        const keys = String(tag.comment ?? "").trim().split(/\s+/);
        // `-`: the first argument stays where it is, and the object is the second.
        const stays = keys[0] === "-" ? 1 : 0;
        const positional = call.arguments.slice(stays);
        if (positional.length === 0) return;
        if (call.arguments.some(argument => ts.isSpreadElement(argument))) {
            this.report(call, `\`${symbol.name}\` takes one options object in 0.43, with the keys ${keys.slice(stays).filter(key => key !== "...").map(key => `\`${key}\``).join(", ")}.`);
            return;
        }
        if (positional.length === 1 && !this.isPositional(positional[0], keys[stays], keys.slice(stays))) return;
        const last = positional[positional.length - 1];
        this.insert(positional[0].getStart(this.file), "{ ");
        for (const [at, argument] of positional.entries()) {
            const key = keys[at + stays];
            if (key === undefined) return;
            if (key === "...") this.insert(argument.getStart(this.file), "...");
            else if (!(ts.isIdentifier(argument) && argument.text === key)) this.insert(argument.getStart(this.file), `${key}: `);
        }
        this.insert(last.getEnd(), " }");
    }

    private insert(at: number, text: string): void {
        this.out.push({ start: at, end: at, text });
    }

    /** Whether a lone argument is the first of the old list, and not the options object. */
    private isPositional(argument: TS.Expression, first: string, keys: readonly string[]): boolean {
        const { ts, checker } = this;
        if (ts.isObjectLiteralExpression(argument)) {
            // `postgresDriverConfigFromEnv(config, { DATABASE_URL })` hands an environment.
            return first === "env" && !argument.properties.some(property => property.name && ts.isIdentifier(property.name) && keys.includes(property.name.text));
        }
        if (first === "env" && argument.getText(this.file) === "process.env") return true;
        const type = checker.getNonNullableType(checker.getTypeAtLocation(argument));
        if (type.flags & ts.TypeFlags.StringLike) return true;
        if (type.flags & ts.TypeFlags.Any) return this.options.positional;
        return first !== "connectionString" && !keys.some(key => type.getProperty(key)) && this.options.positional;
    }
}
