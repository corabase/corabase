
import {
    ArrowRightToLineIcon,
    CheckIcon,
    ChevronDownIcon,
    Chip,
    CircularProgress,
    cls,
    defaultBorderMixin,
    fieldBackgroundDisabledMixin,
    fieldBackgroundHoverMixin,
    fieldBackgroundInvisibleMixin,
    fieldBackgroundMixin,
    focusedDisabled,
    IconButton,
    iconSize,
    PlusIcon,
    PopoverPrimitive,
    SearchIcon,
    Separator,
    Tooltip,
    usePortalContainer,
    XIcon
} from "@corabase/ui";
import * as React from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Command as CommandPrimitive } from "cmdk";
import { FilterValues } from "@corabase/types";
import { Relation, getCollectionDataPath, RowRelation, normalizeToRowRelation, AdminRow } from "@corabase/cms-types";
import { EntityPreviewBindingData } from "./EntityPreviewBinding";
import { PropertyPreview } from "../preview";
import { PickerTrigger } from "./PickerTrigger";
import { getRowImagePreviewPropertyKey, getTitlePropertyKey, useData, usePermissions, useRelationSelector, useTranslation } from "@corabase/app";
import { getValueInPath, isObject } from "@corabase/utils";
import { useSidePanel } from "../hooks/useSidePanel";
import { findEntitiesByIds } from "../util/find_entities_by_ids";
import { adminRowOfRow } from "@corabase/app";

/** A row, as a relation embeds one: `{ id, path, values }`. */
function isAdminRow(value: unknown): value is AdminRow {
    if (!isObject(value)) return false;
    const { id, path, values } = value;
    return (typeof id === "string" || typeof id === "number")
        && typeof path === "string"
        && isObject(values);
}

/**
 * The row a relation carries in `data`. The wire embeds it as
 * `{ id, path, values }`, and `RowRelation.data` types it as the open record
 * the wire sends. A payload without that shape is read as the relation's own
 * id and path, with whatever values it holds.
 */
function embeddedRowOf(relation: RowRelation, data: Record<string, unknown>): AdminRow {
    if (isAdminRow(data)) return data;
    return {
        id: relation.id,
        path: relation.path,
        values: isObject(data.values) ? data.values : {}
    };
}

/** Whether an authored relation yields many rows. Derived from its kind. */
function relationCardinality(relation: { kind?: string; cardinality?: string } | undefined): "one" | "many" | undefined {
    if (!relation) return undefined;
    if (relation.kind === "via") return relation.cardinality as "one" | "many" | undefined;
    if (relation.kind === "hasMany" || relation.kind === "manyToMany") return "many";
    if (relation.kind === "belongsTo" || relation.kind === "hasOne") return "one";
    return relation.cardinality as "one" | "many" | undefined;
}


export interface RelationItem {
    id: string | number;
    label: string;
    description?: string;
    data?: AdminRow;
    relation: RowRelation;
}

export interface RelationSelectorProps {
    className?: string;
    name?: string;
    id?: string;
    value?: RowRelation | RowRelation[] | null;
    /** Callback returning selected RowRelation(s) */

    onValueChange?: (updatedValue: RowRelation | RowRelation[] | undefined) => void;
    placeholder?: React.ReactNode;
    /**
     * `large` is the form's size and is on the shared 28/32/40/48 control
     * scale, so a relation picker lines up with the text field beside it.
     *
     * `small` and `medium` predate that scale (42 and 56) and are kept as they
     * are because the filter row is built around them. A table cell passes
     * `triggerContent` instead, and has no size of its own.
     */
    size?: "small" | "medium" | "large";
    useChips?: boolean;
    disabled?: boolean;
    invisible?: boolean;

    relation: Relation;
    /**
     * Whether the selector picks many rows or one.
     *
     * Defaults to what the relation implies — a `hasMany` or `manyToMany`
     * picks many — which is right wherever the selector *edits* the relation,
     * because there the cardinality is the shape of the stored value.
     *
     * A filter is the case where it is not. `tags == <one tag>` asks a single
     * question about a to-many link, and the operator is what decides how many
     * values it takes. Deriving multiplicity from the relation there meant a
     * to-many relation could only ever emit a list, so the filter field had to
     * hide every single-value operator to avoid handing `==` an array.
     */
    multiple?: boolean;
    fixedFilter?: FilterValues<string>;
    pageSize?: number;
    emptyPlaceholder?: string;
    searchPlaceholder?: string;
    /** Shown in the open list when a search matched nothing. */
    noResultsText?: string;
    /**
     * Shown on the closed trigger when nothing is selected. Says only that the
     * field is empty — see the note by `resolvedPlaceholder` for why it cannot
     * say whether there is anything to pick.
     */
    emptyText?: string;
    /**
     * Shown in the open list when the target collection turned out to hold no
     * rows at all, as opposed to a search simply not matching. Defaults to a
     * sentence naming the target collection.
     */
    emptyCollectionText?: string;
    loadingText?: string;
    /**
     * Whether the list is open, for a caller that opens it from outside the
     * trigger — a table cell's opener. Every open and close the selector
     * makes itself is reported through `onOpenChange`, controlled or not.
     */
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
    /**
     * Replaces everything the trigger draws — the value, the box, its padding
     * and the chevron — with this node. For a caller that frames the picker
     * itself: a table cell passes the preview it shows at rest, so the cell
     * looks the same whether the picker is mounted, closed or open.
     */
    triggerContent?: React.ReactNode;
    /**
     * Positions the list against this element instead of the trigger. A
     * table cell passes itself: the trigger inside it can be taller than the
     * cell that clips it, and the list belongs under what can be seen.
     */
    anchorRef?: React.RefObject<HTMLElement | null>;
    /**
     * Whether the open list offers to create a row in the target collection.
     * Defaults to `true`. The offer is shown only when the user could actually
     * insert into that collection — the same permission check the selection
     * dialog's "Add" button makes — so turning this off is for the cases where
     * creating is possible but not wanted, like a filter.
     */
    allowCreate?: boolean;
    /**
     * Compact ghost inspector rendering for narrow side rails (`FormRail`):
     * transparent trigger without permanent chevron, single-line preview for
     * single relations, and wrapping `Chip variant="dot"` pills for multi-relations.
     */
    inspector?: boolean;
    /** Names the field; its trigger is announced as this and what it holds. */
    "aria-label"?: string;
    /** The id of the text that describes the field: the error under it. */
    "aria-describedby"?: string;
}

export const RelationSelector = React.forwardRef<
    HTMLElement,
    RelationSelectorProps
>(
    (
        {
            value,
            size = "medium",
            onValueChange,
            invisible,
            disabled,
            placeholder,
            useChips = true,
            className,
            relation,
            multiple: multipleOverride,
            fixedFilter,
            pageSize,
            emptyPlaceholder,
            searchPlaceholder: searchPlaceholderProp,
            noResultsText: noResultsTextProp,
            emptyText: emptyTextProp,
            emptyCollectionText,
            loadingText: loadingTextProp,
            allowCreate = true,
            inspector = false,
            open: openProp,
            onOpenChange,
            triggerContent,
            anchorRef,
            "aria-label": ariaLabel,
            "aria-describedby": ariaDescribedBy
        },
        ref
    ) => {

        const collection = relation.target();
        const dataPath = getCollectionDataPath(collection);
        const dataClient = useData();
        const sidePanelController = useSidePanel();
        const { canCreate } = usePermissions();
        const { t } = useTranslation();
        const searchPlaceholder = searchPlaceholderProp ?? t("search_ellipsis");
        const noResultsText = noResultsTextProp ?? t("no_matches");
        const emptyText = emptyTextProp ?? t("select_ellipsis");
        const loadingText = loadingTextProp ?? t("loading_ellipsis");
        const contextPortalContainer = usePortalContainer();
        const multiple = multipleOverride ?? relationCardinality(relation) === "many";

        const [isPopoverOpen, setIsPopoverOpenState] = useState(false);
        const isPopoverOpenRef = useRef(false);
        // The list is only worth fetching once the picker has been opened. A
        // table cell mounts one of these per row, and the selected value is
        // resolved by its own effect below, not from the list. Latches on the
        // first open so a closed popover keeps its results.
        const [listRequested, setListRequested] = useState(false);
        const [selectedItems, setSelectedItems] = useState<RelationItem[]>([]);
        const [isLoadingSelectedItems, setIsLoadingSelectedItems] = useState(false);
        const [searchString, setSearchString] = useState<string>("");

        // Track IDs that were set via local user interaction (onItemClick / handleClear / handleRemoveItem).
        // When an incoming value change matches these IDs exactly, we skip async re-resolution.
        const localSelectionIdsRef = useRef<string | null>(null);
        // Entity of selected IDs captured when the popover opens.
        // Used to sort the dropdown list so selected items appear at the top.
        // Stays stable for the entire popover session so items don't jump around.
        const pinnedIdsRef = useRef<Set<string> | null>(null);

        const selectedItemsForPinRef = useRef<RelationItem[]>([]);
        selectedItemsForPinRef.current = selectedItems;
        const onOpenChangeRef = useRef(onOpenChange);
        onOpenChangeRef.current = onOpenChange;

        // Every open and close goes through here. Opening pins the current
        // selection to the top of the list for as long as it stays open, and
        // is what first requests the list at all.
        const setPopoverOpen = useCallback((next: boolean, notify = true) => {
            if (next) {
                // From the value as well as the resolved items: a picker a
                // table cell mounts already open has not resolved them yet.
                pinnedIdsRef.current = new Set([
                    ...selectedItemsForPinRef.current.map(i => String(i.id)),
                    ...relationsArrayRef.current.map(rel =>
                        String(typeof rel === "string" || typeof rel === "number" ? rel : rel.id))
                ]);
                setListRequested(true);
            } else {
                pinnedIdsRef.current = null;
            }
            const changed = isPopoverOpenRef.current !== next;
            isPopoverOpenRef.current = next;
            setIsPopoverOpenState(next);
            if (changed && notify) onOpenChangeRef.current?.(next);
        }, []);

        useEffect(() => {
            if (openProp === undefined || openProp === isPopoverOpenRef.current) return;
            if (openProp && disabled) {
                onOpenChangeRef.current?.(false);
                return;
            }
            setPopoverOpen(openProp, false);
        }, [openProp, disabled, setPopoverOpen]);

        const {
            items: availableItems,
            isLoading,
            hasMore,
            error: listError,
            search,
            loadMore,
            entityToRelationItem
        } = useRelationSelector({
            path: dataPath,
            collection,
            fixedFilter,
            pageSize,
            enabled: listRequested
        });

        const scrollContainerRef = useRef<HTMLDivElement>(null);
        const sentinelRef = useRef<HTMLDivElement>(null);
        const observerRef = useRef<IntersectionObserver | null>(null);
        const localTriggerRef = useRef<HTMLElement | null>(null);
        // The field's box: the trigger and, beside it, the buttons of what is selected.
        const boxRef = useRef<HTMLDivElement | null>(null);
        const fieldId = React.useId();

        const handleButtonRef = useCallback((node: HTMLElement | null) => {
            localTriggerRef.current = node;
            if (typeof ref === "function") {
                ref(node);
            } else if (ref) {
                ref.current = node;
            }
        }, [ref]);
        const contentRef = useRef<HTMLDivElement | null>(null);
        const searchInputRef = useRef<HTMLInputElement | null>(null);

        // Keep stable refs for dependencies used in the value-resolution effect
        // so the effect only re-fires when the actual `value` identity changes.
        const dataClientRef = useRef(dataClient);
        dataClientRef.current = dataClient;
        const entityToRelationItemRef = useRef(entityToRelationItem);
        entityToRelationItemRef.current = entityToRelationItem;
        const collectionSlugRef = useRef(collection.slug);
        collectionSlugRef.current = collection.slug;
        const collectionRef = useRef(collection);
        collectionRef.current = collection;

        // Stable ref to track which IDs we've already resolved
        const resolvedIdsRef = useRef<string>("");
        // Track whether we have resolved items (used for skip guard without adding to deps)
        const hasResolvedItemsRef = useRef(false);

        const selectedItemsRef = useRef(selectedItems);
        selectedItemsRef.current = selectedItems;

        // Normalize incoming values — plain { __type: "relation" } objects
        // from the server are converted to proper RowRelation instances.
        const rawArray = !value ? [] : Array.isArray(value) ? value : [value];
        const relationsArray = rawArray.map(rel => {
            if (typeof rel === "string" || typeof rel === "number") return rel;
            return normalizeToRowRelation(rel) ?? rel;
        });

        // Build a fingerprint of the incoming value's IDs
        const incomingIds = relationsArray
            .map(rel => {
                const isPrimitive = typeof rel === "string" || typeof rel === "number";
                return String(isPrimitive ? rel : (rel as RowRelation).id);
            })
            .sort()
            .join(",");

        // CheckIcon if every relation already has embedded data
        const allHaveData = relationsArray.length > 0 && relationsArray.every(rel => {
            if (typeof rel === "string" || typeof rel === "number") return false;
            return !!(rel as RowRelation)?.data;
        });

        const relationsArrayRef = useRef(relationsArray);
        relationsArrayRef.current = relationsArray;

        // What the value holds. `selectedItems` follows it once its records
        // are read; until then the ones not read yet are held by id, so a pick
        // made meanwhile adds to them instead of replacing them.
        const heldItems: RelationItem[] = incomingIds === resolvedIdsRef.current
            ? selectedItems
            : relationsArray.map((rel): RelationItem => {
                const held = typeof rel === "string" || typeof rel === "number"
                    ? new RowRelation(rel, collection.slug)
                    : rel;
                return selectedItems.find(item => String(item.id) === String(held.id))
                    ?? { id: held.id, label: String(held.id), relation: held };
            });
        const heldItemsRef = useRef(heldItems);
        heldItemsRef.current = heldItems;

        useEffect(() => {
            let active = true;
            const currentRelationsArray = relationsArrayRef.current;

            // If the IDs haven't changed and we already resolved them, skip entirely
            if (incomingIds === resolvedIdsRef.current && (allHaveData || hasResolvedItemsRef.current)) {
                // A read this value replaced no longer ends the spinner it started.
                setIsLoadingSelectedItems(false);
                return;
            }

            // FAST PATH: If the incoming IDs match what we just set locally via user interaction,
            // our selectedItems already have the correct data — no re-resolution needed.
            //
            // The fingerprint answers for one echo only, and is dropped on the
            // first incoming value whether it matches or not. Kept, it also
            // matched a *later* return to the same ids — pick A, discard to B,
            // undo back to A — and the chip went on showing B.
            const localSelectionIds = localSelectionIdsRef.current;
            localSelectionIdsRef.current = null;
            if (localSelectionIds !== null && incomingIds === localSelectionIds) {
                resolvedIdsRef.current = incomingIds;
                hasResolvedItemsRef.current = true;
                // Do NOT call setSelectedItems — it is already correct. The spinner is the
                // one of the value replaced, whose read no longer ends it.
                setIsLoadingSelectedItems(false);
                return;
            }

            const currentSelected = selectedItemsRef.current;
            const currentSelectedMap = new Map(currentSelected.map(item => [String(item.id), item]));

            let allCovered = true;
            const newResolvedItems: RelationItem[] = [];
            const toRelationItem = entityToRelationItemRef.current;
            const slug = collectionSlugRef.current;

            for (const rel of currentRelationsArray) {
                const isPrimitive = typeof rel === "string" || typeof rel === "number";
                const relId = String(isPrimitive ? rel : (rel as RowRelation).id);
                const embedded = isPrimitive ? undefined : (rel as RowRelation).data;

                if (embedded) {
                    const r = rel as RowRelation;
                    newResolvedItems.push(toRelationItem(embeddedRowOf(r, embedded), r));
                } else if (currentSelectedMap.has(relId)) {
                    // We already have it in currentSelected
                    const existingItem = currentSelectedMap.get(relId)!;
                    newResolvedItems.push(existingItem);
                } else {
                    allCovered = false;
                    break;
                }
            }

            // FAST PATH: We have all necessary data embedded or in local cache
            if (allCovered) {
                setSelectedItems(newResolvedItems);
                hasResolvedItemsRef.current = true;
                resolvedIdsRef.current = incomingIds;
                setIsLoadingSelectedItems(false);
                return;
            }

            // SLOW PATH: fetch missing data — but don't show loading if popover is open
            // (user is actively interacting; showing a spinner is disruptive)
            if (!isPopoverOpenRef.current) {
                setIsLoadingSelectedItems(true);
            }
            const client = dataClientRef.current;
            const target = collectionRef.current;

            // The ids nothing above resolves, by the path they are read at:
            // one request per path (per 1,000 ids), not one per id.
            const unresolved = new Map<string, (string | number)[]>();
            for (const rel of currentRelationsArray) {
                const isPrimitive = typeof rel === "string" || typeof rel === "number";
                const relId = isPrimitive ? rel : (rel as RowRelation).id;
                if (!isPrimitive && (rel as RowRelation).data) continue;
                if (currentSelectedMap.has(String(relId))) continue;
                const path = isPrimitive ? slug : (rel as RowRelation).path;
                unresolved.set(path, [...(unresolved.get(path) ?? []), relId]);
            }

            Promise.all(
                [...unresolved].map(async ([path, ids]): Promise<[string, Map<string, AdminRow>]> => {
                    try {
                        return [path, await findEntitiesByIds(client.table(path), target, ids)];
                    } catch (e) {
                        console.warn("RelationSelector: could not fetch the entities for relations", path, ids, e);
                        return [path, new Map()];
                    }
                })
            ).then(read => {
                const readByPath = new Map(read);
                return currentRelationsArray.map((rel) => {
                    const isPrimitive = typeof rel === "string" || typeof rel === "number";
                    const relId = isPrimitive ? rel : (rel as RowRelation).id;
                    const path = isPrimitive ? slug : (rel as RowRelation).path;
                    const relation = isPrimitive ? new RowRelation(relId, path) : rel as RowRelation;

                    const embedded = isPrimitive ? undefined : (rel as RowRelation).data;
                    if (embedded) {
                        return toRelationItem(embeddedRowOf(relation, embedded), relation);
                    }
                    if (currentSelectedMap.has(String(relId))) {
                        return currentSelectedMap.get(String(relId))!;
                    }
                    const entity = readByPath.get(path)?.get(String(relId));
                    if (entity) return toRelationItem(entity, relation);
                    return { id: relId,
label: String(relId),
relation } as RelationItem;
                });
            }).then(resolved => {
                if (active) {
                    setSelectedItems(resolved);
                    setIsLoadingSelectedItems(false);
                    hasResolvedItemsRef.current = true;
                    resolvedIdsRef.current = incomingIds;
                }
            });

            return () => {
                active = false;
            };
        }, [incomingIds, allHaveData]);

        const sentinelCallbackRef = useCallback((node: HTMLDivElement | null) => {
            if (observerRef.current) {
                observerRef.current.disconnect();
                observerRef.current = null;
            }
            if (sentinelRef.current !== node) {
                (sentinelRef as React.MutableRefObject<HTMLDivElement | null>).current = node;
            }
            if (!node || !hasMore || isLoading || !loadMore) return;
            const observer = new IntersectionObserver(
                (entries) => {
                    const entry = entries[0];
                    if (entry.isIntersecting && hasMore && !isLoading) loadMore();
                },
                {
                    root: scrollContainerRef.current,
                    rootMargin: "20px",
                    threshold: 0
                }
            );
            observer.observe(node);
            observerRef.current = observer;
        }, [hasMore, isLoading, loadMore]);

        useEffect(() => () => {
            if (observerRef.current) observerRef.current.disconnect();
        }, []);

        // Enhanced scroll event listener specifically for dialog contexts
        useEffect(() => {
            const scrollContainer = scrollContainerRef.current;
            if (!scrollContainer || !hasMore || isLoading || !isPopoverOpen) return;

            const handleScroll = () => {
                const { scrollTop, scrollHeight, clientHeight } = scrollContainer;
                const isNearBottom = scrollTop + clientHeight >= scrollHeight - 100;

                if (isNearBottom && hasMore && !isLoading) {
                    loadMore();
                }
            };

            // Add scroll listener directly to the container
            scrollContainer.addEventListener("scroll", handleScroll, { passive: true });

            return () => {
                scrollContainer.removeEventListener("scroll", handleScroll);
            };
        }, [hasMore, isLoading, loadMore, isPopoverOpen]);

        const handleSearchChange = useCallback((newSearchString: string) => {
            setSearchString(newSearchString);
            search(newSearchString);
        }, [search]);

        const emitValueChange = useCallback((selected: RelationItem[]) => {
            if (multiple) onValueChange?.(selected.length ? selected.map(i => i.relation) : undefined);
            else onValueChange?.(selected[0]?.relation);
        }, [onValueChange, multiple]);

        // The picker can hand its selection over long after the render that
        // built the callback — a row created in the side panel arrives whenever
        // the person saves it — so the emitter is read from a ref rather than
        // captured.
        const emitValueChangeRef = useRef(emitValueChange);
        emitValueChangeRef.current = emitValueChange;

        // Helper: compute the "IDs fingerprint" for a set of RelationItems
        // so we can mark it in localSelectionIdsRef and skip re-resolution.
        const computeSelectionFingerprint = useCallback((items: RelationItem[]): string => {
            return items.map(i => String(i.id)).sort().join(",");
        }, []);

        // Shows and emits a selection made here. One that still holds ids whose
        // records are being read leaves no fingerprint: the echo reads them.
        const select = useCallback((newSelected: RelationItem[], picked?: RelationItem) => {
            const read = newSelected.filter(item => item === picked || selectedItemsRef.current.includes(item));
            setSelectedItems(read);
            // Mark this fingerprint so the resolution effect skips async work
            // when the parent echoes the same IDs back via props.
            localSelectionIdsRef.current = read.length === newSelected.length
                ? computeSelectionFingerprint(newSelected)
                : null;
            emitValueChangeRef.current(newSelected);
        }, [computeSelectionFingerprint]);

        const onItemClick = useCallback((item: RelationItem) => {
            let newSelected: RelationItem[];
            if (multiple) {
                const held = heldItemsRef.current;
                const isSelected = held.some(v => String(v.id) === String(item.id));
                newSelected = isSelected
                    ? held.filter(v => String(v.id) !== String(item.id))
                    : [...held, item];
            } else {
                newSelected = [item];
                setPopoverOpen(false);
            }
            select(newSelected, item);
        }, [multiple, select, setPopoverOpen]);

        const handleClear = useCallback(() => {
            setSelectedItems([]);
            localSelectionIdsRef.current = "";
            onValueChange?.(undefined);
        }, [onValueChange]);

        const handleRemoveItem = useCallback((itemToRemove: RelationItem) => {
            select(heldItemsRef.current.filter(v => String(v.id) !== String(itemToRemove.id)));
            // The button goes away with the item, and the focus with it.
            localTriggerRef.current?.focus();
        }, [select]);

        const handleRootOpenChange = useCallback((next: boolean) => {
            if (disabled) return;
            // We control open manually; only allow opening attempts from Radix (e.g. trigger press)
            if (next) setPopoverOpen(true);
            // Ignore close attempts here; outside click/Escape handled manually; single select closes explicitly on selection.
        }, [disabled, setPopoverOpen]);

        // Outside click + Escape handling (simple and reliable)
        useEffect(() => {
            if (!isPopoverOpen) return;

            function handlePointerDown(ev: MouseEvent) {
                const target = ev.target as Node;
                const triggerEl = boxRef.current ?? localTriggerRef.current;
                const contentEl = contentRef.current;
                if (triggerEl?.contains(target)) return;
                if (contentEl?.contains(target)) return;
                // Outside
                setPopoverOpen(false);
            }

            // A layer of its own, so capture phase — and it claims the Escape
            // it acts on, so the record view underneath leaves the record open.
            function handleKey(ev: KeyboardEvent) {
                if (ev.key !== "Escape" || ev.isComposing || ev.keyCode === 229) return;
                ev.preventDefault();
                setPopoverOpen(false);
            }

            document.addEventListener("mousedown", handlePointerDown, true);
            document.addEventListener("keydown", handleKey, true);
            return () => {
                document.removeEventListener("mousedown", handlePointerDown, true);
                document.removeEventListener("keydown", handleKey, true);
            };
        }, [isPopoverOpen, setPopoverOpen]);

        const closePopover = useCallback(() => setPopoverOpen(false), [setPopoverOpen]);

        const showsItems = !isLoadingSelectedItems && selectedItems.length > 0;
        const itemId = (index: number) => `${fieldId}-item-${index}`;
        const removeButton = (item: RelationItem, index: number) => <IconButton
            id={`${itemId(index)}-remove`}
            aria-label={t("remove")}
            aria-labelledby={`${itemId(index)}-remove ${itemId(index)}`}
            disabled={disabled}
            className={cls("shrink-0 w-auto !h-auto min-w-0 min-h-0 p-0 text-inherit dark:text-inherit",
                inspector && "opacity-50 hover:opacity-100 focus-visible:opacity-100")}
            onClick={(event) => {
                event.stopPropagation();
                handleRemoveItem(item);
            }}>
            <XIcon size={inspector ? 11 : iconSize.smallest}/>
        </IconButton>;

        const toggleOpen = useCallback(() => {
            if (disabled) return;
            setPopoverOpen(!isPopoverOpenRef.current);
        }, [disabled, setPopoverOpen]);

        // Pointing at a row that does not exist yet.
        //
        // Until now the only way out of that was to abandon the form, go to the
        // other collection, create the row, come back and start again — and on
        // a new record that meant losing everything typed so far. The side
        // panel already stacks (the selection dialog creates from inside itself
        // this way), so the picker can open a create form over the form it
        // belongs to and select what comes back.
        const canCreateTarget = allowCreate && canCreate(collection, dataPath);

        // A search that matched nothing is the name the person was looking for,
        // so it seeds the new row. Only when the title lands on a plain string
        // property: putting free text into an enum, a relation or a computed
        // property would be worse than not prefilling at all.
        const buildDefaultValues = useCallback((searchText: string): Record<string, unknown> | undefined => {
            const trimmed = searchText.trim();
            if (!trimmed) return undefined;
            const titleKey = getTitlePropertyKey(collection);
            if (!titleKey || titleKey.includes(".")) return undefined;
            const titleProperty = collection.properties?.[titleKey];
            // A property builder is a function, and it decides its own value.
            if (!titleProperty || typeof titleProperty === "function") return undefined;
            if (titleProperty.type !== "string" || titleProperty.enum) return undefined;
            return { [titleKey]: trimmed };
        }, [collection]);

        const handleCreateNew = useCallback(() => {
            const defaultValues = buildDefaultValues(searchString);
            closePopover();
            sidePanelController.open({
                path: dataPath,
                collection,
                // No URL. This panel is a detour inside the form you are
                // filling in, not somewhere you navigated to, and its address
                // would restore nothing anyway — a record that does not exist
                // yet has none.
                //
                // Pushing one made closing it a *pathname* change, which is
                // exactly what the unsaved-changes blocker watches
                // (`useUnsavedChangesDialog`). So saving the new row raced the
                // panel clearing its own dirty flag, and often enough lost:
                // "There are unsaved changes" over a record that had just been
                // saved, with the URL stranded on the target collection. Worst
                // of all in the case this feature exists for — the outer form
                // has content in it, which is the whole reason not to leave.
                updateUrl: false,
                // Saving is the whole point of the detour; the panel goes away
                // and the picker is left holding the row it made.
                closeOnSave: true,
                defaultValues,
                onSaved: ({ row, id }) => {
                    const entity = adminRowOfRow(row, id, dataPath, collection);
                    const item = entityToRelationItemRef.current(entity, new RowRelation(entity.id, dataPath));
                    const current = heldItemsRef.current;
                    const newSelected = multiple
                        ? [...current.filter(i => String(i.id) !== String(item.id)), item]
                        : [item];
                    select(newSelected, item);
                }
            });
        }, [buildDefaultValues, searchString, closePopover, sidePanelController, dataPath, collection, multiple, select]);

        // Text, not `EmptyValue`. That component draws a small grey rounded bar
        // with no text in it, which is the same shape the `Skeleton` component
        // uses while data is in flight — so a relation you simply had not filled
        // in was indistinguishable from one that was still loading, and an empty
        // Author or Tags field read as permanently stuck. It also left the trigger
        // button with no accessible name, since the bar contains no text at all.
        //
        // This says "not filled in" rather than "nothing to choose from": which of
        // those it is cannot be known here. The list is deliberately not fetched
        // until the picker is first opened (`enabled: listRequested`, guarded by
        // relation_cell_picker_gating.test.tsx, because a table renders one of
        // these per row), so before that `availableItems` is empty because nobody
        // asked, not because the target collection is. The genuine "nothing to
        // pick yet" state is reported inside the popover below, where the fetch
        // has actually happened.
        const resolvedPlaceholder = placeholder || emptyPlaceholder || emptyText;

        // Whatever dialog, side dialog or sheet we are inside offers as its
        // portal host, falling back to `document.body`. This is not cosmetic:
        // those are modal, and a modal locks scrolling everywhere outside its
        // own content — a list portaled to the body opens and then refuses to
        // scroll, because every wheel event over it is cancelled.
        const portalContainer = (contextPortalContainer ?? (typeof document !== "undefined" ? document.body : undefined)) ?? undefined;

        return (
            <>
                <PopoverPrimitive.Root open={isPopoverOpen} onOpenChange={handleRootOpenChange} modal={false}>
                    {triggerContent !== undefined
                        ? <PickerTrigger anchorRef={anchorRef}>
                            {/* Bare: the caller frames it. No box, no padding,
                                no height of its own — the node it passed,
                                exactly where it would be anyway. A `div`, not a
                                `button`: what it wraps can hold buttons of its
                                own (a record card's open button, at tall rows). */}
                            <div
                                ref={handleButtonRef}
                                role="button"
                                tabIndex={disabled ? -1 : 0}
                                aria-disabled={disabled || undefined}
                                aria-haspopup="listbox"
                                aria-expanded={isPopoverOpen}
                                data-relation-selector-trigger
                                onClick={toggleOpen}
                                // A record's title in the value opens that
                                // record, and the list has no business staying
                                // open over it.
                                onClickCapture={(event) => {
                                    const target = event.target;
                                    if (!(target instanceof Element) || !isPopoverOpenRef.current) return;
                                    const interactive = target.closest("a, button, [role=\"button\"]");
                                    if (interactive && interactive !== event.currentTarget) setPopoverOpen(false);
                                }}
                                onKeyDown={(event) => {
                                    if (event.key !== "Enter" && event.key !== " ") return;
                                    event.preventDefault();
                                    toggleOpen();
                                }}
                                className={cls("w-full select-none text-left text-sm relative flex items-center outline-none", className)}>
                                {triggerContent}
                            </div>
                        </PickerTrigger>
                        // The trigger lies under what the field shows, not
                        // around it: a button inside another button is out of
                        // reach of the keyboard and of a screen reader.
                        : <div
                            ref={boxRef}
                            onClick={(event) => {
                                // The trigger answers its own clicks.
                                if (event.target !== localTriggerRef.current) toggleOpen();
                            }}
                            className={cls(
                                inspector
                                    ? "group/rel min-h-[30px] py-0.5 px-2 -mx-2 rounded-md hover:bg-surface-hover"
                                    : {
                                        "min-h-[42px] py-1 px-2": size === "small",
                                        "min-h-[56px] py-2 px-4": size === "medium",
                                        "min-h-[48px] py-1 px-4": size === "large"
                                    },
                                // `rounded-lg` like every other field box —
                                // `rounded-md` made this the one control in a
                                // row with a different corner.
                                inspector ? "w-full select-none text-xs relative flex items-center" : "w-full select-none rounded-lg text-sm relative flex items-center",
                                "cursor-default",
                                invisible || inspector ? fieldBackgroundInvisibleMixin : fieldBackgroundMixin,
                                disabled ? fieldBackgroundDisabledMixin : (inspector ? "" : fieldBackgroundHoverMixin),
                                className
                            )}
                        >
                            <PickerTrigger anchorRef={anchorRef}>
                                <button
                                    ref={handleButtonRef}
                                    type="button"
                                    aria-haspopup="listbox"
                                    aria-expanded={isPopoverOpen}
                                    // Named by what the field shows, as the
                                    // text inside a button would name it.
                                    id={`${fieldId}-trigger`}
                                    aria-label={ariaLabel}
                                    aria-labelledby={[
                                        ...(ariaLabel ? [`${fieldId}-trigger`] : []),
                                        ...(showsItems ? selectedItems.map((_, index) => itemId(index)) : [`${fieldId}-empty`])
                                    ].join(" ")}
                                    aria-describedby={ariaDescribedBy}
                                    data-relation-selector-trigger
                                    disabled={disabled}
                                    onClick={toggleOpen}
                                    // Over the border too: the focus ring and
                                    // the list's width are the box's.
                                    className={cls("absolute rounded-[inherit]",
                                        invisible || inspector ? "inset-0" : "-inset-px",
                                        inspector && "focus-visible:outline-none focus-visible:bg-surface-active focus-visible:ring-1 focus-visible:ring-primary/50")}
                                />
                            </PickerTrigger>
                            <div className="relative flex justify-between items-center w-full min-w-0 gap-1">
                                {isLoadingSelectedItems ? (
                                    <div className="flex items-center gap-2">
                                        <CircularProgress size="smallest"/>
                                        <span id={`${fieldId}-empty`} className="text-sm text-text-secondary dark:text-text-secondary-dark">{loadingText}</span>
                                    </div>
                                ) : selectedItems.length > 0 ? (
                                    <div
                                        className={cls(
                                            "flex flex-wrap items-center text-start flex-1 min-w-0",
                                            inspector ? "gap-1" : "gap-1.5 mr-2"
                                        )}>
                                        {selectedItems.map((item, index) => {
                                            if (!useChips || !multiple) {
                                                if (inspector) {
                                                    const imgKey = item.data ? getRowImagePreviewPropertyKey(collection) : undefined;
                                                    const imgProp = imgKey ? collection.properties[imgKey] : undefined;
                                                    const ofProp = imgProp && "of" in imgProp ? imgProp.of : undefined;
                                                    const usedImgProp = ofProp ? (Array.isArray(ofProp) ? ofProp[0] : ofProp) : imgProp;
                                                    const rawImgVal = imgKey && item.data ? getValueInPath(item.data.values, imgKey) : undefined;
                                                    const usedImgVal = imgProp && "of" in imgProp
                                                        ? (Array.isArray(rawImgVal) && rawImgVal.length > 0 ? rawImgVal[0] : undefined)
                                                        : rawImgVal;
                                                    return (
                                                        <div key={String(item.id)}
                                                            id={itemId(index)}
                                                            className="flex flex-row items-center gap-2 min-w-0 truncate">
                                                            {usedImgProp && usedImgVal ? (
                                                                <div className="w-5 h-5 rounded-md overflow-hidden shrink-0 flex items-center justify-center">
                                                                    <PropertyPreview
                                                                        property={usedImgProp}
                                                                        propertyKey={imgKey as string}
                                                                        size="small"
                                                                        value={usedImgVal}
                                                                    />
                                                                </div>
                                                            ) : null}
                                                            <span className="text-xs font-medium text-text-primary dark:text-text-primary-dark truncate">
                                                                {item.label}
                                                            </span>
                                                        </div>
                                                    );
                                                }
                                                return (
                                                    <div key={String(item.id)}
                                                        id={itemId(index)}
                                                        className="flex flex-row items-center gap-1.5 min-w-0 truncate">
                                                        {item.data ? (
                                                            <EntityPreviewBindingData
                                                                size={"medium"}
                                                                entity={item.data}
                                                                includeRowLink={false}
                                                                includeId={false}
                                                                onSidePanelClick={closePopover}
                                                            />
                                                        ) : (
                                                            <span className="text-sm truncate">{item.label}</span>
                                                        )}
                                                    </div>
                                                );
                                            }
                                            if (inspector) {
                                                return (
                                                    <Chip
                                                        size="smallest"
                                                        key={String(item.id)}
                                                        className="max-w-full text-text-primary dark:text-text-primary-dark"
                                                    >
                                                        <span id={itemId(index)} className="truncate">{item.label}</span>
                                                        {removeButton(item, index)}
                                                    </Chip>
                                                );
                                            }
                                            return (
                                                <Chip
                                                    size={"small"}
                                                    key={String(item.id)}
                                                    className={cls("flex flex-row items-center gap-1 truncate")}
                                                >
                                                    <span id={itemId(index)} className="contents">
                                                        {item.data ? (
                                                            <EntityPreviewBindingData size={"smallest"} entity={item.data}
                                                                includeRowLink={false}
                                                                includeId={false}/>
                                                        ) : (
                                                            <span className="text-sm truncate">{item.label}</span>
                                                        )}
                                                    </span>
                                                    {removeButton(item, index)}
                                                </Chip>
                                            );
                                        })}
                                    </div>
                                ) :
                                    (
                                        <span id={`${fieldId}-empty`} className={cls(inspector ? "text-xs" : "text-sm", "text-text-secondary dark:text-text-secondary-dark")}>
                                            {resolvedPlaceholder}
                                        </span>
                                    )}

                                <div className="flex items-center gap-0.5 flex-shrink-0">
                                    {!multiple && selectedItems.length === 1 && selectedItems[0]?.data && (
                                        <Tooltip title={t("relation_open_record", { label: selectedItems[0].label })}>
                                            <IconButton aria-label={t("relation_open_record", { label: selectedItems[0].label })}
                                                size={"smallest"}
                                                className={inspector ? "opacity-0 group-hover/rel:opacity-60 group-focus-within/rel:opacity-60 [@media(hover:none)]:opacity-60 hover:!opacity-100 transition-opacity" : "opacity-60 hover:opacity-100"}
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    e.preventDefault();
                                                    const entity = selectedItems[0].data!;
                                                    setPopoverOpen(false);
                                                    sidePanelController.open({
                                                        id: entity.id,
                                                        path: entity.path,
                                                        collection,
                                                        updateUrl: true
                                                    });
                                                }}>
                                                <ArrowRightToLineIcon size={inspector ? 13 : iconSize.small}/>
                                            </IconButton>
                                        </Tooltip>
                                    )}
                                    <ChevronDownIcon
                                        size={inspector ? 14 : (size === "small" ? iconSize.small : iconSize.medium)}
                                        className={cls(
                                            "transition shrink-0",
                                            inspector && "text-text-disabled dark:text-text-disabled-dark",
                                            isPopoverOpen ? "rotate-180" : ""
                                        )}
                                    />
                                </div>
                            </div>
                        </div>}
                    <PopoverPrimitive.Portal container={portalContainer}>
                        <PopoverPrimitive.Content
                            ref={contentRef}
                            data-relation-selector-content
                            className={cls("z-50 flex flex-col overflow-hidden border bg-surface-card rounded-lg min-w-72", defaultBorderMixin)}
                            align="start"
                            sideOffset={8}
                            side="bottom"
                            avoidCollisions={true}
                            collisionPadding={16}
                            // Allow default auto focus (we manually refocus anyway)
                            onOpenAutoFocus={(_e) => { /* leave default or custom manual focus */
                            }}
                            onCloseAutoFocus={(e) => {
                                e.preventDefault();
                                // Closed from the list, the focus went with it.
                                // Closed by a press elsewhere, it is where the
                                // press put it.
                                if (document.activeElement === document.body) localTriggerRef.current?.focus();
                            }}
                            // Capped to the room Radix measured on the side it opened
                            // towards, so a field low on the page (which flips the popover
                            // above it) can't push the search box off the top of the screen.
                            style={{
                                width: "var(--radix-popover-trigger-width)",
                                maxHeight: "var(--radix-popover-content-available-height)"
                            }}
                        >
                            <CommandPrimitive shouldFilter={false} className="flex flex-col min-h-0">
                                <div className="flex flex-row items-center">
                                    <div className="relative flex-1">
                                        <SearchIcon
                                            className="absolute left-3 top-1/2 transform -translate-y-1/2 text-text-secondary dark:text-text-secondary-dark"
                                            size={iconSize.smallest}/>
                                        <CommandPrimitive.Input
                                            ref={searchInputRef}
                                            className={cls(
                                                focusedDisabled,
                                                "bg-transparent outline-hidden flex-1 h-full w-full pl-9 pr-3 py-2.5 text-[13px] text-text-primary dark:text-text-primary-dark placeholder:text-text-secondary dark:placeholder:text-text-secondary-dark"
                                            )}
                                            placeholder={searchPlaceholder}
                                            value={searchString}
                                            onValueChange={handleSearchChange}
                                        />
                                    </div>
                                    {isLoading && (
                                        <div className="flex items-center justify-center px-3">
                                            <CircularProgress size="smallest"/>
                                        </div>
                                    )}
                                    {selectedItems.length > 0 && (
                                        <button
                                            type="button"
                                            onClick={() => {
                                                handleClear();
                                                searchInputRef.current?.focus();
                                            }}
                                            className="text-xs font-medium justify-center cursor-pointer py-2.5 px-3 rounded-lg text-text-secondary dark:text-text-secondary-dark hover:text-text-primary dark:hover:text-text-primary-dark"
                                        >
                                            {t("clear")}
                                        </button>
                                    )}
                                </div>
                                <Separator orientation="horizontal" className="my-0"/>
                                {/* Above the scrolling list: after a search or a
                                    next page that failed, the options of the read
                                    before it are still listed below. */}
                                {!isLoading && listError && (
                                    <div role="alert"
                                        className="px-4 py-3 text-center text-text-secondary dark:text-text-secondary-dark">
                                        {t("error_loading_data_message", { message: listError.message })}
                                    </div>
                                )}
                                <CommandPrimitive.List
                                    ref={scrollContainerRef}
                                    className="min-h-0"
                                    style={{
                                        maxHeight: "40vh",
                                        overflowY: "auto"
                                    }}
                                >
                                    {isLoading && availableItems.length === 0 && (
                                        <div className="flex items-center justify-center py-6">
                                            <CircularProgress size="small"/>
                                            <span
                                                className="ml-2 text-sm text-text-secondary dark:text-text-secondary-dark">{loadingText}</span>
                                        </div>
                                    )}
                                    {/* Two different nothings, which used to share one
                                        message ("No relations found.") even though the
                                        fix for each is the opposite: clear the search, or
                                        go and create the first row. With the fetch done,
                                        the search string is what tells them apart. */}
                                    {!isLoading && availableItems.length === 0 && !listError && (
                                        <CommandPrimitive.Empty
                                            className="px-4 py-6 text-center text-text-secondary dark:text-text-secondary-dark">
                                            {searchString
                                                ? noResultsText
                                                : (emptyCollectionText ?? (collection.name ? t("no_named_yet", { name: collection.name }) : t("no_entries_yet")))}
                                        </CommandPrimitive.Empty>
                                    )}
                                    <CommandPrimitive.Group className="p-1">
                                        {(() => {
                                            // Sort items so that initially-selected (pinned) items appear first.
                                            // We use the entity taken when the popover opened so items don't
                                            // jump around as the user checks/unchecks.
                                            const pinned = pinnedIdsRef.current;
                                            const sortedItems = pinned && pinned.size > 0
                                                ? [...availableItems].sort((a, b) => {
                                                    const aP = pinned.has(String(a.id)) ? 0 : 1;
                                                    const bP = pinned.has(String(b.id)) ? 0 : 1;
                                                    return aP - bP;
                                                })
                                                : availableItems;
                                            return sortedItems;
                                        })().map((item) => {
                                            const isSelected = heldItems.some(v => String(v.id) === String(item.id));
                                            return (
                                                <CommandPrimitive.Item
                                                    key={String(item.id)}
                                                    value={String(item.id)}
                                                    onMouseDown={(e) => {
                                                        e.preventDefault();
                                                        e.stopPropagation();
                                                    }}
                                                    onSelect={() => onItemClick(item)}
                                                    className={cls(
                                                        "group/opt flex flex-row items-center gap-2.5 my-0.5 px-2 py-1.5 rounded-md cursor-pointer ring-offset-transparent",
                                                        !multiple && isSelected && "bg-surface-active",
                                                        "hover:bg-surface-hover aria-selected:outline-hidden aria-selected:bg-surface-active"
                                                    )}
                                                >
                                                    {multiple && (<InnerCheckBox checked={isSelected}/>)}
                                                    {multiple ? (
                                                        <div className="flex flex-row items-center justify-between gap-2 min-w-0 w-full">
                                                            <span className="text-[13px] font-medium text-text-primary dark:text-text-primary-dark truncate">
                                                                {item.label}
                                                            </span>
                                                            {item.data && (
                                                                <Tooltip title={t("relation_open_record", { label: item.label })}>
                                                                    <IconButton
                                                                        aria-label={t("relation_open_record", { label: item.label })}
                                                                        component="div"
                                                                        size="smallest"
                                                                        className="opacity-0 group-hover/opt:opacity-60 group-aria-selected/opt:opacity-60 [@media(hover:none)]:opacity-60 hover:!opacity-100 transition-opacity shrink-0"
                                                                        onClick={(e) => {
                                                                            e.stopPropagation();
                                                                            e.preventDefault();
                                                                            setPopoverOpen(false);
                                                                            sidePanelController.open({
                                                                                id: item.data!.id,
                                                                                path: item.data!.path,
                                                                                collection,
                                                                                updateUrl: true
                                                                            });
                                                                        }}
                                                                    >
                                                                        <ArrowRightToLineIcon size={13}/>
                                                                    </IconButton>
                                                                </Tooltip>
                                                            )}
                                                        </div>
                                                    ) : item.data ? (
                                                        <div
                                                            className="flex flex-row items-center gap-2 min-w-0 w-full">
                                                            <EntityPreviewBindingData
                                                                size={"small"}
                                                                entity={item.data}
                                                                includeId={false}
                                                                includeRowLink={false}
                                                            />
                                                        </div>
                                                    ) : (
                                                        <div className="min-w-0">
                                                            <div
                                                                className="text-[13px] font-medium text-text-primary dark:text-text-primary-dark truncate">{item.label}</div>
                                                            {item.description && (
                                                                <div
                                                                    className="text-xs text-text-secondary dark:text-text-secondary-dark truncate">{item.description}</div>
                                                            )}
                                                        </div>
                                                    )}
                                                </CommandPrimitive.Item>
                                            );
                                        })}
                                        {availableItems.length > 0 && hasMore && (
                                            <div ref={sentinelCallbackRef} className="h-1 w-full"
                                                style={{ visibility: "hidden" }}/>
                                        )}
                                        {isLoading && availableItems.length > 0 && (
                                            <div className="flex items-center justify-center py-4">
                                                <CircularProgress size="smallest"/>
                                                <span
                                                    className="ml-2 text-xs text-text-secondary dark:text-text-secondary-dark">{loadingText}</span>
                                            </div>
                                        )}
                                    </CommandPrimitive.Group>
                                </CommandPrimitive.List>
                                {canCreateTarget && <>
                                    <Separator orientation="horizontal" className="my-0"/>
                                    {/* Outside the scrolling list on purpose: it
                                        is most wanted exactly when the list is
                                        long and nothing in it matched. */}
                                    <button
                                        type="button"
                                        data-relation-selector-create
                                        onMouseDown={(e) => {
                                            e.preventDefault();
                                            e.stopPropagation();
                                        }}
                                        onClick={handleCreateNew}
                                        className={cls(
                                            "w-full flex flex-row items-center gap-2 px-3 py-2 text-[13px] text-left",
                                            "text-text-secondary dark:text-text-secondary-dark hover:text-text-primary dark:hover:text-text-primary-dark hover:bg-surface-hover"
                                        )}>
                                        <PlusIcon size={iconSize.smallest}/>
                                        <span className="truncate">
                                            {searchString.trim()
                                                ? t("add_named", { name: searchString.trim() })
                                                : t("add_specific", { name: collection.singularName ?? collection.name })}
                                        </span>
                                    </button>
                                </>}
                            </CommandPrimitive>
                        </PopoverPrimitive.Content>
                    </PopoverPrimitive.Portal>
                </PopoverPrimitive.Root>
            </>
        );
    }
);

RelationSelector.displayName = "RelationSelector";

function InnerCheckBox({ checked }: { checked: boolean }) {
    return (
        <div
            className={cls(
                "border relative transition-colors ease-in-out duration-150 w-4 h-4 rounded-xs flex items-center justify-center shrink-0",
                checked ? "bg-primary text-on-primary border-transparent" : "bg-surface-card border-hairline-strong"
            )}
        >
            {checked && <CheckIcon size={12} className="absolute"/>}
        </div>
    );
}
