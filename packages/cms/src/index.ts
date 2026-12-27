// admin-specific types take priority over base types when names conflict
export type {
    RowFormActionsProps,
    AdminRowFormProps,
    FieldProps,
    FormContext,
    OnSavedParams,
    PreviewSize,
    PropertyPreviewProps
} from "./types";
// The part slots this package declares the props of (`shell.app-bar`,
// `row.form`, …), added to `SlotRegistry`, and the props types they name.
export type { DrawerProps, MissingReferenceProps, NavigationCardBindingProps } from "./types/slots";
// Editor types only — the full ProseMirror editor (RichTextEditor) is a heavy import (~300 KB)
// and is available as a separate entry point: @corabase/cms/editor
export type { RichTextEditorProps, RichTextEditorTextSize, JSONContent, EditorAIController } from "./editor";
// The markdown field's AI controller, as a plugin gives it to a form (light: no editor import).
export { EditorAIControllerProvider } from "./contexts/EditorAIControllerContext";
export {
    AdminRowForm,
    RowFormBinding,
    FormField,
    getInitialRowValues,
    getParentLinkValues,
    getTouchedPropertyValues,
    getUnappliedLocalChanges,
    overlayEdit
} from "./form";
export type {
    RowFormBindingProps,
    FormFieldProps
} from "./form";
export {
    PropertyPreview,
    renderSkeletonText,
    SkeletonPropertyComponent,
    useDateFnsLocale
} from "./preview";
export type {
    DatePreviewFormatOptions,
    DatePreviewMode,
    SkeletonPropertyComponentProps
} from "./preview";
export {
    CorabaseRoute
} from "./routes";
// `customizeTable`: a frontend file's deltas over a Postgres table's default
// collection, folded in by `applyTableCustomization`; `updateRow` is the
// write an entity action most often makes.
export { customizeTable } from "./tables/customize_table";
// (nothing public left from "./tables/apply_customization")
// (nothing public left from "./tables/apply_customization")
export { updateRow } from "./tables/update_record";
// (nothing public left from "./tables/project_table")
// (nothing public left from "./tables/project_table")
// (nothing public left from "./hooks/navigation/compose_collections")
// (nothing public left from "./hooks/navigation/compose_collections")
export type {
    AnyFieldCustomization,
    CustomizableTable,
    FieldCustomization,
    TableCustomization,
    TableCustomizationOptions
} from "@corabase/cms-types";
// The types a page, an action or a view written in a project's `frontend/`
// names. A scaffolded project installs `@corabase/cms`, not
// `@corabase/cms-types`, so what it writes against is reachable from here.
export type {
    AdditionalFieldKey,
    AdminCollection,
    AnalyticsEvent,
    AnySlotContribution,
    AnyCollectionSlotContribution,
    CollectionEmptyStateProps,
    FilterFieldBindingProps,
    SlotComponentProps,
    SlotName,
    SlotRegistry,
    AppView,
    ArrayProperty,
    AuthControllerExtended,
    CollectionActionsProps,
    CollectionCustomView,
    CollectionCustomViewParams,
    CollectionWidgetsSlotProps,
    CorabaseContext,
    CorabasePlugin,
    RowAction,
    RowCustomViewParams,
    RowFieldSlotProps,
    EnumValueConfig,
    FieldPreviewProps,
    HomeCardWidgetSlotProps,
    NavigationSlotProps,
    NumberProperty,
    PartSlotName,
    Property,
    StringProperty,
    TableRowAction
} from "@corabase/cms-types";
// What a custom field or preview reads an enum column's values through.
export { resolveEnumValues } from "@corabase/cms-types";

// Components — explicitly listed to avoid conflicts with ./types re-exports
export { RowViewBinding, SelectionTableBinding, SelectableTable, CollectionViewBinding, CollectionViewActions, CollectionCardViewBinding, RowCardBinding, useSelectionController, CollectionTableBinding, CollectionRowActions, VirtualTableInput, ArrayContainer, type ArrayEntryParams, ReferenceWidget, RowPreviewBinding, getFieldConfig, getFieldId, getDefaultFieldConfig, editRowAction, copyRowAction, deleteRowAction, resetPasswordAction, SidePanelProvider, Scaffold, AppBar, Drawer, DefaultDrawer, DrawerFooterActions, DrawerNavigationItem, DrawerNavigationGroup, AdminModeSyncer, CorabaseCMS, CorabaseShell, CorabaseAuthGate, CorabaseNavigation, CorabaseLayout, CorabaseRouteDefs, SideDialogs, useApp, CollectionPanel, CollectionsProvider, RowForm, RowDetail, FieldValue } from "./components";
export type {
    RowViewBindingProps,
    CollectionViewBindingProps,
    SelectionProps,
    SelectableTableProps,
    CollectionPanelProps,
    CollectionPanelOptions,
    CollectionsProviderProps,
    RowFormProps,
    RowFormOptions,
    RowDetailProps,
    RowDetailOptions,
    RowPanelCollection,
    FieldValueProps,
    DrawerNavigationGroupProps,
    DrawerNavigationItemProps
} from "./components";

export {
    CollectionRegistryContext,
    NavigationStateContext,
    UrlContext,
    useAdminContext,
    useBreadcrumbsController,
    useBuildCollectionRegistryController,
    useBuildNavigationStateController,
    useBuildUrlController,
    useCollectionRegistryController,
    useHistory,
    useNavigationStateController,
    useResolvedNavigationFrom,
    useSelectionDialog,
    useSideDialogsController,
    useSidePanel,
    useUrlController
} from "./hooks";
export type {
    AdminContext,
    BreadcrumbEntry,
    BreadcrumbsController,
    BuildNavigationStateProps,
    HistoryEntryData,
    NavigationFrom,
    NavigationFromProps,
    ResolvedNavigationCollection,
    ResolvedNavigationRow,
    ResolvedNavigationEntry,
    SideDialogPanelProps,
    SideDialogsController,
    UseRowHistoryResult
} from "./hooks";
// Util
export { addInitialSlash, removeInitialSlash, removeTrailingSlash, removeInitialAndTrailingSlashes, getLastSegment, getCollectionBySlugWithin, mergeRowActions, resolveRowAction, resolveRowView, isReferenceProperty, isRelationProperty, getIconForWidget, getIconForProperty, getPropertyInPath, getResolvedPropertyInPath, getPropertiesWithPropertiesOrder, getRowPreviewKeys, getRowTitlePropertyKey } from "./util";

// Moved from @corabase/common: only the panel asks these.
export { hasRowId } from "./util/identity";
export { refusalReason } from "./util/error_reason";
export { getRelationTargetPath } from "./util/relations";

// Selecting rows across a paginated view: the banner and the select-all
// control, and `resolveSelection` — the only way to turn a query selection into
// the rows it stands for, which a custom collection action has to call.
export {
    resolveSelection
} from "./selection";
export type {
    ResolvedSelection,
    ResolveSelectionParams
} from "./selection";

// Data import/export — merged from former standalone packages
export {
    ImportCollectionAction
} from "./data_import";
export {
    ExportCollectionAction
} from "./data_export";

// Schema editing: the collections config controller, the live schema client
// and the plan/apply flow the Studio's RLS editor saves through. The visual
// collection editor is gone. `SchemaChangeDialog` stays out of this barrel (it
// would join the eager bundle and undo the `lazyChunk` in
// `useLiveSchemaEditing`); it is `@corabase/cms/collection_editor_ui`.
// (nothing public left from "./collection_editor")
// (nothing public left from "./collection_editor/liveSchemaClient")
// (nothing public left from "./collection_editor/useLiveSchemaEditing")

// (nothing public left from "./components/admin/CreationResultDialog")

// Leaf parts of overridable components, public so a copy of the component
// compiles in a user's project with package imports only (see
// tooling/scripts/report-override-copyability.mjs). `home.collection-card`
// is drawn with the two cards; `collection.filter-field` falls back to the
// per-type fields, which a custom filter can reuse for the types it leaves alone.
export { NavigationCard } from "./components/HomePage/NavigationCard";
export type { NavigationCardProps } from "./components/HomePage/NavigationCard";
export { SmallNavigationCard } from "./components/HomePage/SmallNavigationCard";
export type { SmallNavigationCardProps } from "./components/HomePage/SmallNavigationCard";
export { StringNumberFilterField } from "./components/SelectableTable/filters/StringNumberFilterField";
export { BooleanFilterField } from "./components/SelectableTable/filters/BooleanFilterField";
export { DateTimeFilterField } from "./components/SelectableTable/filters/DateTimeFilterField";
export { ReferenceFilterField } from "./components/SelectableTable/filters/ReferenceFilterField";
export { RelationFilterField } from "./components/SelectableTable/filters/RelationFilterField";
export { getDatePropertyMode, getDatePropertyTimezone } from "./preview/util";

// The drawer's open state as a subscription: a drawer provides it, and a nav
// row reads it to mask its tooltip once the label shows, without re-rendering
// on every hover of the rail.
export { DrawerExpansionContext, useDrawerExpandedWhile } from "./components/drawer_expansion";
export type { DrawerExpansion } from "./components/drawer_expansion";
// The group an entry with no `group` falls under; a group header labels it.
export { NAVIGATION_DEFAULT_GROUP_NAME } from "./hooks/navigation/utils";

// The collection toolbar: whether it has room for labels, and the collection
// editor's gear, which a copy of `collection.action-bar` keeps beside its own.
export { CollectionTableToolbar, useToolbarLabels } from "./components/CollectionTableBinding/internal/CollectionTableToolbar";
export type { CollectionTableToolbarProps } from "./components/CollectionTableBinding/internal/CollectionTableToolbar";
// A collection view's toolbar and its pieces, for a `CollectionPanel`'s
// `toolbar`: each reads the view it is drawn in.
export {
    CollectionToolbar,
    CollectionSearchBar,
    CollectionFiltersButton,
    CollectionViewModeToggle
} from "./components/CollectionViewBinding/CollectionToolbar";
export type { CollectionToolbarProps } from "./components/CollectionViewBinding/CollectionToolbar";
export { CollectionAddButton } from "./components/CollectionViewBinding/CollectionAddButton";
export type { CollectionAddButtonProps } from "./components/CollectionViewBinding/CollectionAddButton";
// Whether the collection view a part is drawn in is wide enough for its large
// layout — its own width, not the window's. A copy of `collection.table`
// freezes its id column by it.
export { useCollectionLargeLayout } from "./components/CollectionViewBinding/useCollectionLargeLayout";

// The table's cells and columns, for a copy of `collection.table`: the frame
// every cell sits in, a property's cell, an `additionalFields` value, and the
// columns a collection's properties make.
export type { CollectionTableBindingProps } from "./components/CollectionTableBinding/CollectionTableBindingProps";
export { RowTableCell } from "./components/CollectionTableBinding/internal/EntityTableCell";
export type { RowTableCellProps, RowTableCellOpener } from "./components/CollectionTableBinding/internal/EntityTableCell";
export { PropertyTableCell } from "./components/CollectionTableBinding/PropertyTableCell";
export type { PropertyTableCellProps } from "./components/CollectionTableBinding/PropertyTableCell";
export { AdditionalFieldValue } from "./components/AdditionalFieldValue";
export type { AdditionalFieldValueProps } from "./components/AdditionalFieldValue";
export { propertiesToColumns } from "./components/CollectionTableBinding/column_utils";
export type { PropertiesToColumnsParams } from "./components/CollectionTableBinding/column_utils";
export type { CustomFieldValidator } from "./form/validation";

// What fills a record's title, image, status and date slots, and how a slot is
// drawn — the same answer on every card, row and preview of a collection.
export { resolveCollectionSlotKeys, useCollectionSlotKeys, useRowSlots, useImagePlace } from "./components/CollectionViewBinding/usePreviewSlots";
export type {
    CollectionSlotKeys,
    RowPreviewSlots,
    PreviewSlot,
    DatePreviewSlot,
    RelationChipSlot,
    RelationChipItem
} from "./components/CollectionViewBinding/usePreviewSlots";
export { SlotValue, TagChips } from "./components/CollectionViewBinding/SlotValue";
export type { SlotValueProps } from "./components/CollectionViewBinding/SlotValue";
export { useRowTitle } from "./hooks/useEntityDisplay";
export type { UseRowDisplayParams, ResolvedDisplayValue } from "./hooks/useEntityDisplay";
// Why a row is in a search's results: the terms marked in what it shows, and
// the match in a field it does not.
export { useSearchExplanation, MatchExplanation, fieldLabel } from "./components/CollectionViewBinding/SearchExplanation";
export { Highlighted } from "./components/CollectionViewBinding/SearchHighlight";

// A preview inside another collapses to a chip; a copy of `row.preview`
// marks its children so references below it do too.
export { NestedRowPreviewBoundary } from "./components/EntityPreviewNesting";
export type { RowPreviewLayout } from "./components/EntityPreviewNesting";
export { isEmptyPreviewValue } from "./preview/util";

// A record's actions, drawn the way the record's bar and the rows draw them,
// and what a form needs from the side dialog it sits in and the list it is in.
export { unlinkRowAction } from "./components/common/default_entity_actions";
export { rowActionName, resolveRowActionState } from "./util/entity_actions";
export type { RowActionState } from "./util/entity_actions";
export { useSideDialogContext } from "./components/SideDialogs";
export type { SideDialogController } from "./components/SideDialogs";
export { useChildViewSource } from "./hooks/useChildViewSource";

// The record views `row.side-panel` switches between: the edit view, and
// the `row.detail` slot's built-in part.
export { EditViewBinding } from "./components/EditViewBinding";
export type { EditViewBindingProps } from "./components/EditViewBinding";
export { DetailViewBinding } from "./components/DetailViewBinding";
export type { DetailViewBindingProps } from "./components/DetailViewBinding";

// The home page's sections, for a home page of your own: the
// `home.collection-card` default, a group of cards, the favourites row.
export { NavigationCardBinding } from "./components/HomePage/NavigationCardBinding";
export { NavigationGroup } from "./components/HomePage/NavigationGroup";
export { FavouritesView } from "./components/HomePage/FavouritesView";


// EXPERIMENTAL: apps saved to the project with save_app, opened sandboxed.
export { savedAppsView } from "./saved_apps/SavedAppsView";
// (nothing public left from "./saved_apps/saved_app_frame")
