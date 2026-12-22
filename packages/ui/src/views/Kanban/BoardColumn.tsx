import React, { memo, useMemo } from "react";
import { SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { BoardSortableList } from "./BoardSortableList";
import { BoardColumnTitle } from "./BoardColumnTitle";
import { BoardItem, BoardItemViewProps } from "./board_types";
import {
    IconButton
} from "../../components";
import { cls } from "../../util";
import { iconSize, PlusIcon } from "../../icons";
import { useUiLabels } from "../../hooks/UiLabelsContext";

export interface BoardColumnProps<T> {
    id: string;
    title: string;
    items: BoardItem<T>[];
    index: number;
    ItemComponent: React.ComponentType<BoardItemViewProps<T>>;
    isDragging: boolean;
    isDragOverColumn: boolean;
    allowReorder?: boolean;
    loading?: boolean;
    hasMore?: boolean;
    error?: Error;
    onLoadMore?: () => void;
    onAddItem?: () => void;
    totalCount?: number;
    color?: any;
    style?: React.CSSProperties;
}

export const BoardColumn = memo(function BoardColumn<T>({
    id,
    title,
    items,
    ItemComponent,
    isDragging,
    isDragOverColumn,
    allowReorder = false,
    loading = false,
    hasMore = false,
    error,
    onLoadMore,
    onAddItem,
    totalCount,
    color,
    style
}: BoardColumnProps<T>) {
    const labels = useUiLabels();
    // `attributes` is left out: it makes the column — its cards and buttons
    // included — a button and a tab stop, disabled where columns do not reorder,
    // and says Space picks it up. The board listens for the pointer only.
    const {
        setNodeRef,
        listeners,
        isDragging: isColumnBeingDragged,
        transform,
        transition
    } = useSortable({
        id,
        data: { type: "COLUMN" },
        disabled: !allowReorder
    });

    const combinedStyle = useMemo(() => ({
        ...style,
        transform: CSS.Translate.toString(transform),
        transition,
        zIndex: isColumnBeingDragged ? 2 : 1
    }), [style, transform, transition, isColumnBeingDragged]);

    const dragListeners = allowReorder ? listeners : {};

    // A column is not a box: its cards stand on the sheet, each with its own
    // hairline, and the lane only tints while a card is dragged over it. A
    // column picked up to reorder takes the sheet's fill so the columns it
    // passes over do not show through it.
    const columnClassName = useMemo(() => cls(
        "h-full w-80 min-w-80 mx-2 flex flex-col rounded-lg",
        isColumnBeingDragged ? "bg-surface-sheet ring-2 ring-primary" : ""
    ), [isColumnBeingDragged]);

    const headerClassName = useMemo(() => cls(
        "flex items-center justify-between px-2 rounded-lg transition-colors duration-150 ease-in-out",
        isColumnBeingDragged
            ? "bg-surface-active"
            : allowReorder ? "hover:bg-surface-hover cursor-grab" : ""
    ), [isColumnBeingDragged, allowReorder]);

    const itemIds = useMemo(() => items.map(i => i.id), [items]);

    return (
        <div
            ref={setNodeRef}
            style={combinedStyle}
            role="group"
            aria-label={title}
            className={columnClassName}
        >
            <div
                {...dragListeners}
                className={headerClassName}
            >
                <div className="flex items-center gap-2">
                    <BoardColumnTitle color={color}>
                        {title}
                    </BoardColumnTitle>
                    {totalCount !== undefined && (
                        <span className="font-mono tabular-nums text-xs text-text-disabled dark:text-text-disabled-dark">
                            {totalCount}
                        </span>
                    )}
                </div>
                {onAddItem && (
                    <IconButton
                        aria-label={labels.addTo(title)}
                        size="small"
                        onClick={(e: React.MouseEvent) => {
                            e.stopPropagation();
                            onAddItem();
                        }}
                        className="opacity-60 hover:opacity-100"
                    >
                        <PlusIcon size={iconSize.small}/>
                    </IconButton>
                )}
            </div>
            <SortableContext
                items={itemIds}
                strategy={verticalListSortingStrategy}
            >
                <BoardSortableList
                    columnId={id}
                    items={items}
                    ItemComponent={ItemComponent}
                    isDragging={isDragging}
                    isDragOverColumn={isDragOverColumn}
                    loading={loading}
                    hasMore={hasMore}
                    error={error}
                    onLoadMore={onLoadMore}
                />
            </SortableContext>
        </div>
    );
}) as <T>(props: BoardColumnProps<T>) => React.ReactElement;
