
import { getPropertyInPath } from "../../util";
import { Properties, Property } from "@corabase/cms-types";
import {
    BooleanSwitchWithLabel,
    cls,
    ChevronRightIcon,
    DateTimeField,
    ExpandablePanel,
    Select,
    SelectItem,
    Table,
    TableBody,
    TableCell,
    TableHeader,
    TableRow,
    TextField,
    Typography
} from "@corabase/ui";
import { getIn, setIn } from "@corabase/forms";
import { useTranslation } from "@corabase/app";
import { ImportConfig } from "../types";

export interface DataPropertyMappingProps {
    importConfig: ImportConfig;
    destinationProperties: Record<string, Property>;
    buildPropertyView?: (props: {
        isIdColumn: boolean,
        property: Property | null,
        propertyKey: string | null,
        importKey: string
    }) => any;
}

// The columns share the dialog's width. A phone gives the names more of it, and
// does without the arrow: the picker beside them ran out of the dialog.
const COLUMN_NAME = "w-2/5 sm:w-1/5 break-words";
const COLUMN_ARROW = "hidden sm:table-cell";
const COLUMN_VALUE = "w-3/5 sm:w-3/4";

export function DataNewPropertiesMapping({
    importConfig,
    destinationProperties,
    buildPropertyView
}: DataPropertyMappingProps) {

    const { t } = useTranslation();
    const headersMapping = importConfig.headersMapping;
    const headingsOrder = importConfig.headingsOrder;
    const idColumn = importConfig.idColumn;
    const originProperties = importConfig.originProperties;

    return (
        <>

            <IdSelectField idColumn={idColumn}
                headersMapping={headersMapping}
                onChange={(value) => importConfig.setIdColumn(value ?? undefined)}/>

            <div className={"h-4"}/>

            <Table className={"w-full"} style={{
                tableLayout: "fixed"
            }}>
                <TableHeader>
                    <TableCell header={true} className={COLUMN_NAME}>
                        {t("column_in_file")}
                    </TableCell>
                    <TableCell header={true} className={COLUMN_ARROW}>
                    </TableCell>
                    <TableCell header={true} className={COLUMN_VALUE}>
                        {t("map_to_property")}
                    </TableCell>
                </TableHeader>
                <TableBody>
                    {destinationProperties &&
                        headingsOrder.map((importKey) => {
                            const mappedKey = headersMapping[importKey];
                            const propertyKey = headersMapping[importKey];
                            const property = mappedKey ? getPropertyInPath(destinationProperties, mappedKey) as Property : null;

                            const originProperty = getPropertyInPath(originProperties, importKey) as Property | undefined;
                            const origintype = originProperty
                                ? (originProperty.type === "array" && typeof originProperty.of === "object"
                                    ? `${originProperty.type} - ${(originProperty.of as Property).type}`
                                    : originProperty.type)
                                : undefined;
                            return <TableRow key={importKey} style={{ height: "90px" }}>
                                <TableCell className={COLUMN_NAME}>
                                    <Typography variant={"body2"}>{importKey}</Typography>
                                    {originProperty && <Typography
                                        variant={"caption"}
                                        color={"secondary"}
                                    >{origintype}</Typography>}
                                </TableCell>
                                <TableCell className={COLUMN_ARROW}>
                                    <ChevronRightIcon/>
                                </TableCell>
                                <TableCell className={cls(COLUMN_VALUE, importKey === idColumn && "text-center")}>
                                    {buildPropertyView?.({
                                        isIdColumn: importKey === idColumn,
                                        property,
                                        propertyKey,
                                        importKey
                                    })}
                                </TableCell>
                            </TableRow>;
                        }
                        )}
                </TableBody>
            </Table>

            <ExpandablePanel title={t("default_values")} initiallyExpanded={false} innerClassName={"p-4 mt-4"}>

                <div className={"text-sm text-surface-accent-500 dark:text-surface-accent-300 font-medium ml-3.5 mb-1"}>
                    {t("default_values_description")}
                </div>
                <Table className={"w-full"} style={{
                    tableLayout: "fixed"
                }}>
                    <TableHeader>
                        <TableCell header={true} className={COLUMN_NAME}>
                            {t("property")}
                        </TableCell>
                        <TableCell header={true} className={COLUMN_ARROW}>
                        </TableCell>
                        <TableCell header={true} className={COLUMN_VALUE}>
                            {t("default_value")}
                        </TableCell>
                    </TableHeader>
                    <TableBody>
                        {destinationProperties &&
                            getAllPropertyKeys(destinationProperties).map((key) => {
                                const property = getPropertyInPath(destinationProperties, key);
                                if (typeof property !== "object" || property === null) {
                                    return null;
                                }
                                if (!["number", "string", "boolean", "map"].includes(property.type)) {
                                    return null;
                                }
                                return <TableRow key={key} style={{ height: "70px" }}>
                                    <TableCell className={COLUMN_NAME}>
                                        <Typography variant={"body2"}>{key}</Typography>
                                    </TableCell>
                                    <TableCell className={COLUMN_ARROW}>
                                        <ChevronRightIcon/>
                                    </TableCell>
                                    <TableCell className={cls(COLUMN_VALUE, key === idColumn && "text-center")}>
                                        <DefaultValuesField property={property}
                                            defaultValue={getIn(importConfig.defaultValues, key)}
                                            onValueChange={(value) => {
                                                const newValues = setIn(importConfig.defaultValues, key, value);
                                                importConfig.setDefaultValues(newValues as Record<string, any>);
                                            }}/>
                                    </TableCell>
                                </TableRow>;
                            }
                            )}
                    </TableBody>
                </Table>
            </ExpandablePanel>
        </>
    );
}

function getAllPropertyKeys(properties: Properties, currentKey?: string): string[] {
    return Object.entries(properties).reduce((acc, [key, property]) => {
        const accumulatedKey = currentKey ? `${currentKey}.${key}` : key;
        if (typeof property !== "function" && property.type === "map" && property.properties) {
            const childProperties = getAllPropertyKeys(property.properties, accumulatedKey);
            return [...acc, ...childProperties];
        }
        return [...acc, accumulatedKey];
    }, [] as string[]);
}

function IdSelectField({
    idColumn,
    headersMapping,
    onChange
}: {
    idColumn?: string,
    headersMapping: Record<string, string | null>;
    onChange: (value: string | null) => void
}) {
    const { t } = useTranslation();
    return <div>
        <Select
            size={"medium"}
            value={idColumn ?? ""}
            fullWidth={true}
            onChange={(event) => {
                const value = event.target.value;
                onChange(value === "__none__" ? null : value);
            }}
            placeholder={t("autogenerate_id")}
            renderValue={(value) => {
                return <Typography variant={"body2"}>
                    {value !== "__none__" ? value : t("autogenerate_id")}
                </Typography>;
            }}
            label={t("id_column_description")}>
            <SelectItem value={"__none__"}>{t("autogenerate_id")}</SelectItem>
            {Object.entries(headersMapping).map(([key, value]) => {
                return <SelectItem key={key} value={key}>{key}</SelectItem>;
            })}
        </Select>
    </div>;
}

function DefaultValuesField({
    property,
    onValueChange,
    defaultValue
}: { property: Property, onValueChange: (value: any) => void, defaultValue?: any }) {
    const { t } = useTranslation();
    const defaultValueLabel = t("default_value");
    // Named fields stay distinguishable from each other — several of these sit
    // in one table, and an aria-label repeated verbatim tells a screen reader
    // nothing about which row it is on.
    //
    // Composed with a separator rather than a phrase: there is no key for the
    // possessive form, and `t` returns the key itself for one that does not
    // exist, so inventing `default_value_for` here would read out the literal
    // string "default_value_for" in every locale, English included.
    const ariaLabel = property.name
        ? `${defaultValueLabel}: ${property.name}`
        : defaultValueLabel;
    if (property.type === "string") {
        return <TextField size={"medium"}
            aria-label={ariaLabel}
            placeholder={defaultValueLabel}
            value={defaultValue ?? ""}
            onChange={(event) => onValueChange(event.target.value || undefined)}/>;
    } else if (property.type === "number") {
        return <TextField size={"medium"}
            type={"number"}
            aria-label={ariaLabel}
            value={defaultValue ?? ""}
            placeholder={defaultValueLabel}
            onChange={(event) => onValueChange(event.target.value || undefined)}/>;
    } else if (property.type === "boolean") {
        return <BooleanSwitchWithLabel
            value={defaultValue ?? null}
            allowIndeterminate={true}
            size={"small"}
            onValueChange={(v: boolean | null) => onValueChange(v === null ? undefined : v)}
            label={defaultValue === undefined
                ? t("do_not_set_value")
                : defaultValue === true
                    ? t("set_value_to_true")
                    : t("set_value_to_false")}
        />
    } else if (property.type === "date") {
        return <DateTimeField
            mode={property.mode ?? "date"}
            aria-label={ariaLabel}
            size={"medium"}
            value={defaultValue ?? undefined}
            onChange={(dateValue: Date | null) => {
                onValueChange(dateValue ?? undefined);
            }}
            clearable={true}
        />
    }

    return null;
}
