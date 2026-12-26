export {
    Corabase,
    CorabaseRouter,
    CorabaseRoutes,
    PluginProviderStack
} from "./core";
export {
    apiBaseOf,
    ApiConfigProvider,
    buildCollapsedDefaults,
    CollectionWindow,
    DEFAULT_API_PATH,
    useAdminModeController,
    useAdminUserRequest,
    useAggregate,
    useAnalyticsController,
    useApiBase,
    useApiConfig,
    useAuthController,
    useAuthSubscription,
    useBrowserTitleAndIcon,
    useBuildAdminModeController,
    useBuildLocalConfigurationPersistence,
    useBuildModeController,
    useClipboard,
    useCollapsedGroups,
    useSlotComponent,
    useCorabaseClient,
    useCorabaseContext,
    useCorabaseRegistry,
    useCorabaseRegistryDispatch,
    useCustomizationController,
    useDialogsController,
    useEffectiveRoleController,
    useLargeLayout,
    useModeController,
    useNavigationGroupLabel,
    usePermissions,
    useRow,
    useRowCount,
    useRows,
    useRowWrites,
    useSlot,
    useSnackbarController,
    useStorageSource,
    useTableDescriptors,
    useTranslation,
    useUiPreferences,
    useUserConfigurationPersistence
} from "./hooks";
export type {
    AdminModeController,
    ApiConfig,
    BuildModeControllerOptions,
    CollectionWindowOptions,
    CollectionWindowQuery,
    CollectionWindowState,
    ModeController,
    TableDescriptorsState,
    TableDescriptorsStatus,
    TableDescriptorsUnavailableReason,
    UiPreferencesState,
    UiPreferencesTransport,
    UseAggregateResult,
    UseClipboardProps,
    useClipboardReturnType,
    UseRowCountResult,
    UseRowResult,
    UseRowsOptions,
    UseRowsResult,
    UseRowWritesResult,
    UseTableDescriptorsOptions,
    UseUiPreferencesOptions
} from "./hooks";
export {
    clearAuthConfigCache,
    createAuthConfigCache,
    fetchAuthConfig,
    useCorabaseAuthController
} from "./auth";
export type {
    AuthConfigCache,
    AuthConfigResponse,
    AuthTokens,
    CorabaseAuthController,
    CorabaseAuthControllerProps,
    DeviceSession,
    User
} from "./auth";
export {
    AIIcon,
    ConfirmationDialog,
    ConnectionLostBanner,
    CorabaseAuth,
    CorabaseLogo,
    DEFAULT_PAGE_SIZE,
    ErrorTooltip,
    ErrorView,
    getColumnKeysForProperty,
    getFormFieldKeys,
    getRedundantChildViewColumnIds,
    getRowHeight,
    LanguageToggle,
    LoginView,
    McpConnectButton,
    NotFoundPage,
    readEmailLinkAction,
    RlsSimulationBanner,
    RlsSimulatorBar,
    ROW_ACTIONS_COLUMN,
    SchemaDriftBanner,
    useCanConnectMcp,
    useCanSimulateAccess,
    useColumnIds,
    useDataTableController,
    UserDisplay,
    UserSelectPopover,
    UserSettingsView,
    useScrollRestoration
} from "./components";
export type {
    AIIconProps,
    CollectionScrollEntry,
    ConnectionLostBannerProps,
    DataCollectionTableController,
    DataTableControllerProps,
    EmailLinkAction,
    ErrorViewProps,
    LoginViewProps,
    McpConnectButtonProps,
    OnCellValueChange,
    OnCellValueChangeParams,
    OnColumnResizeParams,
    PropertyColumnConfig,
    RlsSimulatorBarProps,
    SchemaDriftBannerProps,
    ScrollRestorationController,
    SelectableUser,
    TableSize,
    UniqueFieldValidator,
    UserSelectPopoverProps
} from "./components";
export {
    buildEnumLabel,
    createFormexStub,
    flattenKeys,
    getColorScheme,
    getRowFromCache,
    getRowFromMemoryCache,
    getRowPreviewKeys,
    getRowTitlePropertyKey,
    getIcon,
    getRelationIncludeParams,
    IconForView,
    iconsSearch,
    removeRowFromCache,
    removeRowFromMemoryCache,
    saveRowToCache,
    saveRowToMemoryCache,
    useStorageUploadController
} from "./util";
export type {
    IconViewProps,
    StorageFieldItem,
    StorageFieldSize
} from "./util";
export {
    AdminModeControllerContext,
    AdminModeControllerProvider,
    AnalyticsContext,
    AuthControllerContext,
    CollectionResolverRegistrationContext,
    CollectionScopeProvider,
    CorabaseClientInstanceContext,
    CorabaseDataContext,
    CustomizationControllerContext,
    DataDriverContext,
    DataSourcesContext,
    DialogsProvider,
    EffectiveRoleControllerContext,
    EffectiveRoleControllerProvider,
    ModeControllerContext,
    ModeControllerProvider,
    RlsSimulationContext,
    SnackbarProvider,
    StorageSourceContext,
    StorageSourcesContext,
    useCollectionScope,
    useDataSources,
    UserConfigurationPersistenceContext,
    useRlsSimulation,
    useStorageSources
} from "./contexts";
export type {
    CollectionResolver,
    CollectionResolverRegistration,
    DataPathResolver,
    DataSourcesContextValue,
    RlsSimulationController,
    RlsSimulationLabel,
    StorageSourcesContextValue
} from "./contexts";

// @internal — framework implementation details, exported only because
// @corabase/cms and @corabase/studio consume them. Named explicitly
// (not `export *`) so this file is the single place that grows or shrinks
// the internal surface — see the JSDoc on each symbol for details.
export { CONTAINER_FULL_WIDTH, SIDE_PANEL_DEFAULT_WIDTH } from "./internal/common";
export { useRestoreScroll } from "./internal/useRestoreScroll";
// What a collection view re-reads on where its data source cannot subscribe.
export { useDataChangeVersion } from "./hooks/data/dataChanges";
// The admin's own data, in its `Entity` view model. An app reads and writes
// rows through `useRows`, `useRow`, `useRowWrites` and `context.data`.
export { useData } from "./hooks/data/useData";
export { useFetch, populateFetchCache } from "./hooks/data/useFetch";
export type { FetchResult } from "./hooks/data/useFetch";
export { useBatchedFetch } from "./hooks/data/useBatchedFetch";
export { useRelationSelector } from "./hooks/data/useRelationSelector";
export type { RelationItem } from "./hooks/data/useRelationSelector";
export { saveRowWithCallbacks } from "./hooks/data/save";
export type { SaveRowWithCallbacksProps } from "./hooks/data/save";
export { deleteRowWithCallbacks } from "./hooks/data/delete";
// Between the admin's view model and the rows an app's code is handed.
export { toWireRow, fromWireRow, copyRow } from "./util/wire_row";
export { rowOfAdminRow, adminRowOfRow, idOfRow } from "./util/entity_row";
export { useRowClick } from "./hooks/useRowClick";
// A collection view's table and selection, as an app's code is handed them.
export { tableControllerOf, selectionControllerOf, adminSelectionControllerOf } from "./util/controller_rows";
export { useUnsavedChangesDialog } from "./hooks/useUnsavedChangesDialog";
export { NavigationBlockerProvider, useNavigationBlocker } from "./hooks/useNavigationBlocker";
export type { UnsavedChangesDialogProps } from "./components/UnsavedChangesDialog";
// The element type of the `storageSources` prop on `<Corabase>`. Anyone registering a
// direct-transport backend writes this shape by hand, and the docs have always told
// them to import it from here — it was simply never exported. Type-only, so it adds
// nothing to the bundle.
export type { CorabaseStorageSource } from "./core/CorabaseProps";
export { UnsavedChangesDialog } from "./components/UnsavedChangesDialog";
// The embed host `@corabase/cms`' MCP view sets and `<Corabase>`, `<CorabaseCMS>`,
// `<CorabaseShell>` and `<CorabaseStudio>` read.
export { setCorabaseEmbedHost, useCorabaseEmbedHost } from "./core/embed_host";
export type { CorabaseEmbedHost } from "./core/embed_host";
export {
    CorabaseI18nProvider,
    loadStudioTexts
} from "./i18n/CorabaseI18nProvider";
export type {
    CorabaseI18nProviderProps
} from "./i18n/CorabaseI18nProvider";
// English only: it is the reference for every key. Nothing in the panel reads
// this whole table (`en_start.ts` is what the first load carries). The
// other languages are chunks `CorabaseI18nProvider` fetches on demand; a static
// re-export here would put one back on every login screen.
export {
    en
} from "./locales/en";

// Studio Bridge — shared context for optional admin↔Studio integration
export {
    StudioBridgeContext,
    StudioBridgeProvider,
    StudioBridgeRegistryContext,
    StudioBridgeRegistryProvider,
    toPublicApiUrl,
    useStudioBreadcrumbs,
    useStudioCapabilities,
    useStudioCollectionRegistry,
    useStudioNavigationState,
    useStudioSchemaEditing,
    useStudioSidePanelController,
    useStudioUrlController
} from "./hooks/useStudioBridge";
export type {
    BreadcrumbEntry,
    BreadcrumbsController,
    StudioBridge,
    StudioBridgeRegistry,
    StudioCapabilities,
    StudioSchemaEditing,
    StudioServiceIdentity
} from "./hooks/useStudioBridge";
export type { AppView, HomePageSection, PluginGenericProps, CorabaseStudioConfig, CorabaseTranslations } from "@corabase/cms-types";

// Self-assembling bridge registration hook
export { useBridgeRegistration } from "./hooks/useBridgeRegistration";
export {
    addInitialSlash,
    applyPropertyConditions,
    RowDisplayCache,
    rowDisplayKey,
    getAdminRowChildViews,
    getCollectionBySlugWithin,
    getCollectionPathsCombinations,
    getDisplayPropertyKey,
    getDisplayResolver,
    getRowImagePreviewPropertyKey,
    getLastSegment,
    getLocalChangesBackup,
    getNavigationEntriesFromPath,
    getParentReferencesFromPath,
    getPropertyInPath,
    getSharedRowDisplayCache,
    getTitlePropertyCandidates,
    getTitlePropertyKey,
    getTitlePropertyKeyForValues,
    hasDeclaredDisplay,
    isDisabled,
    isHidden,
    isPropertyFilterable,
    isReadOnly,
    looksLikeIdentifierValue,
    removeInitialAndTrailingSlashes,
    removeInitialSlash,
    removeTrailingSlash,
    resolveCollectionPathIds,
    resolveDefaultSelectedView,
    resolveFilterOperators,
    resolveFormLayout
} from "./collections";
export type {
    RowDisplayKey,
    NavigationViewCollectionInternal,
    NavigationViewRowCustomInternal,
    NavigationViewRowInternal,
    NavigationViewInternal,
    ResolvedFormField,
    ResolvedFormLayout,
    ResolvedFormSection,
    ResolveFilterOperatorsParams,
    ResolveFormLayoutParams
} from "./collections";

// What a copied built-in part imports. `auth.login` is copyable with
// package imports only (cms test/recipes/override_parts_are_copyable.test.ts),
// so every helper its file imports is public.
export {
    appAddressOfEmailLink,
    authErrorMessage,
    canAnswerMfa,
    classifyMfaRefusal,
    consumeOAuthCallback,
    emailChangeErrorMessage,
    readMfaRequired,
    startOAuthRedirect
} from "./components";
export type { PendingMfaSignIn } from "./components";
export { isAppleCancellation, loadGoogleIdentityServices, preloadAppleSdk } from "./auth";
