import { useEntitySelectionDialog } from "../../../hooks/useSelectionDialog";
import { keepHeld } from "../../../util/keep_held";

import React, { useCallback, useEffect } from "react";
import { deepEqual as equal } from "fast-equals"

import { ReferencePreview } from "../../../preview";
import { FilterValues } from "@corabase/types";
import { CollectionSize, AdminCollection, RowReference, AdminRow } from "@corabase/cms-types";

import { getPreviewSizeFrom } from "../../../preview/util";
import { useSlotComponent, ErrorView, CollectionScopeProvider, useTranslation } from "@corabase/app";
import { useCollectionRegistryController } from "../../../hooks/navigation/contexts/CollectionRegistryContext";
import { useReferencePaths } from "../../../hooks/useReferencePaths";
import { CompactEntityCellField } from "./CompactEntityCellField";
import { DefaultMissingReference } from "../../DefaultMissingReference";

type TableReferenceFieldProps = {
    name: string;
    disabled: boolean;
    internalValue: RowReference | RowReference[] | undefined | null;
    updateValue: (newValue: (RowReference | RowReference[] | null)) => void;
    size: CollectionSize;
    multiselect: boolean;
    previewProperties?: string[];
    path: string;
    fixedFilter?: FilterValues<string>;
    includeId?: boolean;
    includeRowLink?: boolean;
    /** The cell is selected. */
    selected?: boolean;
    /**
     * Set by the cell's opener: opens the selection dialog, and is handed
     * back as closed at once — the dialog keeps its own state from there.
     */
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
};


function TableReferenceFieldResolver(props: TableReferenceFieldProps & { collection: AdminCollection | undefined }) {
    const { t } = useTranslation();
    const ResolvedMissingReference = useSlotComponent("row.missing-reference", DefaultMissingReference);
    const { path, collection } = props;

    if (!collection) {
        if (ResolvedMissingReference !== DefaultMissingReference) {
            return <ResolvedMissingReference path={path}/>;
        } else {
            return <ErrorView error={t("collection_not_found_path", { path })}/>;
        }
    }
    return <TableReferenceFieldInternal {...props} collection={collection}/>;
}

export function TableReferenceField(props: TableReferenceFieldProps) {
    const collectionRegistryController = useCollectionRegistryController();
    const { targetPath } = useReferencePaths();
    const path = targetPath(props.path);
    const collection = collectionRegistryController.getCollection(path);

    const content = (
        <TableReferenceFieldResolver
            {...props}
            path={path}
            collection={collection}
        />
    );

    if (collection) {
        return (
            <CollectionScopeProvider collection={collection}>
                {content}
            </CollectionScopeProvider>
        );
    }
    return content;
}

export const TableReferenceFieldInternal = React.memo(
    function TableReferenceFieldInternal(props: TableReferenceFieldProps & {
        collection: AdminCollection;
    }) {
        const { t } = useTranslation();
        const {
            name,
            internalValue,
            updateValue,
            multiselect,
            path,
            size,
            previewProperties,
            disabled,
            fixedFilter,
            collection,
            includeId,
            includeRowLink,
            selected,
            open,
            onOpenChange
        } = props;

        const { referenceTo } = useReferencePaths();

        const onSingleEntitySelected = useCallback((entity: AdminRow<any>) => {
            updateValue(entity ? referenceTo(entity) : null);
        }, [updateValue, referenceTo]);

        const onMultipleEntitiesSelected = useCallback((entities: AdminRow<any>[]) => {
            updateValue(keepHeld(Array.isArray(internalValue) ? internalValue : [], entities, referenceTo));
        }, [updateValue, referenceTo, internalValue]);

        const selectedEntityIds = internalValue
            ? (Array.isArray(internalValue)
                ? internalValue.map((ref) => ref.id)
                : internalValue.id ? [internalValue.id] : [])
            : [];

        const referenceDialogController = useEntitySelectionDialog({
            multiselect,
            path,
            collection,
            onMultipleEntitiesSelected,
            onSingleEntitySelected,
            selectedEntityIds,
            fixedFilter
        }
        );

        const handleOpen = () => {
            if (disabled)
                return;
            referenceDialogController.open();
        };

        // The cell's opener asks for the dialog. It is a request, not a state:
        // the dialog closes itself, so the request is handed straight back.
        useEffect(() => {
            if (!open) return;
            onOpenChange?.(false);
            handleOpen();
            // eslint-disable-next-line react-hooks/exhaustive-deps
        }, [open]);

        const valueNotSet = !internalValue || (Array.isArray(internalValue) && internalValue.length === 0);

        if (!collection)
            return <ErrorView error={t("specified_collection_does_not_exist")}/>;

        // One line at every row size: the inline previews (each title opens
        // its record), the cell's opener to pick and a cross to clear. A single
        // record takes the row's preview size; a list stays lines.
        const refs: RowReference[] = !internalValue ? [] : (Array.isArray(internalValue) ? internalValue : [internalValue]);
        return <CompactEntityCellField empty={valueNotSet}
            disabled={disabled}
            selected={selected}
            onClear={() => updateValue(multiselect ? [] : null)}>
            {refs.map((reference, index) =>
                reference && reference.isEntityReference && reference.isEntityReference()
                    ? <ReferencePreview key={`compact_ref_${name}_${index}`}
                        size={multiselect ? "small" : getPreviewSizeFrom(size)}
                        reference={reference}
                        hover={false}
                        disabled={!path}
                        previewProperties={previewProperties}
                        includeId={includeId}
                        includeRowLink={includeRowLink}/>
                    : <ErrorView key={`compact_ref_${name}_${index}`} error={t("value_is_not_reference")}/>)}
        </CompactEntityCellField>;
    }, equal);
