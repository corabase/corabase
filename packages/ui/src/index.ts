"use client";
// The whole kit is one client boundary for React Server Components, as it was
// when `dist` was a single file that inherited the directive from any module
// carrying it. `dist` is one file per module now, and only 44 of them say
// "use client" themselves; on the entry it keeps every export a client
// reference, exactly as before.

// =============================================================================
// Components
// =============================================================================
export {
    Alert,
    Autocomplete,
    AutocompleteItem,
    Avatar,
    Badge,
    BarChart,
    BooleanSwitch,
    BooleanSwitchWithLabel,
    Button,
    Card,
    CenteredView,
    ChartCard,
    ChartStatus,
    Checkbox,
    Chip,
    CircularProgress,
    CircularProgressCenter,
    Collapse,
    ColorPicker,
    Container,
    createVirtualTableSelectionStore,
    DateTimeField,
    DebouncedTextField,
    Dialog,
    DialogActions,
    DialogContent,
    DialogTitle,
    ErrorBoundary,
    ExpandablePanel,
    FileUpload,
    FilterChip,
    GRID_CLASSES,
    IconButton,
    InfoLabel,
    InputLabel,
    InspectorRow,
    KpiChange,
    KpiGrid,
    KpiReadout,
    KpiTile,
    Label,
    LoadingButton,
    Markdown,
    Menu,
    Menubar,
    MenubarCheckboxItem,
    MenubarContent,
    MenubarItem,
    MenubarItemIndicator,
    MenubarMenu,
    MenubarPortal,
    MenubarRadioGroup,
    MenubarRadioItem,
    MenubarSeparator,
    MenubarShortcut,
    MenubarSub,
    MenubarSubContent,
    MenubarSubTrigger,
    MenubarSubTriggerIndicator,
    MenubarTrigger,
    MenuItem,
    MenuSub,
    MenuSubContent,
    MenuSubTrigger,
    MultiSelect,
    MultiSelectItem,
    Paper,
    Placeholder,
    Popover,
    PopoverPrimitive,
    Portal,
    RadioGroup,
    RadioGroupItem,
    ResizablePanels,
    SearchBar,
    Select,
    SelectGroup,
    SelectItem,
    Separator,
    Sheet,
    Skeleton,
    Slider,
    Slot,
    SPLIT_VIEW_MIN_WIDTH,
    SplitView,
    StatTile,
    StatusDot,
    Tab,
    Table,
    TableBody,
    TableCell,
    TableHeader,
    TableRow,
    Tabs,
    TextareaAutosize,
    TextField,
    TimeBars,
    TimeSeriesChart,
    ToggleButtonGroup,
    Tooltip,
    TooltipProvider,
    Typography,
    useVirtualTableCellSelected,
    useVirtualTableSelection,
    VirtualTable,
    VirtualTableDateField,
    VirtualTableInput,
    VirtualTableNumberInput,
    VirtualTableSelect,
    VirtualTableSelectionProvider,
    VirtualTableSwitch
} from "./components";
export type {
    AlertProps,
    AutocompleteItemProps,
    AutocompleteProps,
    AvatarProps,
    BadgeColor,
    BadgeProps,
    Bar,
    BooleanSwitchProps,
    BooleanSwitchWithLabelProps,
    ButtonProps,
    CellRendererParams,
    CenteredViewProps,
    CheckboxProps,
    ChipColorKey,
    ChipColorScheme,
    ChipProps,
    CircularProgressProps,
    ColorPickerProps,
    ContainerProps,
    DateTimeFieldMode,
    DateTimeFieldProps,
    DialogContentProps,
    DialogProps,
    ErrorBoundaryProps,
    FileUploadError,
    FileUploadProps,
    FilterChipProps,
    FilterFormFieldProps,
    FilterValues,
    IconButtonProps,
    InputLabelProps,
    InputType,
    InspectorRowProps,
    KpiProps,
    LoadingButtonProps,
    MarkdownProps,
    MenuItemProps,
    MenuProps,
    MenuSubContentProps,
    MenuSubProps,
    MenuSubTriggerProps,
    MultiSelectItemProps,
    MultiSelectValue,
    OnFilesUploadAdded,
    OnFileUploadRejected,
    OnRowClickParams,
    OnVirtualTableColumnResizeParams,
    PopoverAlign,
    PopoverProps,
    PopoverSide,
    RadioGroupItemProps,
    RadioGroupProps,
    ResizablePanelsProps,
    SelectedCell,
    SelectGroupProps,
    SelectItemProps,
    SelectProps,
    SelectValue,
    SkeletonProps,
    SliderProps,
    SplitViewProps,
    StatTileProps,
    StatusDotProps,
    StatusTone,
    TableBodyProps,
    TableCellProps,
    TableHeaderProps,
    TableProps,
    TableRowProps,
    TableVariant,
    TabProps,
    TabsProps,
    TabVariant,
    TextareaAutosizeProps,
    TextFieldProps,
    TimeBarsMarker,
    TimeBucket,
    TimeSeries,
    TimeSeriesPoint,
    ToggleButtonGroupProps,
    ToggleButtonOption,
    TooltipFamiliarity,
    TooltipProps,
    TooltipProviderProps,
    TypographyProps,
    TypographyVariant,
    VirtualTableColumn,
    VirtualTableFilterValues,
    VirtualTableProps,
    VirtualTableSelectionContextProps,
    VirtualTableSelectionStore,
    VirtualTableSelectOption,
    VirtualTableSortKey,
    VirtualTableWhereFilterOp,
    WhereFilterOp
} from "./components";

// =============================================================================
// Views
// =============================================================================
export {
    CardView,
    KanbanView,
    ListView
} from "./views";
export type {
    BoardItem,
    BoardItemViewProps,
    CardViewProps,
    CollectionSize,
    ColumnLoadingState,
    KanbanViewProps,
    ListViewProps
} from "./views";

// =============================================================================
// Icons
// =============================================================================
export {
    ActivityIcon,
    AlertCircleIcon,
    AlertTriangleIcon,
    AlignLeftIcon,
    AppWindow,
    ArrowDownIcon,
    ArrowDownToLineIcon,
    ArrowLeftIcon,
    ArrowRightFromLineIcon,
    ArrowRightIcon,
    ArrowRightLeftIcon,
    ArrowRightToLineIcon,
    ArrowUpDownIcon,
    ArrowUpIcon,
    BoldIcon,
    BookOpenIcon,
    CalendarIcon,
    CheckCircle2Icon,
    CheckCircleIcon,
    CheckIcon,
    CheckSquareIcon,
    ChevronDownIcon,
    ChevronLeftIcon,
    ChevronRightIcon,
    ChevronsLeftIcon,
    ChevronsRightIcon,
    ChevronsUpDownIcon,
    ChevronUpIcon,
    CircleDotIcon,
    CircleIcon,
    CircleUserIcon,
    ClockIcon,
    CodeIcon,
    colorClassesMapping,
    ColumnsIcon,
    coolIconKeys,
    CopyIcon,
    DatabaseIcon,
    DollarSignIcon,
    DownloadIcon,
    ExternalLinkIcon,
    EyeIcon,
    EyeOffIcon,
    FileIcon,
    FileTextIcon,
    FilterIcon,
    FilterXIcon,
    FlagIcon,
    FolderIcon,
    FolderKanbanIcon,
    FolderPlusIcon,
    FolderUpIcon,
    FunctionSquareIcon,
    GaugeIcon,
    getLoadedLucideIcons,
    GitBranchIcon,
    GitHubIcon,
    GitMergeIcon,
    GlobeIcon,
    HandleIcon,
    HashIcon,
    Heading1Icon,
    Heading2Icon,
    Heading3Icon,
    HeartIcon,
    HelpCircleIcon,
    HistoryIcon,
    HomeIcon,
    iconKeys,
    iconSize,
    ImageIcon,
    ImageOffIcon,
    InfoIcon,
    ItalicIcon,
    KanbanIcon,
    KeyIcon,
    KeyRoundIcon,
    LanguagesIcon,
    LayoutGridIcon,
    Link2Icon,
    LinkIcon,
    ListIcon,
    ListOrderedIcon,
    ListPlusIcon,
    ListTodoIcon,
    LoaderIcon,
    loadLucideIcons,
    LockIcon,
    LogOutIcon,
    LucideIconByName,
    lucideIcons,
    MailIcon,
    Maximize2Icon,
    MenuIcon,
    MessageCircleIcon,
    MinusCircleIcon,
    MinusIcon,
    MoonIcon,
    MoreVerticalIcon,
    Music2Icon,
    PanelLeftCloseIcon,
    PanelLeftIcon,
    PanelLeftOpenIcon,
    PauseIcon,
    PencilIcon,
    PenLineIcon,
    PhoneIcon,
    PinIcon,
    PlayIcon,
    PlugIcon,
    PlusIcon,
    PowerIcon,
    PuzzleIcon,
    QuoteIcon,
    RefreshCwIcon,
    RepeatIcon,
    Rows3Icon,
    SaveIcon,
    SearchIcon,
    SendIcon,
    ServerCogIcon,
    SettingsIcon,
    ShapesIcon,
    ShieldAlertIcon,
    ShieldIcon,
    ShoppingCartIcon,
    SlidersHorizontalIcon,
    SquareIcon,
    StarIcon,
    StickyNoteIcon,
    StrikethroughIcon,
    SunIcon,
    SunMoonIcon,
    TableIcon,
    TagIcon,
    TerminalIcon,
    TextIcon,
    Trash2Icon,
    TrendingUpIcon,
    TypeIcon,
    UnderlineIcon,
    Unlink2Icon,
    UploadCloudIcon,
    UploadIcon,
    useLucideIcons,
    UserCheckIcon,
    UserIcon,
    UserPlus,
    UsersIcon,
    VideoIcon,
    VoteIcon,
    Wand2Icon,
    WebhookIcon,
    WrenchIcon,
    XCircleIcon,
    XIcon,
    ZapIcon
} from "./icons";
export type {
    IconColor,
    IconProps,
    IconSize,
    LucideIcon,
    LucideIconByNameProps,
    LucideProps
} from "./icons";

// =============================================================================
// Design System Utilities
// =============================================================================
export {
    accentTextMixin,
    cardClickableMixin,
    cardMixin,
    cardSelectedMixin,
    codeSurfaceMixin,
    defaultBorderMixin,
    fieldBackgroundDisabledMixin,
    fieldBackgroundHoverMixin,
    fieldBackgroundInvisibleMixin,
    fieldBackgroundMixin,
    focusedClasses,
    focusedDisabled,
    focusedInvisibleMixin,
    paperMixin,
    surfaceActiveMixin,
    surfaceHoverMixin
} from "./styles";
export type {
    ButtonSize,
    ControlSize
} from "./styles";
export { cls } from "./util/cls";
export { lazyChunk, loadChunk, isChunkLoadError } from "./util/lazy_chunk";
export { CHIP_COLORS, CHIP_HUES, CHIP_SEED_KEYS, getColorSchemeForKey, getColorSchemeForSeed } from "./util/chip_colors";
export type { ChipHue, ChipTone } from "./util/chip_colors";
export { SERIES_COLORS } from "./util/series_colors";
// (nothing public left from "./util/series_colors")
// (nothing public left from "./util/numbers")
export type { Change, ChangeDirection, ChangeTone } from "./util/numbers";
export { deriveCorabaseTheme, buildThemeStyleSheet } from "./theme/deriveTheme";
export type { CorabaseThemeConfig, CorabaseThemeContrast, DerivedCorabaseTheme } from "./theme/deriveTheme";

// =============================================================================
// Public Hooks
// =============================================================================
export { useOutsideAlerter } from "./hooks/useOutsideAlerter";
export { useDebouncedCallback } from "./hooks/useDebouncedCallback";
export { useDebounceCallback } from "./hooks/useDebounceCallback";
export { useIsDarkMode } from "./hooks/useIsDarkMode";
export { useDebounceValue } from "./hooks/useDebounceValue";
export { useInjectStyles } from "./hooks/useInjectStyles";
export { useElementWidth } from "./hooks/useElementWidth";
export { PortalContainerProvider, usePortalContainer } from "./hooks/PortalContainerContext";
export type { PortalContainerProviderProps } from "./hooks/PortalContainerContext";
export { UiLabelsProvider, useUiLabels, defaultUiLabels } from "./hooks/UiLabelsContext";
export type { UiLabels, UiLabelsProviderProps, UiRelativeTimeLabels } from "./hooks/UiLabelsContext";

// =============================================================================
// Lower-level utilities (used by framework packages)
// =============================================================================
export { debounce } from "./util/debounce";
export { isKeyHandled } from "./util/keys";
export type { Cancelable } from "./util/debounce";

// =============================================================================
// NOT exported (internal plumbing — import directly if needed):
//
//   ./util/hash                   – hashString
//   ./util/key_to_icon_component  – keyToIconComponent
// =============================================================================

// The whole kit is what a saved MCP app imports: `@corabase/ui` is served to
// stored app code as one namespace (`MCP_APP_MODULES`, `app_modules.tsx`), so a
// name dropped here breaks a saved app that already uses it. These came back
// for that reason after the 1.0 cut took them out.
export { ArrowUpToLineIcon, FileSearchIcon, RefreshCcwIcon, UndoIcon } from "./icons";
export { CONTROL_HEIGHT, controlHeightMixin, controlPaddingMixin } from "./styles";
export type { ListViewColumnDef } from "./views/ListView";
export { MultiSelectContext } from "./components/MultiSelect";
export type { PortalContainerContextType } from "./hooks/PortalContainerContext";
export type { SeriesColor } from "./util/series_colors";
export { TICK_CLASSES } from "./components/metrics/chart_parts";
export type { VirtualTableSort } from "./components/VirtualTable/VirtualTableProps";
export { compactFormat, describeChange, formatNumber, niceTicks } from "./util/numbers";
export { contrastRatio } from "./theme/deriveTheme";
export { resolveLucideIcon } from "./icons/LucideIconByName";
export { useAutoComplete } from "./components/Autocomplete";
