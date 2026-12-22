import { useEntitySelectionDialog } from "../../hooks/useSelectionDialog";

import type { FieldProps } from "@corabase/cms-types";
import React, { useCallback, useMemo, useId } from "react";
import { RowReference, AdminRow } from "@corabase/cms-types";
import { ReferencePreview } from "../../preview";
import { FieldHelperText } from "../components/FieldHelperText";
import { FieldGroup } from "../components/FieldGroup";
import { LabelWithIcon } from "../components/LabelWithIcon";
import { ArrayContainer, ArrayEntryParams } from "../../components/ArrayContainer";
import { getIconForProperty } from "../../util/property_utils";
import { keepHeld } from "../../util/keep_held";

import { useTranslation, ErrorView } from "@corabase/app";
import { Button, cls, ExpandablePanel, fieldBackgroundMixin, PencilIcon, Typography } from "@corabase/ui";
import { useCollectionRegistryController } from "../../hooks/navigation/contexts/CollectionRegistryContext";
import { useReferencePaths } from "../../hooks/useReferencePaths";
import type { AdminCollection, ArrayProperty, Property } from "@corabase/cms-types";

type ArrayOfReferencesFieldProps = FieldProps<ArrayProperty>;

/**
 * This field allows selecting multiple references.
 *
 * This is one of the internal components that get mapped natively inside forms
 * and tables to the specified properties.
 * @group Form fields
 */
export function ArrayOfReferencesFieldBinding({
    propertyKey,
    value,
    error,
    showError,
    disabled,
    isSubmitting,
    minimalistView: minimalistViewProp,
    property,
    includeDescription,
    setValue,
    setFieldValue
}: ArrayOfReferencesFieldProps) {
    const errorId = useId();
    const describedBy = showError && error ? errorId : undefined;
    // The stored entries, each a reference; a position that holds something
    // else is a broken entry, kept in place so the list's indices still match.
    const references = useMemo(
        () => (value ?? []).map(entry => entry instanceof RowReference ? entry : undefined),
        [value]
    );

    const minimalistView = minimalistViewProp || property.admin?.minimalistView;
    const { t } = useTranslation();

    const ofProperty = property.of as Property;
    if (ofProperty.type !== "reference") {
        throw Error("ArrayOfReferencesField expected a property containing references");
    }

    const expanded = property.admin?.expanded === undefined ? true : property.admin?.expanded;
    const selectedEntityIds = references.flatMap((ref) => ref ? [ref.id] : []);

    const collectionRegistryController = useCollectionRegistryController();
    const { targetPath, referenceTo } = useReferencePaths();
    const collectionPath = ofProperty.path ? targetPath(ofProperty.path) : undefined;
    const collection: AdminCollection | undefined = useMemo(() => {
        return collectionPath ? collectionRegistryController.getCollection(collectionPath) : undefined;
    }, [collectionPath]);

    if (!collection) {
        throw Error(`Couldn't find the corresponding collection for the path: ${ofProperty.path}`);
    }

    const onMultipleEntitiesSelected = useCallback((entities: AdminRow<Record<string, unknown>>[]) => {
        setValue(keepHeld(references.filter(ref => ref !== undefined), entities, referenceTo));
    }, [setValue, referenceTo, references]);

    const referenceDialogController = useEntitySelectionDialog({
        multiselect: true,
        path: collectionPath,
        collection,
        onMultipleEntitiesSelected,
        selectedEntityIds,
        fixedFilter: ofProperty.admin?.fixedFilter
    }
    );

    const onEntryClick = (e: React.SyntheticEvent) => {
        e.preventDefault();
        if (disabled || isSubmitting) return;
        referenceDialogController.open();
    };

    const buildEntry = useCallback(({
        index,
        internalId,
        storedProps,
        storeProps
    }: ArrayEntryParams) => {
        const entryValue = references.length > index ? references[index] : undefined;
        if (!entryValue)
            return <div>Internal ERROR</div>;
        return (
            <ReferencePreview
                key={internalId}
                disabled={!ofProperty.path}
                previewProperties={ofProperty.admin?.previewProperties}
                size={"medium"}
                onClick={onEntryClick}
                hover={!disabled}
                reference={entryValue}
                includeId={ofProperty.admin?.includeId}
                includeRowLink={ofProperty.admin?.includeRowLink}
            />
        );
    }, [ofProperty.path, ofProperty.admin?.previewProperties, references, disabled, isSubmitting]);

    const title = (<>
        <LabelWithIcon
            propertyKey={propertyKey}
            icon={getIconForProperty(property, "small")}
            required={property.validation?.required}
            title={property.name ?? propertyKey}
            className={"h-8 flex grow text-text-secondary dark:text-text-secondary-dark"}/>
        {Array.isArray(value) && <Typography variant={"caption"} className={"px-4"}>({value.length})</Typography>}
    </>);

    const body = <>
        {!collection && <ErrorView
            error={"The specified collection does not exist. Check console"}/>}

        {collection && <div className={"group"}>

            <ArrayContainer droppableId={propertyKey}
                value={value ?? []}
                disabled={disabled || isSubmitting}
                buildEntry={buildEntry}
                canAddElements={false}
                addLabel={property.name ? t("add_reference_to", { name: property.name }) : t("add_reference")}
                newDefaultEntry={property.of && "defaultValue" in property.of ? property.of?.defaultValue : null}
                onValueChange={(value) => setFieldValue(propertyKey, value)}
            />

            <Button
                className="ml-3.5 my-4 justify-center text-left"
                variant="text"
                disabled={disabled || isSubmitting}
                onClick={onEntryClick}
                startIcon={<PencilIcon/>}>
                {t("edit_name", { name: property.name ?? propertyKey })}
            </Button>
        </div>}
    </>;

    return (
        <>

            <FieldGroup name={property.name ?? propertyKey} describedBy={describedBy}>
                {!minimalistView &&
                    <ExpandablePanel
                        titleClassName={fieldBackgroundMixin}
                        innerClassName={cls("px-2 md:px-4 pb-2 md:pb-4 pt-1 md:pt-2", fieldBackgroundMixin)}
                        initiallyExpanded={expanded}
                        title={title}>
                        {body}
                    </ExpandablePanel>}

                {minimalistView && body}
            </FieldGroup>

            <FieldHelperText id={errorId}
                includeDescription={includeDescription}
                showError={showError}
                error={error}
                disabled={disabled}
                property={property}/>

        </>
    );
}
