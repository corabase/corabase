import { hasRowId } from "../util/identity";
import { joinDataPath } from "@corabase/common";
import type { RowCustomViewParams, AdminCollection } from "@corabase/cms-types";
import type { FormContext } from "../types/fields";
import type { PluginFormActionProps } from "@corabase/cms-types";
import React, { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RowStatus } from "@corabase/types";
import { Property, AdminRow } from "@corabase/cms-types";
import { PluginProviderStack, useSlotComponent, CollectionScopeProvider, getAdminRowChildViews } from "@corabase/app";

import { CollectionViewBinding } from "./CollectionViewBinding/CollectionViewBinding";
import { EntityViewBody, useReadOnlyFormContext } from "./EntityViewBody";
import { EntityIdentityBar } from "./EntityIdentityBar";
import { SplitListCloseButton } from "./CollectionViewBinding/SplitListCloseButton";
import { SplitListShowButton } from "./CollectionViewBinding/SplitListShowButton";
import { EntityInspector, InspectorTab } from "./EntityInspector";
import { EntityFormSkeleton } from "../form/components/EntityFormSkeleton";
import { CircularProgressCenter, iconSize } from "@corabase/ui";
import {
    Alert,
    Button,
    CenteredView,
    cls,
    CodeIcon,
    defaultBorderMixin,
    HistoryIcon,
    IconButton,
    Maximize2Icon,
    PencilIcon,
    Tab,
    Tabs,
    Tooltip,
    Typography
} from "@corabase/ui";
import { ErrorBoundary } from "@corabase/ui";
import { ErrorView, usePermissions, useTranslation, getIcon } from "@corabase/app";

import { removeInitialAndTrailingSlashes, resolveDefaultSelectedView } from "@corabase/app";
import { withListState } from "../util/view_mode";
import { resolvedSelectedEntityView } from "../util/resolutions";
import { rowOfAdminRow } from "@corabase/app";
import {
    useCustomizationController,
    useFetch,
    useCorabaseContext,
    useLargeLayout,
    useSlot
} from "@corabase/app";
import { useUrlController } from "../hooks/navigation/contexts/UrlContext";
import { useCollectionRegistryController } from "../hooks/navigation/contexts/CollectionRegistryContext";
import { useNavigate } from "react-router";
import { useEntityDisplayTitle } from "../hooks/useEntityDisplayTitle";
import { useAdminContext } from "../hooks/useAdminContext";
import { useLeaveRecord, useRecordActions } from "../hooks/useRecordActions";


import {
    MAIN_TAB_VALUE,
    JSON_TAB_VALUE,
    HISTORY_TAB_VALUE,
    ENTITY_VIEW_TAB_BAR_CLASS,
    ENTITY_VIEW_TAB_CLASS,
    ENTITY_VIEW_TAB_LABEL_CLASS,
    tabOfSelectedView
} from "../util/view_constants";
import { readRenamedProps, withOldNames, type OrOldNames, type GivenSlotProps } from "@corabase/cms-types";
import { ROW_ID, RECORD_ADDRESS } from "../util/old_names";
import { renderBuilder } from "../util/render_builder";
import { keepsHistory } from "../util/keeps_history";

export type BarActionsParams = {
    values: object,
    status: RowStatus,
    path: string,
    rowId?: string | number;
    /** @deprecated Use `rowId` instead. */
    entityId?: string | number;
    /** Always false here — this view reads a record, it does not edit one. */
    dirty: boolean;
};

export type OnTabChangeParams<M extends Record<string, unknown>> = {
    path: string;
    rowId?: string | number;
    /** @deprecated Use `rowId` instead. */
    entityId?: string | number;
    selectedTab?: string;
    collection: AdminCollection<M>;
};

export interface DetailViewBindingProps<M extends Record<string, unknown> = Record<string, unknown>> {
    path: string;
    collection: AdminCollection<M>;
    rowId: string | number;
    /** @deprecated Use `rowId` instead. */
    entityId?: string | number;
    selectedTab?: string;
    parentCollectionSlugs: string[];
    parentRowIds: string[];
    /** @deprecated Use `parentRowIds` instead. */
    parentEntityIds?: string[];
    onTabChange?: (props: OnTabChangeParams<M>) => void;
    onEditClick?: () => void;
    /**
     * Dismiss this record — the ✕ at the identity bar's trailing edge.
     *
     * Set by the layouts that own the record's place on screen but are not side
     * dialogs: the split, where dismissing is navigating back to the collection.
     */
    onCloseRequest?: () => void;
    layout?: "side_panel" | "full_screen" | "split" | "dialog";
    barActions?: (params: BarActionsParams) => React.ReactNode;
    /**
     * Controls the owning panel puts at the identity bar's leading edge, ahead
     * of the breadcrumb — the side panel's close button.
     */
    barActionsStart?: React.ReactNode;
    /**
     * Full screen only: bring the list back beside this record. Set when the
     * record was opened out of a split collection, so folding the list away is
     * reversible; it takes the place of the back arrow when present.
     */
    onShowList?: () => void;
}

export function DetailViewBinding<M extends Record<string, unknown>>(given: OrOldNames<DetailViewBindingProps<M>, typeof RECORD_ADDRESS>) {
    const {
        rowId: entityId,
        ...props
    } = readRenamedProps<DetailViewBindingProps<M>>("DetailViewBinding", given, RECORD_ADDRESS);

    const { t } = useTranslation();

    const {
        entity,
        dataLoading,
        dataLoadingError
    } = useFetch<M>({
        path: props.path,
        entityId: entityId,
        collection: props.collection,
        // The relation fields' values, read with the record (see `useFetch`).
        relations: true,
        useCache: false
    });

    if (!dataLoading && dataLoadingError) {
        return <CenteredView>
            <ErrorView error={dataLoadingError} />
        </CenteredView>;
    }

    if (!dataLoading && !entity) {
        return <CenteredView>
            <Typography variant="label">{t("entity_not_found")}</Typography>
        </CenteredView>;
    }

    const content = (
        <DetailViewBindingInner<M>
            {...props}
            rowId={entityId}
            entity={entity}
            dataLoading={dataLoading}
        />
    );

    return (
        <CollectionScopeProvider collection={props.collection}>
            {content}
        </CollectionScopeProvider>
    );
}

function DetailViewBindingInner<M extends Record<string, unknown>>({
    path,
    rowId: entityId,
    selectedTab: selectedTabProp,
    collection,
    parentCollectionSlugs,
    parentRowIds,
    onTabChange,
    onEditClick,
    onCloseRequest,
    entity,
    dataLoading,
    layout = "full_screen",
    barActions,
    barActionsStart,
    onShowList
}: DetailViewBindingProps<M> & {
    entity?: AdminRow<M>,
    dataLoading: boolean,
}) {
    const ResolvedCollectionView = useSlotComponent("collection.view", CollectionViewBinding);
    const { t } = useTranslation();
    const context = useCorabaseContext();
    const urlController = useUrlController();
    const navigate = useNavigate();
    const customizationController = useCustomizationController();
    const plugins = customizationController.plugins;
    const collectionRegistryController = useCollectionRegistryController();
    const { canEdit: canEditHook } = usePermissions();

    const canEdit = useMemo(() => {
        return entity ? canEditHook(collection, path, entity.values) : false;
    }, [canEditHook, entity, collection, path]);

    const [usedEntity, setUsedEntity] = useState<AdminRow<M> | undefined>(entity);
    useEffect(() => {
        if (entity) setUsedEntity(entity);
    }, [entity]);
    // The record as the entity views and the actions are handed it.
    const usedRow = usedEntity ? rowOfAdminRow(usedEntity, collection) : undefined;

    const defaultSelectedView = useMemo(() => resolveDefaultSelectedView(
        collection.defaultSelectedView,
        { status: "existing", id: entityId }
    ), [collection, entityId]);

    // Track whether the user has explicitly clicked a tab in this component
    // instance. See EditViewBindingInner for full explanation.
    const userHasChangedTab = useRef(false);

    const [selectedTab, setSelectedTab] = useState<string>(() => {
        const val = tabOfSelectedView(selectedTabProp ?? defaultSelectedView) ?? MAIN_TAB_VALUE;
        return val === "edit" ? MAIN_TAB_VALUE : val;
    });
    useEffect(() => {
        const val = tabOfSelectedView(userHasChangedTab.current
            ? selectedTabProp
            : (selectedTabProp ?? defaultSelectedView)) ?? MAIN_TAB_VALUE;
        const target = val === "edit" ? MAIN_TAB_VALUE : val;
        if (target !== selectedTab) {
            setSelectedTab(target);
        }
    }, [selectedTabProp, defaultSelectedView]);

    // `hideFromRowViews`, not `hideFromNavigation`: the latter governs the
    // drawer. Filtering tabs on it defeated the introspection generator, which
    // sets `hideFromNavigation` on owned-child tables precisely *because* "every
    // inbound foreign key renders as a tab on the parent" — so the rows it
    // deliberately kept out of the drawer became reachable from nowhere.
    const childViews = getAdminRowChildViews(collection).filter(v => !v.collection.hideFromRowViews);
    const subcollections = childViews.map(v => v.collection);
    const subcollectionsCount = subcollections?.length ?? 0;
    const customViews = collection.rowViews ?? [];
    const customViewsCount = customViews?.length ?? 0;
    const includeJsonView = collection.includeJsonView === undefined ? true : collection.includeJsonView;
    const includeHistoryView = keepsHistory(collection);
    // Same split as the edit view: the strip is for destinations, the inspector
    // for the developer tools that used to sit in front of them.
    const hasAdditionalViews = customViewsCount > 0 || subcollectionsCount > 0;

    const [inspectorTab, setInspectorTab] = useState<InspectorTab | null>(null);

    const legacyInspectorTab: InspectorTab | undefined = selectedTab === JSON_TAB_VALUE
        ? "json"
        : selectedTab === HISTORY_TAB_VALUE ? "history" : undefined;
    useEffect(() => {
        if (legacyInspectorTab) setInspectorTab(legacyInspectorTab);
    }, [legacyInspectorTab]);

    const {
        resolvedEntityViews
    } = resolvedSelectedEntityView(customViews, customizationController, undefined, canEdit);

    const validTabValues = useMemo(() => {
        const set = new Set<string>([
            MAIN_TAB_VALUE,
            ...resolvedEntityViews.map(v => v.key),
            ...subcollections.map(s => s.slug)
        ]);
        return set;
    }, [resolvedEntityViews, subcollections]);

    const activeTab = validTabValues.has(selectedTab) ? selectedTab : MAIN_TAB_VALUE;

    const {
        selectedEntityView
    } = resolvedSelectedEntityView(customViews, customizationController, activeTab, canEdit);

    const mainViewVisible = activeTab === MAIN_TAB_VALUE;

    // Track which custom view tabs have been visited
    const mountedTabsRef = useRef<Set<string>>(new Set());
    if (activeTab) {
        mountedTabsRef.current.add(activeTab);
    }

    // Read-only form context for custom entity views
    const readOnlyFormContext = useReadOnlyFormContext<M>({
        entityId,
        entity: usedEntity,
        collection,
        path,
        openRowMode: layout
    });

    // Plugin slots
    const formActionTopProps: GivenSlotProps<"form.actions.top"> = useMemo(() => ({
        id: entityId,
        parentCollectionSlugs,
        parentRowIds,
        path,
        status: "existing",
        collection: collection!,
        context,
        formContext: readOnlyFormContext as FormContext<Record<string, unknown>> | undefined,
        openRowMode: layout,
        disabled: true
    }), [entityId, parentCollectionSlugs, parentRowIds, path, collection, context, readOnlyFormContext, layout]);
    const pluginActionsTop = useSlot("form.actions.top", formActionTopProps);

    // The record's own actions, as on the edit view: a read-only record is
    // still one you can recalculate, resend or delete. There is no form here,
    // so they are called without a `formContext`.
    const adminContext = useAdminContext();
    const leaveRecord = useLeaveRecord({ layout, path, onCloseRequest });
    const recordActionClickProps = useMemo(() => usedEntity
        ? {
            view: "form" as const,
            row: usedRow,
            id: String(usedEntity.id),
            path,
            collection: collection as AdminCollection,
            context,
            sidePanelController: adminContext.sidePanelController,
            openRowMode: layout,
            navigateBack: leaveRecord
        }
        : undefined, [usedEntity, usedRow, path, collection, context, adminContext.sidePanelController, layout, leaveRecord]);
    const recordActions = useRecordActions({
        collection,
        path,
        entity: usedEntity,
        clickProps: recordActionClickProps
    });

    // The heading, resolved the one way — this used to be a copy of
    // `useEntityDisplayTitle`'s body, and the two had already drifted.
    const title = useEntityDisplayTitle({
        collection,
        entity: usedEntity,
        status: "existing"
    });

    // Non-action custom views
    const nonActionCustomViews = useMemo(() =>
        resolvedEntityViews.filter(e => !e.includeActions),
        [resolvedEntityViews]
    );

    const customViewsView = customViews && nonActionCustomViews
        .map((customView) => {
            if (!customView) return null;
            const Builder = customView.Builder;
            if (!Builder) return null;
            if (!hasRowId(entityId)) return null;

            const isActive = activeTab === customView.key;
            const hasBeenMounted = mountedTabsRef.current.has(customView.key);
            if (!isActive && !hasBeenMounted) return null;

            return <div
                className={cls(defaultBorderMixin,
                    "relative flex-1 w-full h-full overflow-auto",
                    { "hidden": !isActive }
                )}
                key={`custom_view_${customView.key}`}
                role="tabpanel">
                <ErrorBoundary>
                    <Suspense fallback={<CircularProgressCenter />}>
                        {readOnlyFormContext && renderBuilder(Builder, {
                            collection,
                            parentCollectionSlugs,
                            parentRowIds,
                            row: usedRow,
                            id: usedEntity ? String(usedEntity.id) : undefined,
                            modifiedValues: usedEntity?.values,
                            formContext: readOnlyFormContext as FormContext<Record<string, unknown>>
                        })}
                    </Suspense>
                </ErrorBoundary>
            </div>;
        }).filter(Boolean);

    const globalLoading = dataLoading && !usedEntity;

    // Subcollection views
    const subCollectionsViews = childViews && childViews.map(({ collection: subcollection }) => {
        const subcollectionId = subcollection.slug;
        // By slug, like the path it extends: the data layer hands the driver
        // the stored path, `path` included, for the whole of it at once.
        const newFullPath = usedEntity ? `${path}/${joinDataPath([usedEntity.id])}/${removeInitialAndTrailingSlashes(subcollection.slug)}` : undefined;

        if (activeTab !== subcollectionId) return null;
        return (
            <div
                className={"relative flex-1 h-full overflow-auto w-full"}
                key={`subcol_${subcollectionId}`}
                role="tabpanel">
                {globalLoading && <CircularProgressCenter />}
                {!globalLoading &&
                    (usedEntity && newFullPath
                        ? <ResolvedCollectionView
                            path={newFullPath}
                            parentCollectionSlugs={[...parentCollectionSlugs, collection.slug]}
                            parentRowIds={[...parentRowIds, String(usedEntity?.id)]}
                            updateUrl={false}
                            {...subcollection}
                            openRowMode={layout} />
                        : <div className="flex items-center justify-center w-full h-full p-3">
                            <Typography variant={"label"}>
                                {/* No `?? "…"` here: `t` returns the key itself
                                    when it cannot find one, never null, so the
                                    fallback never ran and this rendered the raw
                                    `save_entity_before_subcollections`. The key
                                    exists now, in all seven locales. */}
                                {t("save_entity_before_subcollections")}
                            </Typography>
                        </div>)
                }
            </div>
        );
    }).filter(Boolean);

    const onSideTabClick = useCallback((value: string) => {
        userHasChangedTab.current = true;
        setSelectedTab(value);
        onTabChange?.(withOldNames("onTabChange", {
            path,
            rowId: entityId,
            selectedTab: value === MAIN_TAB_VALUE ? undefined : value,
            collection
        }, ROW_ID));
    }, [onTabChange, path, entityId, collection]);

    // The record's body, drawn where `RowDetail` draws it.
    const propertyDetailView = () => usedEntity
        ? <EntityViewBody<M>
            entity={usedEntity}
            collection={collection}
            path={path}
            formContext={readOnlyFormContext}
            openRowMode={layout}
            parentCollectionSlugs={parentCollectionSlugs}
            parentRowIds={parentRowIds}
        />
        : null;

    // Tabs
    const subcollectionTabs = subcollections && subcollections.map((subcollection) => {
        const icon = getIcon(subcollection.icon, undefined, undefined, "smallest");
        return (
            <Tab
                className={cls(ENTITY_VIEW_TAB_CLASS, ENTITY_VIEW_TAB_LABEL_CLASS)}
                value={subcollection.slug}
                key={`entity_detail_collection_tab_${subcollection.name}`}>
                <span className="flex items-center gap-1.5">
                    {icon}
                    {subcollection.name}
                </span>
            </Tab>
        );
    });

    const customViewTabsStart = resolvedEntityViews.filter(view => view.position === "start")
        .map((view) => {
            const icon = getIcon(view.icon, undefined, undefined, "smallest");
            return (
                <Tab
                    className={cls(ENTITY_VIEW_TAB_CLASS, !view.tabComponent && ENTITY_VIEW_TAB_LABEL_CLASS)}
                    value={view.key}
                    key={`entity_detail_collection_tab_${view.name}`}>
                    {view.tabComponent ?? (
                        <span className="flex items-center gap-1.5">
                            {icon}
                            {view.name}
                        </span>
                    )}
                </Tab>
            );
        });
    const customViewTabsEnd = resolvedEntityViews.filter(view => !view.position || view.position === "end")
        .map((view) => {
            const icon = getIcon(view.icon, undefined, undefined, "smallest");
            return (
                <Tab
                    className={cls(ENTITY_VIEW_TAB_CLASS, !view.tabComponent && ENTITY_VIEW_TAB_LABEL_CLASS)}
                    value={view.key}
                    key={`entity_detail_collection_tab_${view.name}`}>
                    {view.tabComponent ?? (
                        <span className="flex items-center gap-1.5">
                            {icon}
                            {view.name}
                        </span>
                    )}
                </Tab>
            );
        });

    // The breadcrumb's destination, and the back arrow's when it renders. Both
    // keep the list's whole URL state: a collection reached from one of its own
    // records must come back as the user left it — the same view mode, search,
    // filters and sort.
    const collectionUrl = withListState(urlController.buildUrlCollectionPath(path));

    // Full screen is the one layout with no way out of its own: a side panel and a
    // dialog can be dismissed, and a split keeps the list beside it, but opening an
    // entity full screen replaces the collection entirely and left browser Back as
    // the only route back to it — which is not an affordance the page shows, and is
    // wrong anyway once the user has moved between tabs inside the entity.
    //
    // Unless the list can be unfolded back beside the record: that chevron
    // leads to the same collection while keeping the record open, so it stands
    // alone rather than beside an arrow going almost the same place.
    //
    // It goes to the bar's leading edge — where a back control reads as back,
    // and where the edit view has always put the same arrow — rather than to
    // the trailing edge among the record's own actions.
    const backToCollection = layout === "full_screen" && !onShowList
        ? () => navigate(collectionUrl)
        : undefined;

    const fullScreenButton = !barActions && // Not in split: the list panel beside it carries the close control,
    // and an expand button there competes with it.
    (layout === "side_panel" || layout === "dialog") && hasRowId(entityId) ? (
        <Tooltip title={t("open_full_screen")}>
            <IconButton aria-label={t("open_full_screen")}
                size="small"
                onClick={() => {
                    const entityUrl = urlController.buildUrlCollectionPath(`${path}/${joinDataPath([entityId])}`);
                    navigate(`${entityUrl}#full`);
                }}
            >
                <Maximize2Icon size={iconSize.smallest} />
            </IconButton>
        </Tooltip>
    ) : null;

    // Edit button — only rendered when the user has edit permissions
    const editButton = canEdit && onEditClick ? (
        <Button
            variant="filled"
            color="primary"
            size="small"
            startIcon={<PencilIcon size={iconSize.smallest} />}
            onClick={onEditClick}>
            {t("edit_entity")}
        </Button>
    ) : null;

    // Main content view. The title, the `path/id` chip and the empty band under
    // them have moved into the identity bar, and the `w-80 2xl:w-96` rail that
    // held a single Edit button is gone — the bar holds it now.
    //
    // The scroll now lives on the record's own column rather than on this row,
    // so the metadata rail beside it stays put while the record scrolls — the
    // same arrangement the form uses.
    const mainView = <div
        className={cls(
            "flex-1 flex flex-row w-full min-h-0",
            !mainViewVisible ? "hidden" : ""
        )}>
        {propertyDetailView()}
    </div>;

    let result = <div className="relative flex flex-col h-full w-full bg-surface-card">

        <EntityIdentityBar
            collection={collection as AdminCollection}
            collectionUrl={layout === "full_screen" || layout === "split" ? collectionUrl : undefined}
            title={title}
            entityId={entityId}
            status={"existing"}
            dirty={false}
            saving={false}
            onBack={backToCollection}
            onClose={onCloseRequest}
            onInspect={includeJsonView ? () => setInspectorTab("json") : undefined}
            onViewHistory={includeHistoryView ? () => setInspectorTab("history") : undefined}
            externalLink={usedEntity
                ? customizationController?.entityLinkBuilder?.({
                    row: rowOfAdminRow(usedEntity, collection),
                    id: String(usedEntity.id),
                    path: usedEntity.path
                })
                : undefined}
            recordActions={recordActions}
            // Where Save stands on the edit view: after the record's own
            // buttons, ahead of the menu.
            primaryAction={editButton}
            leading={<>
                {barActionsStart}
                {/* Split view: closing the list is opening this record
                    full screen, and the control for it belongs at this
                    bar's leading edge. Full screen carries its mirror. */}
                {layout === "split" && <SplitListCloseButton/>}
                {layout === "full_screen" && onShowList && <SplitListShowButton onClick={onShowList}/>}
            </>}
            trailing={<>
                {pluginActionsTop}
                {fullScreenButton}
                {barActions?.(withOldNames("barActions", {
                    path,
                    rowId: entityId,
                    values: usedEntity?.values ?? {},
                    status: "existing",
                    dirty: false
                }, ROW_ID))}
            </>}
        />

        {hasAdditionalViews && <div className={cls(
            "shrink-0 flex items-stretch border-b px-2 min-w-0",
            ENTITY_VIEW_TAB_BAR_CLASS,
            defaultBorderMixin
        )}>
            <Tabs
                className={"!w-full items-stretch"}
                innerClassName={"h-full"}
                variant={"boxy"}
                value={activeTab}
                onValueChange={(value) => {
                    onSideTabClick(value);
                }}>

                {/* Before the record, not after it.

                    `position: "start"` used to mean "first among the custom
                    views", which put it after a tab it was already after: the
                    record's own tab is drawn here unconditionally, so "start"
                    and "end" only ever ordered the custom views against each
                    other, and no collection could open with anything but the
                    form on the left.

                    A cover — a read-only summary of the record, the thing an
                    operator opens a row to see — belongs in front of the form
                    that edits it. That is what `defaultSelectedView` already
                    allowed, and the strip contradicted it by drawing the
                    selected tab second. Views that say nothing still land after
                    the record, so nothing moves for a collection that never
                    asked. */}
                {customViewTabsStart}

                <Tab value={MAIN_TAB_VALUE}
                     className={cls(ENTITY_VIEW_TAB_CLASS, ENTITY_VIEW_TAB_LABEL_CLASS)}>
                    <span className="flex items-center gap-1.5">
                        {getIcon(collection.icon, undefined, undefined, "smallest")}
                        {collection.singularName ?? collection.name}
                    </span>
                </Tab>

                {customViewTabsEnd}
                {subcollectionTabs}
            </Tabs>
        </div>}

        {/* See EditViewBinding: the inspector docks beside the record rather
            than over it, so the record stays readable and scrollable. */}
        <div className={"flex-1 min-h-0 flex"}>

            <div className={"flex-1 min-w-0 flex flex-col"}>
                {globalLoading
                    ? <EntityFormSkeleton collection={collection} openRowMode={layout} mode={"read"}/>
                    : mainView}

                {customViewsView}
                {subCollectionsViews}
            </div>

            <EntityInspector
                tab={inspectorTab}
                onTabChange={setInspectorTab}
                onClose={() => setInspectorTab(null)}
                collection={collection as AdminCollection}
                entity={usedEntity as AdminRow<Record<string, unknown>> | undefined}
                formContext={readOnlyFormContext as FormContext<Record<string, unknown>> | undefined}
                values={usedEntity?.values}
                includeHistory={includeHistoryView}/>
        </div>

    </div>;

    if (plugins && plugins.length > 0) {
        result = (
            <PluginProviderStack
                plugins={plugins}
                scope="form"
                scopeProps={{
                    status: "existing",
                    path,
                    collection,
                    entity: usedEntity,
                    context,
                    formContext: readOnlyFormContext
                }}>
                {result}
            </PluginProviderStack>
        );
    }

    return result;
}
