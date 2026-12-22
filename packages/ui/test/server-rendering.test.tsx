/**
 * @jest-environment node
 *
 * Every component the kit exports renders on a server: Next.js, Astro or
 * `renderToString`, where there is no `document` and no `ResizeObserver`. A
 * component that reads one while rendering takes the whole page down with it.
 *
 * The list is the package's exports, so a component added without a case here
 * fails the first test rather than going unread.
 */
import React from "react";
import { renderToString } from "react-dom/server";
import * as ui from "../src";

const {
    Alert, Autocomplete, AutocompleteItem, Avatar, Badge, BarChart, BooleanSwitch, BooleanSwitchWithLabel, Button, Card,
    CardView, CenteredView, ChartCard, ChartStatus, Checkbox, Chip, CircularProgress, CircularProgressCenter, Collapse,
    ColorPicker, Container, DateTimeField, DebouncedTextField, Dialog, DialogActions, DialogContent, DialogTitle,
    ErrorBoundary, ExpandablePanel, FileUpload, FilterChip, IconButton, InfoLabel, InputLabel, InspectorRow, KanbanView,
    KpiChange, KpiGrid, KpiReadout, KpiTile, Label, ListView, LoadingButton, LucideIconByName, Markdown, Menu, Menubar,
    MenubarCheckboxItem, MenubarContent, MenubarItem, MenubarItemIndicator, MenubarMenu, MenubarPortal, MenubarRadioGroup,
    MenubarRadioItem, MenubarSeparator, MenubarShortcut, MenubarSub, MenubarSubContent, MenubarSubTrigger,
    MenubarSubTriggerIndicator, MenubarTrigger, MenuItem, MenuSub, MenuSubContent, MenuSubTrigger, MultiSelect,
    MultiSelectItem, Paper, Placeholder, Popover, PortalContainerProvider, RadioGroup, RadioGroupItem, ResizablePanels,
    SearchBar, Select, SelectGroup, SelectItem, Separator, Sheet, Skeleton, Slider, Slot, SplitView, StatTile, StatusDot,
    Tab, Table, TableBody, TableCell, TableHeader, TableRow, Tabs, TextareaAutosize, TextField, TimeBars, TimeSeriesChart,
    ToggleButtonGroup, Tooltip, TooltipProvider, Typography, UiLabelsProvider, createVirtualTableSelectionStore, VirtualTable, VirtualTableDateField,
    VirtualTableInput, VirtualTableNumberInput, VirtualTableSelect, VirtualTableSelectionProvider, VirtualTableSwitch
} = ui;

const noop = () => undefined;
const cell = { focused: false, disabled: false, updateValue: noop };
const series = [{ id: "a", label: "A", points: [{ at: 1, value: 1 }, { at: 2, value: 3 }] }];

const autocomplete = <Autocomplete open={true} setOpen={noop}><AutocompleteItem onClick={noop}>One</AutocompleteItem></Autocomplete>;
const dialog = <Dialog open={true} onOpenChange={noop}>
    <DialogTitle>Title</DialogTitle><DialogContent>Body</DialogContent><DialogActions>Actions</DialogActions>
</Dialog>;
const menu = <Menu open={true} trigger={<button>Open</button>}>
    <MenuItem>One</MenuItem>
    <MenuSub><MenuSubTrigger>More</MenuSubTrigger><MenuSubContent><MenuItem>Two</MenuItem></MenuSubContent></MenuSub>
</Menu>;
const menubar = <Menubar value="file">
    <MenubarMenu value="file">
        <MenubarTrigger>File</MenubarTrigger>
        <MenubarPortal>
            <MenubarContent>
                <MenubarItem>New <MenubarShortcut>N</MenubarShortcut></MenubarItem>
                <MenubarSeparator/>
                <MenubarCheckboxItem checked={true}><MenubarItemIndicator>x</MenubarItemIndicator>Wrap</MenubarCheckboxItem>
                <MenubarRadioGroup value="a"><MenubarRadioItem value="a">A</MenubarRadioItem></MenubarRadioGroup>
                <MenubarSub open={true}>
                    <MenubarSubTrigger>More<MenubarSubTriggerIndicator/></MenubarSubTrigger>
                    <MenubarSubContent>Two</MenubarSubContent>
                </MenubarSub>
            </MenubarContent>
        </MenubarPortal>
    </MenubarMenu>
</Menubar>;
const multiSelect = <MultiSelect open={true} value={["a"]}><MultiSelectItem value="a">A</MultiSelectItem></MultiSelect>;
const radio = <RadioGroup value="a"><RadioGroupItem value="a" id="a"/></RadioGroup>;
const select = <Select open={true} value="a"><SelectGroup label="Letters"><SelectItem value="a">A</SelectItem></SelectGroup></Select>;
const table = <Table>
    <TableHeader><TableCell header={true}>Name</TableCell></TableHeader>
    <TableBody><TableRow><TableCell>One</TableCell></TableRow></TableBody>
</Table>;
const tabs = <Tabs value="a" onValueChange={noop}><Tab value="a">A</Tab></Tabs>;

/** By export name; a part is drawn by the component it belongs to. */
const cases: Record<string, React.ReactElement> = {
    Alert: <Alert>Text</Alert>,
    Autocomplete: autocomplete,
    AutocompleteItem: autocomplete,
    Avatar: <Avatar>F</Avatar>,
    Badge: <Badge>1</Badge>,
    BarChart: <BarChart bars={[{ key: "a", label: "A", value: 1 }]}/>,
    BooleanSwitch: <BooleanSwitch value={true}/>,
    BooleanSwitchWithLabel: <BooleanSwitchWithLabel label="Published" value={true}/>,
    Button: <Button>Save</Button>,
    Card: <Card>Text</Card>,
    CardView: <CardView data={[{ id: 1 }]} renderCard={() => <i>card</i>}/>,
    CenteredView: <CenteredView>Text</CenteredView>,
    ChartCard: <ChartCard title="Orders">Text</ChartCard>,
    ChartStatus: <ChartStatus height={40} loading={true}/>,
    Checkbox: <Checkbox checked={true} onCheckedChange={noop}/>,
    Chip: <Chip colorScheme="blueLight" onClick={noop}>Tag</Chip>,
    CircularProgress: <CircularProgress/>,
    CircularProgressCenter: <CircularProgressCenter/>,
    Collapse: <Collapse in={true}>Text</Collapse>,
    ColorPicker: <ColorPicker onChange={noop}/>,
    Container: <Container>Text</Container>,
    DateTimeField: <DateTimeField value={new Date(0)}/>,
    DebouncedTextField: <DebouncedTextField value="x" label="Name"/>,
    Dialog: dialog,
    DialogActions: dialog,
    DialogContent: dialog,
    DialogTitle: dialog,
    ErrorBoundary: <ErrorBoundary>Text</ErrorBoundary>,
    ExpandablePanel: <ExpandablePanel title="More" initiallyExpanded={true}>Text</ExpandablePanel>,
    FileUpload: <FileUpload onFilesAdded={noop}/>,
    FilterChip: <FilterChip>Open</FilterChip>,
    IconButton: <IconButton aria-label="Close">x</IconButton>,
    InfoLabel: <InfoLabel>Text</InfoLabel>,
    InputLabel: <InputLabel>Name</InputLabel>,
    InspectorRow: <InspectorRow label="Name">Text</InspectorRow>,
    KanbanView: <KanbanView data={[{ id: "1", data: {} }]} columns={["a"]} assignColumn={() => "a"} ItemComponent={() => <i>card</i>}/>,
    KpiChange: <KpiChange value={2} previous={1}/>,
    KpiGrid: <KpiGrid>Text</KpiGrid>,
    KpiReadout: <KpiReadout label="Orders" value={2} previous={1}/>,
    KpiTile: <KpiTile label="Orders" value={2} previous={1}/>,
    Label: <Label>Name</Label>,
    ListView: <ListView data={[{ id: 1 }]} renderRow={() => <i>row</i>}/>,
    LoadingButton: <LoadingButton loading={true}>Save</LoadingButton>,
    LucideIconByName: <LucideIconByName name="Star"/>,
    Markdown: <Markdown source="# Title"/>,
    Menu: menu,
    MenuItem: menu,
    MenuSub: menu,
    MenuSubContent: menu,
    MenuSubTrigger: menu,
    Menubar: menubar,
    MenubarCheckboxItem: menubar,
    MenubarContent: menubar,
    MenubarItem: menubar,
    MenubarItemIndicator: menubar,
    MenubarMenu: menubar,
    MenubarPortal: menubar,
    MenubarRadioGroup: menubar,
    MenubarRadioItem: menubar,
    MenubarSeparator: menubar,
    MenubarShortcut: menubar,
    MenubarSub: menubar,
    MenubarSubContent: menubar,
    MenubarSubTrigger: menubar,
    MenubarSubTriggerIndicator: menubar,
    MenubarTrigger: menubar,
    MultiSelect: multiSelect,
    MultiSelectItem: multiSelect,
    Paper: <Paper>Text</Paper>,
    Placeholder: <Placeholder className="w-4"/>,
    Popover: <Popover open={true} trigger={<button>Open</button>}>Text</Popover>,
    PortalContainerProvider: <PortalContainerProvider container={null}>Text</PortalContainerProvider>,
    RadioGroup: radio,
    RadioGroupItem: radio,
    ResizablePanels: <ResizablePanels firstPanel="One" secondPanel="Two" panelSizePercent={50} onPanelSizeChange={noop}/>,
    SearchBar: <SearchBar onTextSearch={noop}/>,
    Select: select,
    SelectGroup: select,
    SelectItem: select,
    Separator: <Separator orientation="horizontal"/>,
    Sheet: <Sheet open={true}>Text</Sheet>,
    Skeleton: <Skeleton/>,
    Slider: <Slider value={[1]}/>,
    Slot: <Slot><b>Text</b></Slot>,
    SplitView: <SplitView master="One" detail="Two"/>,
    StatTile: <StatTile label="Orders" value="2" icon={<b>x</b>}/>,
    StatusDot: <StatusDot tone="ok"/>,
    Tab: tabs,
    Table: table,
    TableBody: table,
    TableCell: table,
    TableHeader: table,
    TableRow: table,
    Tabs: tabs,
    TextField: <TextField value="x" label="Name"/>,
    TextareaAutosize: <TextareaAutosize value="x"/>,
    TimeBars: <TimeBars label="Requests: 3" valueLabel="Requests" buckets={[{ start: 0, end: 1, value: 3 }]}/>,
    TimeSeriesChart: <TimeSeriesChart series={series}/>,
    ToggleButtonGroup: <ToggleButtonGroup value="a" options={[{ value: "a", label: "A" }]} onValueChange={noop}/>,
    Tooltip: <Tooltip title="Close" open={true}><button>x</button></Tooltip>,
    TooltipProvider: <TooltipProvider>Text</TooltipProvider>,
    Typography: <Typography>Text</Typography>,
    UiLabelsProvider: <UiLabelsProvider labels={{}}>Text</UiLabelsProvider>,
    VirtualTable: <VirtualTable data={[{ id: 1 }]} columns={[{ key: "id", width: 100 }]} cellRenderer={() => <i>cell</i>}/>,
    VirtualTableDateField: <VirtualTableDateField {...cell} name="date" error={undefined} mode="date" internalValue={new Date(0)}/>,
    VirtualTableInput: <VirtualTableInput {...cell} value="x"/>,
    VirtualTableNumberInput: <VirtualTableNumberInput {...cell} value={1}/>,
    VirtualTableSelect: <VirtualTableSelect {...cell} value="a" options={[{ value: "a", label: "A" }]}/>,
    VirtualTableSelectionProvider: <VirtualTableSelectionProvider store={createVirtualTableSelectionStore()}>Text</VirtualTableSelectionProvider>,
    VirtualTableSwitch: <VirtualTableSwitch {...cell} internalValue={true}/>
};

/** Lucide's icons, all drawn by one component. Two are exported without the suffix. */
const isIcon = (name: string) => /Icon$/.test(name) || name === "AppWindow" || name === "UserPlus";
const isComponent = (value: unknown) => typeof value === "function"
    || (typeof value === "object" && value !== null && "render" in value)
    || (typeof value === "object" && value !== null && "type" in value && "compare" in value);

test("there is no document here", () => {
    expect(typeof document).toBe("undefined");
    expect(typeof ResizeObserver).toBe("undefined");
});

test("every exported component has a case", () => {
    const exported = Object.entries(ui)
        .filter(([name, value]) => /^[A-Z][A-Za-z]*[a-z]/.test(name) && isComponent(value) && !isIcon(name))
        .map(([name]) => name);
    expect(exported.length).toBeGreaterThan(100);
    expect(exported.filter(name => !(name in cases))).toEqual([]);
});

test.each(Object.keys(cases))("%s renders on a server", (name) => {
    // What opens in a portal is drawn once the page is in a browser, and may
    // leave nothing here: the claim is only that rendering does not throw.
    expect(() => renderToString(cases[name])).not.toThrow();
});
