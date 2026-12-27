import React, { useCallback, useEffect, useMemo } from "react";
import {
    useAuthController,
    useCustomizationController,
    useSnackbarController,
    useTranslation
} from "@corabase/app";
import { getPropertiesWithPropertiesOrder, getPropertyInPath } from "../../util";
import { User } from "@corabase/types";
import { AdminCollection, Properties, Property, readRenamedProps, type OrOldNames } from "@corabase/cms-types";
import { fieldKindName, getFieldConfig } from "../../components/field_configs";
import { PropertyConfigBadge } from "../../components/PropertyConfigBadge";
import { useEntitySelectionController } from "../../components/CollectionViewBinding/useSelectionController";
import { CollectionTableBinding } from "../../components/CollectionTableBinding/CollectionTableBinding";
import { useCollectionRegistryController } from "../../hooks";
import {
    Button,
    cls,
    defaultBorderMixin,
    Dialog,
    DialogActions,
    DialogContent,
    DialogTitle,
    IconButton,
    iconSize,
    Select,
    SelectItem,
    Tooltip,
    Typography,
    UploadIcon
} from "@corabase/ui";
import { buildEntityPropertiesFromData } from "@corabase/inference";
import { useImportConfig } from "../hooks";
import { convertImportData, getInferenceType, ImportConversionProblem } from "../utils";
import { withImportDefaults } from "../utils/save_entities";
import { guessIdColumn, remapImportColumn } from "../utils/id_column";
import { buildHeadersMappingFromData, takesObjectWhole } from "../utils/import_columns";
import { DataNewPropertiesMapping } from "../components/DataNewPropertiesMapping";
import { ImportFileUpload } from "../components/ImportFileUpload";
import { ImportSaveInProgress } from "../components/ImportSaveInProgress";
import { ImportConversionProblems } from "../components/ImportConversionProblems";
import { ImportConfig } from "../types";
import type { GivenActionProps } from "../../components/CollectionViewBinding/builtin_action_props";
import { COLLECTION_ACTIONS, PARENT_ROW_IDS } from "../../util/old_names";

type ImportState = "initial" | "mapping" | "preview" | "import_data_saving";

type ImportCollectionActionProps<M extends Record<string, unknown>, USER extends User> = GivenActionProps<M, USER> & {
    onAnalyticsEvent?: (event: string, params?: any) => void;
};

export function ImportCollectionAction<M extends Record<string, unknown>, USER extends User>(
    given: OrOldNames<ImportCollectionActionProps<M, USER>, typeof PARENT_ROW_IDS>
) {
    const {
        collection,
        path,
        onAnalyticsEvent
    } = readRenamedProps<ImportCollectionActionProps<M, USER>>("ImportCollectionAction", given, COLLECTION_ACTIONS);
    const { t } = useTranslation();

    const snackbarController = useSnackbarController();

    const [open, setOpen] = React.useState(false);

    const [step, setStep] = React.useState<ImportState>("initial");

    const importConfig = useImportConfig();

    const { setDefaultValues } = importConfig;
    const handleClickOpen = useCallback(() => {
        setOpen(true);
        // They were set for the file of the last import.
        setDefaultValues({});
        onAnalyticsEvent?.("import_open");
        setStep("initial");
    }, [onAnalyticsEvent, setDefaultValues]);

    const handleClose = useCallback(() => {
        setOpen(false);
    }, [setOpen]);

    const onMappingComplete = useCallback(() => {
        onAnalyticsEvent?.("import_mapping_complete");
        setStep("preview");
    }, [onAnalyticsEvent]);

    const onPreviewComplete = useCallback(() => {
        onAnalyticsEvent?.("import_data_save");
        setStep("import_data_saving");
    }, [onAnalyticsEvent]);

    const onDataAdded = async (data: object[]) => {
        importConfig.setImportData(data);

        if (data.length > 0) {
            const originProperties = await buildEntityPropertiesFromData(data, getInferenceType);
            importConfig.setOriginProperties(originProperties as Properties);

            const headersMapping = buildHeadersMappingFromData(data, collection?.properties);
            importConfig.setHeadersMapping(headersMapping);
            importConfig.setIdColumn(guessIdColumn(Object.keys(headersMapping), headersMapping, collection?.properties));
        }
        setTimeout(() => {
            onAnalyticsEvent?.("import_data_added");
            setStep("mapping");
        }, 100);
    };

    // Built once per collection: every column's picker lists these, and a
    // list built afresh on each render redrew every picker on every remap.
    const properties = useMemo(
        () => getPropertiesWithPropertiesOrder(collection.properties, collection.propertiesOrder as Extract<keyof M, string>[]),
        [collection.properties, collection.propertiesOrder]
    );

    const propertiesAndLevel = useMemo(() => Object.entries(properties)
        .flatMap(([key, property]) => getPropertiesAndLevel(key, property, 0)), [properties]);
    const propertiesOrder = (collection.propertiesOrder ?? Object.keys(collection.properties)) as Extract<keyof M, string>[];

    return <>

        <Tooltip title={t("import")}
            asChild={true}>
            <IconButton aria-label={t("import")}
                size={"small"}
                onClick={handleClickOpen}>
                <UploadIcon size={iconSize.small}/>
            </IconButton>
        </Tooltip>

        <Dialog open={open}
            // Escape cancels, but does not stop rows being written.
            onOpenChange={(nextOpen) => {
                if (!nextOpen && step !== "import_data_saving") handleClose();
            }}
            fullWidth={step !== "initial"}
            fullHeight={step !== "initial"}
            maxWidth={step === "initial" ? "lg" : "7xl"}>

            <DialogTitle variant={"h6"} hidden={step === "preview"}>{t("import_data")}</DialogTitle>

            <DialogContent className={"h-full flex flex-col gap-4 my-4"} fullHeight={step === "preview"}>

                {step === "initial" && <>
                    <Typography variant={"body2"}>{t("upload_file_description")}</Typography>
                    <ImportFileUpload onDataAdded={onDataAdded}/>
                </>}

                {step === "mapping" && <>
                    <DataNewPropertiesMapping importConfig={importConfig}
                        destinationProperties={properties}
                        buildPropertyView={({
                            isIdColumn,
                            property,
                            propertyKey,
                            importKey
                        }) => {
                            return <PropertyTreeSelect
                                column={importKey}
                                selectedPropertyKey={propertyKey ?? ""}
                                properties={properties}
                                propertiesAndLevel={propertiesAndLevel}
                                isIdColumn={isIdColumn}
                                onIdSelected={() => {
                                    importConfig.setIdColumn(importKey);
                                }}
                                onPropertySelected={(newPropertyKey) => {

                                    onAnalyticsEvent?.("import_mapping_field_updated");
                                    const remapped = remapImportColumn({
                                        headersMapping: importConfig.headersMapping,
                                        idColumn: importConfig.idColumn,
                                        column: importKey,
                                        targetKey: newPropertyKey
                                    });
                                    importConfig.setHeadersMapping(remapped.headersMapping);
                                    importConfig.setIdColumn(remapped.idColumn);

                                }}
                            />;
                        }}/>
                </>}

                {step === "preview" && <ImportDataPreview importConfig={importConfig}
                    properties={properties}
                    propertiesOrder={propertiesOrder}/>}

                {step === "import_data_saving" && importConfig &&
                    <ImportSaveInProgress importConfig={importConfig}
                        collection={collection as AdminCollection}
                        path={path}
                        onImportSuccess={(importedCollection) => {
                            handleClose();
                            snackbarController.open({
                                type: "info",
                                message: t("data_imported_successfully")
                            });
                        }}
                    />}

            </DialogContent>
            <DialogActions>

                {step === "mapping" && <Button
                    onClick={() => setStep("initial")}
                    variant={"text"}>
                    {t("back")}
                </Button>}

                {step === "preview" && <Button
                    onClick={() => setStep("mapping")}
                    variant={"text"}>
                    {t("back")}
                </Button>}

                <Button onClick={handleClose}
                    variant={"text"}>
                    {t("cancel")}
                </Button>

                {step === "mapping" && <Button variant="filled"
                    color={"primary"}
                    onClick={onMappingComplete}>
                    {t("next")}
                </Button>}

                {step === "preview" && <Button variant="filled"
                    color={"primary"}
                    onClick={onPreviewComplete}>
                    {t("save_data")}
                </Button>}

            </DialogActions>
        </Dialog>

    </>;
}

const internalIDValue = "__internal_id__";

function PropertyTreeSelect({
    column,
    selectedPropertyKey,
    properties,
    onPropertySelected,
    onIdSelected,
    propertiesAndLevel,
    isIdColumn
}: {
    /** The file's column this picks a property for. */
    column: string;
    selectedPropertyKey: string | null;
    properties: Record<string, Property>;
    onPropertySelected: (propertyKey: string | null) => void;
    onIdSelected: () => void;
    propertiesAndLevel: PropertyAndLevel[];
    isIdColumn?: boolean;
}) {
    const { t } = useTranslation();

    const selectedProperty = selectedPropertyKey ? getPropertyInPath(properties, selectedPropertyKey) : null;

    const renderValue = useCallback((selectedPropertyKey: string) => {

        if (selectedPropertyKey === internalIDValue) {
            return <Typography variant={"body2"} className={"p-4"}>{t("use_column_as_id")}</Typography>;
        }

        if (!selectedPropertyKey || !selectedProperty) {
            return <Typography variant={"body2"} color="disabled" className={"p-4"}>{t("do_not_import_property")}</Typography>;
        }

        return <PropertySelectEntry propertyKey={selectedPropertyKey}
            property={selectedProperty as Property}/>;
    }, [selectedProperty, t]);

    const onSelectValueChange = (value: string) => {
        if (value === internalIDValue) {
            // The column's property is let go first, which also lets go of
            // whichever column was the id; then this one becomes it.
            onPropertySelected(null);
            onIdSelected();
        } else if (value === "__do_not_import") {
            onPropertySelected(null);
        } else {
            onPropertySelected(value);
        }
    };

    // The same elements on every render: a remap re-renders every picker, and
    // fresh elements made each of them redraw its whole list.
    const propertyItems = useMemo(() => propertiesAndLevel.map(({
        property,
        level,
        propertyKey
    }) => {
        // A map with fields is filled from a column per field; a
        // key-value map, like a geopoint, takes a column whole.
        return <SelectItem value={propertyKey}
            key={propertyKey}
            textValue={property.name || propertyKey}
            disabled={property.type === "map" && !takesObjectWhole(property)}>
            <PropertySelectEntry propertyKey={propertyKey}
                property={property}
                level={level}/>
        </SelectItem>;
    }), [propertiesAndLevel]);

    const fixedItems = useMemo(() => [
        <SelectItem key={"__do_not_import"} value={"__do_not_import"}>
            <Typography variant={"body2"} color={"disabled"} className={"p-4"}>{t("do_not_import_property")}</Typography>
        </SelectItem>,
        <SelectItem key={internalIDValue} value={internalIDValue}>
            <Typography variant={"body2"} className={"p-4"}>{t("use_column_as_id")}</Typography>
        </SelectItem>
    ], [t]);

    const select = <Select aria-label={column}
        value={isIdColumn ? internalIDValue : (selectedPropertyKey ?? undefined)}
        fullWidth={true}
        onValueChange={onSelectValueChange}
        renderValue={renderValue}>
        {fixedItems}
        {propertyItems}
    </Select>;

    if (isIdColumn || !selectedProperty || !isStamped(selectedProperty as Property)) return select;
    return <>
        {select}
        <Typography variant={"caption"} color={"secondary"} component={"p"} className={"mt-1"}>
            {t("import_property_stamped")}
        </Typography>
    </>;
}

/** Whether the server writes this property itself on every new record, whatever the import sends for it. */
function isStamped(property: Property): boolean {
    return (property.type === "date" || property.type === "string") && property.autoValue !== undefined;
}

type PropertyAndLevel = {
    property: Property,
    level: number,
    propertyKey: string
};

function getPropertiesAndLevel(key: string, property: Property, level: number): PropertyAndLevel[] {
    const properties: PropertyAndLevel[] = [];
    properties.push({
        property,
        level,
        propertyKey: key
    });
    if (property.type === "map" && property.properties) {
        Object.entries(property.properties).forEach(([childKey, value]) => {
            properties.push(...getPropertiesAndLevel(`${key}.${childKey}`, value as Property, level + 1));
        });
    }
    return properties;
}

export function PropertySelectEntry({
    propertyKey,
    property,
    level = 0
}: {
    propertyKey: string;
    property: Property;
    level?: number;
}) {

    const { propertyConfigs } = useCustomizationController();
    const { t } = useTranslation();
    const widget = getFieldConfig(property, propertyConfigs);

    return <div
        className="flex flex-row w-full text-start items-center h-full">

        {new Array(level).fill(0).map((_, index) =>
            <div className={cls(defaultBorderMixin, "ml-8 border-l h-12")} key={index}/>)}

        {/* Not on a phone: the name needs the width. */}
        <div className={"m-4 max-sm:hidden"}>
            <Tooltip title={widget && fieldKindName(widget, t)}>
                <PropertyConfigBadge propertyConfig={widget}/>
            </Tooltip>
        </div>

        <div className={"flex flex-col grow min-w-0 break-words p-2 pl-2"}>
            <Typography variant="body1"
                component="span"
                className="grow pr-2">
                {property.name
                    ? property.name
                    : "\u00a0"
                }
            </Typography>

            <Typography className=" pr-2"
                variant={"body2"}
                component="span"
                color="secondary">
                {propertyKey}
            </Typography>
        </div>

    </div>;

}

export function ImportDataPreview<M extends Record<string, unknown>>({
    importConfig,
    properties,
    propertiesOrder
}: {
    importConfig: ImportConfig,
    properties: Properties,
    propertiesOrder: Extract<keyof M, string>[],
}) {
    const { t } = useTranslation();
    const authController = useAuthController();
    const collectionRegistry = useCollectionRegistryController();
    const [problems, setProblems] = React.useState<ImportConversionProblem[]>([]);
    useEffect(() => {
        const converted = convertImportData(
            authController,
            collectionRegistry,
            importConfig.importData,
            importConfig.idColumn,
            importConfig.headersMapping,
            properties,
            "TEMP_PATH",
            // Kept apart: only a row that turns out to be new gets them.
            {}
        );
        importConfig.setEntities(converted.entities);
        setProblems(converted.problems);
    }, []);

    const shown = useMemo(
        () => importConfig.entities.map(entity => withImportDefaults(entity, importConfig.defaultValues)),
        [importConfig.entities, importConfig.defaultValues]
    );

    const selectionController = useEntitySelectionController();

    return <div className={"flex flex-col h-full w-full"}>
        <ImportConversionProblems problems={problems}/>
        <div className={"flex-1 min-h-0"}>
            <CollectionTableBinding
                title={<div>
                    <Typography variant={"subtitle2"}>{t("imported_data_preview")}</Typography>
                    {/* Conditional because it is only true when a column was chosen as
                        the id: without one, every row is created and nothing can be
                        overwritten. With one, the import asks for an upsert — which it
                        did not, back when this sentence was unconditional and false. */}
                    <Typography variant={"caption"}>
                        {importConfig.idColumn
                            ? t("entities_with_same_id_overwritten")
                            : t("all_rows_imported_as_new")}
                    </Typography>
                </div>}
                tableController={{
                    data: shown,
                    dataLoading: false,
                    noMoreToLoad: false
                }}
                enablePopupIcon={false}
                endAdornment={<div className={"h-12"}/>}
                filterable={false}
                sortable={false}
                openRowMode={"full_screen"}
                selectionController={selectionController}
                properties={properties}/>
        </div>
    </div>;

}
