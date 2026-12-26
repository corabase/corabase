
import type { SidePanelBindingProps, AdminCollection } from "@corabase/cms-types";
import { joinDataPath } from "@corabase/common";
import { hasRowId } from "../util/identity";
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import type { OnSavedParams } from "../types/components/EntityFormProps";
import { ErrorBoundary } from "@corabase/ui";
import { IconButton, Maximize2Icon, XIcon } from "@corabase/ui";
import { EditViewBinding } from "./EditViewBinding";
import { DetailViewBinding } from "./DetailViewBinding";
import { useSideDialogContext } from "./SideDialogs";
import { useNavigate } from "react-router";
import { useSlotComponent, useTranslation } from "@corabase/app";
import { useCollectionRegistryController } from "../hooks/navigation/contexts/CollectionRegistryContext";
import { useSidePanel } from "../hooks/useSidePanel";
import { useUrlController } from "../hooks/navigation/contexts/UrlContext";
import { resolveDefaultSelectedView } from "@corabase/app";

/**
 * This is the component in charge of rendering the side dialog used
 * for editing entities. Use the {@link useSidePanel} to open
 * and control the dialogs.
 * This component needs a parent {@link Corabase}
 * {@link useSidePanel}
 * @group Components
 */
export function SidePanelBinding(props: SidePanelBindingProps) {
    const { t } = useTranslation();

    const {
        allowFullScreen = true,
        path,
        id: entityId,
        selectedTab,
        formProps
    } = props;

    const ResolvedDetailView = useSlotComponent("row.detail", DetailViewBinding);

    const {
        blocked,
        setBlocked,
        setBlockedNavigationMessage,
        close
    } = useSideDialogContext();

    const navigate = useNavigate();

    const sidePanelController = useSidePanel();
    const collectionRegistryController = useCollectionRegistryController();
    const sideDialogsController = useSideDialogContext();
    const urlController = useUrlController();

    /**
     * The X in the identity bar.
     *
     * Unforced, so it stops at the same unsaved-changes prompt that Escape and
     * a click outside already do. It used to clear `blocked` and force the
     * close, which made the one control actually labelled "close" the only way
     * out of the panel that dropped an edit without asking.
     *
     * `props.onClose` is not called here: the panel carries the same callback
     * (see `propsToSidePanel`) and {@link SideDialogs} fires it once the panel
     * really closes — which is after the prompt, not before it.
     */
    const onClose = () => {
        close();
    }

    /**
     * Closing because the record was just saved, which is the one case that has
     * to force. `blocked` is driven by an effect on the form's dirty flag and is
     * still true for a tick after a save; prompting about unsaved changes here
     * would be asking about values that are already on the server.
     */
    const closeAfterSave = () => {
        setBlocked(false);
        close(true);
    }

    /**
     * The panel's response to a save, and the one place it decides where the
     * panel goes next.
     *
     * Exactly **one** panel navigation is raised here. These branches used to
     * run independently — a `replace` onto the saved record's address *and* a
     * close — and because the last navigation is the one that survives, which
     * of them the user got was settled by statement order rather than by
     * intent. Closing wins by construction now: moving a panel to a new address
     * it is about to leave is work whose only effect is to fight the close.
     *
     * `props.onSaved` runs last for the same reason. It belongs to whoever
     * opened the panel and it is free to navigate — the reference picker's
     * selects the record and closes the picker — so the opener's intent should
     * be the final word, not something this panel overwrites on its way out.
     */
    const onSaved = (params: OnSavedParams) => {
        if (params.unsavedChanges) {
            // Something was typed while the record was being stored. Closing,
            // or going to the detail view, would take it off the screen: the
            // panel stays on the form, and the save of the rest closes it.
            sideDialogsController.setPendingClose(false);
            // Whoever opened it to have a record made hears of it then.
            if (props.closeOnSave) return;
            if (params.status !== "existing") {
                keepEditing.current = params.id;
                // The edit goes along to the record's own address: nothing to
                // ask about. The guard is read in the call.
                setBlocked(false);
                sidePanelController.replace({
                    path: params.path,
                    id: params.id,
                    selectedTab: params.selectedTab
                        ?? (collection?.defaultRowAction === "view" && !isDialogMode ? "edit" : undefined),
                    updateUrl: !isDialogMode,
                    collection: params.collection
                });
                setBlocked(true);
            }
            props.onSaved?.(params);
            return;
        }

        setEditInDialog(false);

        // Either "save and close" was clicked, or the opener asked for it when
        // it opened the panel.
        const closeRequested = sideDialogsController.pendingClose || props.closeOnSave;

        if (closeRequested) {
            sideDialogsController.setPendingClose(false);
            closeAfterSave();
        } else if (params.status !== "existing") {
            // A newly created entity replaces the panel with its own address,
            // which already leaves the edit view behind.
            sidePanelController.replace({
                path: params.path,
                id: params.id,
                selectedTab: params.selectedTab,
                updateUrl: collection?.openRowMode !== "dialog",
                collection: params.collection
            });
        } else {
            closeEditView();
        }

        props.onSaved?.(params);
    }

    const parentCollectionSlugs = useMemo(() => {
        return collectionRegistryController.getParentCollectionSlugs(path);
    }, [collectionRegistryController, path]);

    const parentRowIds = useMemo(() => {
        return collectionRegistryController.getParentEntityIds(path);
    }, [collectionRegistryController, path]);

    const collection = collectionRegistryController.getCollection(path) ?? props.collection;

    // Dialog mode deliberately stays out of the URL, so it is the only case that
    // needs local edit state. Everywhere else `edit` is a path segment, which
    // keeps refresh and the back button working the same way they do in split.
    const isDialogMode = collection?.openRowMode === "dialog";
    const [editInDialog, setEditInDialog] = useState(false);
    const showEditInPanel = isDialogMode ? editInDialog : selectedTab === "edit";
    const isDetailMode = collection?.defaultRowAction === "view" && !showEditInPanel && hasRowId(entityId);

    // The record created with an edit still in its form, which stays open.
    const keepEditing = useRef<string | undefined>(undefined);
    // Reset edit mode when switching entities
    useLayoutEffect(() => {
        setEditInDialog(keepEditing.current !== undefined && keepEditing.current === String(entityId));
        keepEditing.current = undefined;
    }, [entityId]);

    const openEditView = useCallback(() => {
        if (isDialogMode || !hasRowId(entityId)) {
            setEditInDialog(true);
            return;
        }
        sidePanelController.replace({
            path,
            id: entityId,
            selectedTab: "edit",
            updateUrl: true,
            collection
        });
    }, [isDialogMode, entityId, path, collection, sidePanelController]);

    const closeEditView = useCallback(() => {
        if (isDialogMode || !hasRowId(entityId)) {
            setEditInDialog(false);
            return;
        }
        sidePanelController.replace({
            path,
            id: entityId,
            selectedTab: undefined,
            updateUrl: true,
            collection
        });
    }, [isDialogMode, entityId, path, collection, sidePanelController]);

    // One-time correction: when the side panel opens without the correct
    // selectedTab but the resolved collection (from the registry) has a
    // defaultSelectedView, update the panel width and URL to match.
    // This handles cases where defaultSelectedView is set via the collection
    // editor / Studio and is not available on the collection object the
    // caller passed to sidePanelController.open().
    const hasCorrectedDefaultView = useRef(false);
    useEffect(() => {
        hasCorrectedDefaultView.current = false;
    }, [entityId]);
    useEffect(() => {
        if (hasCorrectedDefaultView.current) return;
        if (selectedTab) return; // Already has a tab — no correction needed
        if (!hasRowId(entityId) || !collection?.defaultSelectedView) return;

        const effectiveDefault = resolveDefaultSelectedView(
            collection.defaultSelectedView,
            { status: "existing", id: entityId }
        );
        if (effectiveDefault && effectiveDefault !== "edit") {
            hasCorrectedDefaultView.current = true;
            sidePanelController.replace({
                path,
                id: entityId,
                selectedTab: effectiveDefault,
                updateUrl: collection.openRowMode !== "dialog",
                collection
            });
        }
    }, [selectedTab, entityId, collection, path, sidePanelController]);

    // Note: beforeunload is handled by useUnsavedChangesDialog in SideDialogView,
    // which listens to the same `blocked` state via SideDialogContext.

    // The name in bold, wherever the language puts it.
    const [unsavedBefore, unsavedAfter] = t("unsaved_changes", { collectionName: "\u0000" }).split("\u0000");
    const onValuesModified = useCallback((modified: boolean) => {
        setBlockedNavigationMessage(modified
            ? <>{unsavedBefore}<b>{collection?.singularName ?? collection?.name}</b>{unsavedAfter}</>
            : undefined)
        setBlocked(modified);
    }, [collection?.name, setBlocked, setBlockedNavigationMessage, unsavedBefore, unsavedAfter]);

    if (!props || !collection) {
        return <div className={"w-full"}/>;
    }

    const closeButton = (
        <IconButton aria-label={t("close")}
            className="self-center"
            size={"small"}
            onClick={onClose}>
            <XIcon/>
        </IconButton>
    );

    /**
     * Where the panel's own two controls sit, which is not the same question in
     * the two layouts that have them.
     *
     * A **side panel** slides in over the list from the right, and its leading
     * edge is the seam between the two. Close belongs on that seam — it points
     * back at the thing still visible behind it — and it is where the eye
     * already is, because the breadcrumb starts there.
     *
     * A **dialog** has no seam and nothing behind it to point at. It is a box
     * centred on a dimmed screen, and every box like it on every platform is
     * dismissed from its top-right corner. Close was sitting at the far left
     * of the bar, a full dialog's width from the expand button it belongs
     * beside, in the one corner that means "back" in a layout with no back.
     *
     * So in a dialog the two travel together at the trailing edge, expand then
     * close: the window controls, after the record's actions and its overflow
     * menu, in the corner a dialog is closed from.
     */
    const barActionsStart = isDialogMode ? undefined : closeButton;

    const windowControls = (expandButton: React.ReactNode) => (
        <div className="flex gap-1 items-center">
            {expandButton}
            {isDialogMode && closeButton}
        </div>
    );

    return (
        <>
            <ErrorBoundary>
                {isDetailMode
                    ? <ResolvedDetailView
                        path={path}
                        layout={collection?.openRowMode === "dialog" ? "dialog" : "side_panel"}
                        collection={collection as AdminCollection}
                        rowId={entityId!}
                        parentCollectionSlugs={parentCollectionSlugs}
                        parentRowIds={parentRowIds}
                        onEditClick={openEditView}
                        barActionsStart={barActionsStart}
                        barActions={() => windowControls(
                            allowFullScreen && <IconButton aria-label={t("full_screen")}
                                className="self-center"
                                size={"small"}
                                onClick={() => {
                                    if (hasRowId(entityId)) {
                                        const fullScreenUrl = urlController.buildUrlCollectionPath(`${path}/${joinDataPath([entityId])}`);
                                        navigate(fullScreenUrl, { state: null });
                                    }
                                }}>
                                <Maximize2Icon/>
                            </IconButton>
                        )}
                        onTabChange={({
                            rowId: tabEntityId,
                            selectedTab,
                            collection: paramCollection
                        }) => {
                            if (collection?.openRowMode === "dialog" || paramCollection?.openRowMode === "dialog") {
                                return;
                            }
                            if (tabEntityId) {
                                sidePanelController.replace({
                                    path,
                                    id: tabEntityId,
                                    selectedTab,
                                    updateUrl: true,
                                    collection: paramCollection ?? collection
                                });
                            }
                        }}
                    />
                    : <EditViewBinding
                        {...props}
                        rowId={entityId}
                        layout={collection?.openRowMode === "dialog" ? "dialog" : "side_panel"}
                        collection={collection as AdminCollection}
                        parentCollectionSlugs={parentCollectionSlugs} parentRowIds={parentRowIds}
                        onValuesModified={onValuesModified}
                        onSaved={onSaved}
                        navigateBack={closeEditView}
                        barActionsStart={barActionsStart}
                        barActions={({ carryEdit }) => windowControls(
                            allowFullScreen && <IconButton aria-label={t("full_screen")}
                                className="self-center"
                                size={"small"}
                                onClick={() => {
                                    // The form's own handoff, rather than a second
                                    // copy of the rules for it here: only an edit in
                                    // progress is worth carrying (a clean record
                                    // stashed anyway arrived announcing unsaved
                                    // changes to someone who had only looked at it),
                                    // and only the fields that were edited (carrying
                                    // the whole record marked every field touched).
                                    carryEdit?.();
                                    setBlocked(false);
                                    setBlockedNavigationMessage(undefined);
                                    if (hasRowId(entityId)) {
                                        const fullScreenUrl = urlController.buildUrlCollectionPath(`${path}/${joinDataPath([entityId])}`);
                                        navigate(fullScreenUrl, { state: null });
                                    } else {
                                        const fullScreenUrl = urlController.buildUrlCollectionPath(path);
                                        navigate(fullScreenUrl + "#new", { state: null });
                                    }
                                }}>
                                <Maximize2Icon/>
                            </IconButton>
                        )}
                        onTabChange={({
                            rowId: tabEntityId,
                            selectedTab,
                            collection: paramCollection
                        }) => {
                            if (collection?.openRowMode === "dialog" || paramCollection?.openRowMode === "dialog") {
                                return;
                            }
                            if (tabEntityId) {
                                sidePanelController.replace({
                                    path,
                                    id: tabEntityId,
                                    selectedTab,
                                    updateUrl: true,
                                    collection: paramCollection ?? collection
                                });
                            }
                        }}
                        formProps={formProps}
                    />
                }
            </ErrorBoundary>

        </>
    );
}
