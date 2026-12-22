import { useEntitySelectionDialog } from "../../../hooks/useSelectionDialog";
import { keepHeld } from "../../../util/keep_held";

import React, { useCallback, useEffect } from "react";
import { deepEqual as equal } from "fast-equals";


import { RelationPreview } from "../../../preview";
import { FilterValues } from "@corabase/types";
import { AdminCollection, getRelationFrom, getCollectionDataPath, Relation, normalizeToRowRelation, RowRelation, AdminRow } from "@corabase/cms-types";
import { useTranslation } from "@corabase/app";
import { ErrorView } from "@corabase/app";
import { CompactEntityCellField } from "./CompactEntityCellField";

type TableMultipleRelationFieldProps = {
    name: string;
    disabled: boolean;
    internalValue: RowRelation[] | undefined | null;
    updateValue: (newValue: RowRelation[] | null) => void;
    previewProperties?: string[];
    relation: Relation;
    fixedFilter?: FilterValues<string>;
    includeId?: boolean;
    includeRowLink?: boolean;
    /** The cell is selected. */
    selected?: boolean;
    /** See `TableRelationField`. */
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
};

export function TableMultipleRelationField(props: TableMultipleRelationFieldProps) {
    const collection = props.relation.target();
    return <TableMultipleRelationFieldInternal {...props} collection={collection}/>;
}

export const TableMultipleRelationFieldInternal = React.memo(
    function TableMultipleRelationFieldInternal(props: TableMultipleRelationFieldProps & {
        collection: AdminCollection;
    }) {
        const { t } = useTranslation();
        const {
            name,
            internalValue,
            updateValue,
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

        const value = Array.isArray(internalValue) ? internalValue : [];

        const onMultipleEntitiesSelected = useCallback((entities: AdminRow<any>[]) => {
            updateValue(keepHeld(value, entities, getRelationFrom));
        // eslint-disable-next-line react-hooks/exhaustive-deps -- `value` is `internalValue`, or a new empty array on every render
        }, [updateValue, internalValue]);

        const selectedEntityIds = value.map((ref) => ref.id);

        const relationDialogController = useEntitySelectionDialog({
            multiselect: true,
            path: getCollectionDataPath(collection),
            collection,
            onMultipleEntitiesSelected,
            selectedEntityIds,
            fixedFilter
        }
        );

        const handleOpen = () => {
            if (disabled)
                return;
            relationDialogController.open();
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

        // One line at every row size: see CompactEntityCellField.
        return <CompactEntityCellField empty={valueNotSet}
            disabled={disabled}
            selected={selected}
            onClear={() => updateValue([])}>
            {value.map((item, index) => {
                const relationItem = normalizeToRowRelation(item);
                if (!relationItem) return null;
                return <RelationPreview key={`compact_rel_${name}_${index}`}
                    size={"small"}
                    relation={relationItem}
                    hover={false}
                    previewProperties={previewProperties}
                    includeId={includeId}
                    includeRowLink={includeRowLink}/>;
            })}
        </CompactEntityCellField>;
    }, equal);
