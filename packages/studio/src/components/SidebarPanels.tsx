import React from "react";
import {
    ArrowLeftIcon,
    Button,
    cls,
    defaultBorderMixin,
    PanelLeftOpenIcon,
    ResizablePanels,
    useElementWidth
} from "@corabase/ui";
import { useTranslation } from "@corabase/app";

/**
 * The narrowest view, in px, that shows a tool's sidebar beside its content.
 * A sidebar of table names needs about 220px; below this the content beside it
 * is narrower than a phone, so one of the two has the whole width instead.
 */
const SIDEBAR_BESIDE_MIN_WIDTH = 640;

/**
 * Whether a view is too narrow for its sidebar and its content side by side,
 * measured on the element the ref is on: the console and an embedding frame
 * give a tool less than the window's width.
 */
export function useNarrowView(): [(element: HTMLDivElement | null) => void, boolean] {
    const [ref, width] = useElementWidth<HTMLDivElement>();
    // 0 is "not measured yet", not "narrow".
    return [ref, width > 0 && width < SIDEBAR_BESIDE_MIN_WIDTH];
}

/** The bar of a narrow view: one button, naming the sidebar, that opens it and goes back from it. */
export function SidebarToggle({ label, open, onOpenChange }: {
    label: string;
    open: boolean;
    onOpenChange: (open: boolean) => void;
}) {
    return (
        <div className={cls("h-[42px] shrink-0 px-2 flex items-center border-b bg-surface-sheet", defaultBorderMixin)}>
            <Button
                size="small"
                variant="text"
                aria-expanded={open}
                onClick={() => onOpenChange(!open)}
                startIcon={open ? <ArrowLeftIcon/> : <PanelLeftOpenIcon/>}
            >
                {label}
            </Button>
        </div>
    );
}

/**
 * A tool with a resizable sidebar: side by side where there is room, and one
 * at a time in a narrow view, behind a {@link SidebarToggle}. `sidebarOpen`
 * counts only there; close it when something is picked in the sidebar.
 */
export function SidebarPanels({
    sidebar,
    sidebarLabel,
    sidebarOpen,
    onSidebarOpenChange,
    sizePercent,
    onSizeChange,
    minSizePx,
    content
}: {
    sidebar: React.ReactNode;
    /** What the sidebar lists, e.g. "Schema": the toggle's text. */
    sidebarLabel: string;
    sidebarOpen: boolean;
    onSidebarOpenChange: (open: boolean) => void;
    sizePercent: number;
    onSizeChange: (percent: number) => void;
    minSizePx: number;
    content: React.ReactNode;
}) {
    const { t } = useTranslation();
    const [ref, narrow] = useNarrowView();
    return (
        <div ref={ref} className="flex flex-col h-full w-full min-w-0">
            {narrow && <SidebarToggle label={sidebarLabel} open={sidebarOpen} onOpenChange={onSidebarOpenChange}/>}
            <div className="flex-1 min-h-0">
                <ResizablePanels
                    dividerAriaLabel={t("resize_sidebar")}
                    orientation="horizontal"
                    stacked={narrow}
                    showFirstPanel={!narrow || sidebarOpen}
                    showSecondPanel={!narrow || !sidebarOpen}
                    panelSizePercent={sizePercent}
                    onPanelSizeChange={onSizeChange}
                    minPanelSizePx={minSizePx}
                    firstPanel={sidebar}
                    secondPanel={content}
                />
            </div>
        </div>
    );
}

/**
 * A list with the picked item's detail beside it. In a narrow view one at a
 * time: the list until something is picked, then the detail under a way back.
 */
export function ListDetailPanels({ list, listLabel, detail, detailOpen, onBack }: {
    list: React.ReactNode;
    /** What the list holds, e.g. "API keys": the text of the way back. */
    listLabel: string;
    detail: React.ReactNode;
    /** Whether something is picked. */
    detailOpen: boolean;
    /** Unpick it. */
    onBack: () => void;
}) {
    const [ref, narrow] = useNarrowView();
    return (
        <div ref={ref} className="flex h-full w-full min-w-0 overflow-hidden bg-surface-card">
            <div className={cls(
                "flex flex-col h-full bg-surface-sheet",
                narrow ? "w-full" : "w-[320px] min-w-[260px] border-r",
                defaultBorderMixin,
                narrow && detailOpen && "hidden"
            )}>
                {list}
            </div>
            <div className={cls("flex-1 flex flex-col min-w-0 h-full overflow-hidden", narrow && !detailOpen && "hidden")}>
                {narrow && detailOpen && (
                    <div className={cls("h-[42px] shrink-0 px-2 flex items-center border-b bg-surface-sheet", defaultBorderMixin)}>
                        <Button size="small" variant="text" onClick={onBack} startIcon={<ArrowLeftIcon/>}>{listLabel}</Button>
                    </div>
                )}
                {detail}
            </div>
        </div>
    );
}
