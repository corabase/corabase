import type { FieldProps } from "@corabase/cms-types";
import type { MapProperty } from "@corabase/cms-types";
import React, { useEffect, useRef, useState, useId } from "react";

import { ArrayContainer } from "../../components/ArrayContainer";
import { FieldHelperText } from "../components/FieldHelperText";
import { FieldGroup } from "../components/FieldGroup";
import { LabelWithIcon } from "../components/LabelWithIcon";
import {
    BooleanSwitchWithLabel,
    Button,
    ChevronDownIcon,
    cls,
    DateTimeField,
    defaultBorderMixin,
    ExpandablePanel,
    IconButton,
    iconSize,
    Menu,
    MenuItem,
    MinusIcon,
    PlusIcon,
    TextField,
    Typography
} from "@corabase/ui";
import { getIconForProperty } from "../../util/property_utils";
import { useCustomizationController, useTranslation } from "@corabase/app";
import { getIn } from "@corabase/forms";
import { useFormPendingEdits, useFormSettled } from "../form_pending_edits";
import { useTextThatIsNoNumber } from "../useTextThatIsNoNumber";
import { getDefaultValueFortype, DataType, GeoPoint } from "@corabase/cms-types";

type MapEditViewRowState = [number, {
    key: string,
    type: DataType
}];

/**
 * Field that allows edition of key value pairs.
 *
 * @group Form fields
 */
export function KeyValueFieldBinding({
                                         propertyKey,
                                         value,
                                         showError,
                                         error,
                                         disabled,
                                         property,
                                         setValue,
                                         minimalistView,
                                         includeDescription,
                                         underlyingValueHasChanged,
                                         autoFocus,
                                         context
                                     }: FieldProps<MapProperty>) {
    const errorId = useId();
    const describedBy = showError && error ? errorId : undefined;

    const expanded = (property.admin?.expanded === undefined ? true : property.admin?.expanded) || autoFocus;

    if (!property.keyValue) {
        throw Error(`Your property ${propertyKey} needs to have the 'keyValue' prop in order to use this field binding`);
    }

    const initialValues = getIn(context.formex.initialValues, propertyKey) as Record<string, unknown> | undefined;

    const mapFormView = <MapEditView value={value ?? undefined}
                                     setValue={setValue}
                                     disabled={disabled}
                                     propertyKey={propertyKey}
                                     onPendingKeyChange={(pending) => {
                                         // A key being typed is an edit, though
                                         // no value holds it yet. Taken back, the
                                         // form compares its values again.
                                         if (pending) context.formex.setDirty(true);
                                         else context.formex.setFieldValue(propertyKey, value);
                                     }}
                                     initialValue={initialValues}
                                     fieldName={property.name ?? propertyKey}/>;

    const title = <LabelWithIcon
        propertyKey={propertyKey}
        icon={getIconForProperty(property, "small")}
        required={property.validation?.required}
        title={property.name ?? propertyKey}
        className={"text-text-secondary dark:text-text-secondary-dark"}/>;

    return (
        <>

            <FieldGroup name={property.name ?? propertyKey} describedBy={describedBy}>
                {!minimalistView && <ExpandablePanel initiallyExpanded={expanded}
                                                     title={title}
                                                     innerClassName={"px-2 md:px-4 pb-2 md:pb-4 pt-1 md:pt-2"}>{mapFormView}</ExpandablePanel>}

                {minimalistView && mapFormView}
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

interface MapEditViewParams<T extends Record<string, unknown>> {
    value?: T;
    initialValue?: T;
    setValue: (value: (T | null)) => void;
    /** The form's field these entries are in, however deep. */
    propertyKey: string,
    /** Called when a row starts to hold a key it has not written, and when that key is taken back. */
    onPendingKeyChange: (pending: boolean) => void,
    fieldName?: string,
    disabled?: boolean
}

function MapEditView<T extends Record<string, unknown>>({
                                                            value,
                                                            initialValue,
                                                            setValue,
                                                            propertyKey,
                                                            onPendingKeyChange,
                                                            fieldName,
                                                            disabled
                                                        }: MapEditViewParams<T>) {
    const [internalState, setInternalState] = React.useState<MapEditViewRowState[]>(
        Object.keys(initialValue ?? {}).map((key) => [getRandomId(), {
            key,
            type: gettype(initialValue?.[key]) ?? "string"
        }])
    );
    const { t } = useTranslation();

    useEffect(() => {
        const currentKeys = internalState.map(([id, { key }]) => key);
        const newKeys = Object.entries(value ?? {}).filter(([key, v]) => v !== undefined).map(([key]) => key);
        const keysToAdd = newKeys.filter((key) => !currentKeys.includes(key));
        // A row without a name yet is the form's alone: it is not in the value.
        const keysToRemove = currentKeys.filter((key) => key !== "" && !newKeys.includes(key));
        const newRowIds = [...internalState];
        keysToAdd.forEach((key) => {
            newRowIds.push([getRandomId(), {
                key,
                type: gettype(value?.[key]) ?? "string"
            }]);
        });
        keysToRemove.forEach((key) => {
            const index = newRowIds.findIndex(([id, { key: k }]) => k === key);
            newRowIds.splice(index, 1);
        });
        setInternalState(newRowIds);
    }, [value]);

    // A row without a name is an edit, and the form's values do not hold it.
    useFormSettled((settled) => {
        if (settled === "discarded") setInternalState(rows => rows.filter(([, { key }]) => key !== ""));
    });

    const updatetype = (id: number, type: DataType) => {
        if (!id) {
            console.warn("No key selected for data type update");
            return;
        }
        setInternalState(internalState.map((row) => {
            if (row[0] === id) {
                return [row[0], {
                    key: row[1].key,
                    type
                }];
            }
            return row;
        }));
        // A row with no key yet is not in the value, and choosing its type does
        // not put it there: `{ "": … }` would be saved as an entry under the
        // empty key.
        const key = internalState.find((row) => row[0] === id)?.[1].key;
        if (!key) return;
        setValue({
            ...(value ?? {} as T),
            [key]: getDefaultValueFortype(type)
        })
    };

    return <div className="py-1 flex flex-col gap-1">
        {internalState
            .map(([id, {
                    key: fieldKey,
                    type
                }], index) => {
                    const entryValue = fieldKey ? value?.[fieldKey] : "";
                    const isKeyTaken = (newKey: string) =>
                        ownEntry(value, newKey) !== undefined
                        || internalState.some(([rowId, row]) => rowId !== id && row.key === newKey);
                    const onFieldKeyChange = (newKey: string) => {

                        setInternalState(internalState.map((currentId) => {
                            if (currentId[0] === id) {
                                return [id, {
                                    key: newKey,
                                    type: currentId[1].type
                                }];
                            }
                            return currentId;
                        }));

                        const newValue = { ...(value ?? {}) } as T;
                        if (typeof initialValue === "object" && Object.hasOwn(initialValue, fieldKey)) {
                            (newValue as Record<string, unknown>)[fieldKey] = undefined; // set to undefined to remove from the object, the driver will remove it from the backend
                        } else {
                            delete (newValue as Record<string, unknown>)[fieldKey];
                        }
                        setValue({
                            ...newValue,
                            [newKey]: entryValue
                        });
                    };
                    return <MapKeyValueRow id={id}
                                           key={id}
                                           fieldKey={fieldKey}
                                           value={value ?? {} as T}
                                           onDeleteClick={() => {
                                               const newValue = { ...(value ?? {}) as T };
                                               if (initialValue && Object.hasOwn(initialValue, fieldKey)) {
                                                   (newValue as Record<string, unknown>)[fieldKey] = undefined;
                                               } else {
                                                   delete (newValue as Record<string, unknown>)[fieldKey];
                                               }
                                               setInternalState(internalState.filter((currentId) => currentId[0] !== id));
                                               setValue({
                                                   ...newValue
                                               });
                                           }}
                                           propertyKey={propertyKey}
                                           isKeyTaken={isKeyTaken}
                                           onPendingKeyChange={onPendingKeyChange}
                                           onFieldKeyChange={onFieldKeyChange}
                                           setValue={setValue}
                                           entryValue={entryValue}
                                           type={type}
                                           disabled={disabled}
                                           updatetype={updatetype}/>;
                }
            )}

        <Button variant={"text"}
                size={"small"}
                className="w-full"
                disabled={disabled}
                startIcon={<PlusIcon/>}
                onClick={(e) => {
                    e.preventDefault();
                    // Only a row: written into the value as `{ "": null }`, a
                    // record saved before the key was named stored an entry
                    // under the empty key.
                    setInternalState([...internalState, [getRandomId(), {
                        key: "",
                        type: "string"
                    }]]);
                }
                }>
            {fieldName ? t("add_to_field", { fieldName }) : t("add")}
        </Button>

    </div>;
}

function MapKeyValueRow<T extends Record<string, unknown>>({
                                                               id,
                                                               fieldKey,
                                                               value,
                                                               propertyKey,
                                                               isKeyTaken,
                                                               onPendingKeyChange,
                                                               onFieldKeyChange,
                                                               onDeleteClick,
                                                               setValue,
                                                               entryValue,
                                                               type,
                                                               updatetype,
                                                               disabled
                                                           }: {
    id: number,
    fieldKey: string,
    value: T,
    propertyKey: string,
    isKeyTaken: (newKey: string) => boolean,
    onPendingKeyChange: (pending: boolean) => void,
    onFieldKeyChange: (newKey: string) => void,
    onDeleteClick: () => void,
    setValue: (value: (T | null)) => void,
    entryValue: unknown,
    type: DataType,
    disabled?: boolean,
    updatetype: (id: number, type: DataType) => void
}) {

    const { locale } = useCustomizationController();
    const { t } = useTranslation();

    // The key as typed. It names the entry when the field is left, on Enter,
    // or when the form is saved: under every prefix of it on the way there,
    // the row became the stored entry with that key, and deleting or renaming
    // the row did it to that entry.
    const [typedKey, setTypedKey] = useState(fieldKey);
    // The typed key once another entry was found to have it. Not said of one
    // still being typed: `en` is on the way to `en-US`.
    const [refusedKey, setRefusedKey] = useState<string | undefined>(undefined);
    useEffect(() => {
        setTypedKey(fieldKey);
        setRefusedKey(undefined);
    }, [fieldKey]);

    const keyErrorId = useId();
    const isPending = typedKey !== fieldKey;
    const keyError = isPending && refusedKey === typedKey && isKeyTaken(typedKey)
        ? t("key_value_duplicate_key", { key: typedKey })
        : undefined;
    // An unwritten key takes no value: there is nothing to put it under. One
    // that can be written is, by the blur that moves the focus to the value.
    const valueDisabled = disabled || !typedKey || (isPending && isKeyTaken(typedKey));

    const commitKey = () => {
        if (!isPending) return;
        if (typedKey === "") {
            // An entry keeps the key it has; the row's own button removes it.
            setTypedKey(fieldKey);
            onPendingKeyChange(false);
            return;
        }
        if (isKeyTaken(typedKey)) {
            setRefusedKey(typedKey);
            return;
        }
        onFieldKeyChange(typedKey);
    };

    const pendingEdits = useFormPendingEdits();
    const latestPending = { commit: commitKey, error: () => keyError };
    const pendingRef = useRef(latestPending);
    pendingRef.current = latestPending;
    useEffect(() => {
        if (!isPending) return undefined;
        return pendingEdits?.register(propertyKey, {
            commit: () => pendingRef.current.commit(),
            error: () => pendingRef.current.error()
        });
    }, [isPending, pendingEdits, propertyKey]);
    useFormSettled((settled) => {
        if (settled !== "discarded") return;
        setTypedKey(fieldKey);
        setRefusedKey(undefined);
    });

    function buildInput(entryValue: unknown, fieldKey: string, type: DataType) {
        if (type === "number") {
            return <NumberEntryInput
                propertyKey={propertyKey}
                label={fieldKey ? `${t("value")}: ${fieldKey}` : t("value")}
                value={entryValue}
                disabled={valueDisabled}
                setValue={(number) => {
                    setValue({
                        ...value,
                        [fieldKey]: number
                    });
                }}/>;
        } else if (type === "string") {
            return <TextField
                key={type}
                aria-label={fieldKey ? `${t("value")}: ${fieldKey}` : t("value")}
                placeholder={t("value_placeholder")}
                value={entryValue as string | number | undefined}
                type="text"
                size={"medium"}
                disabled={valueDisabled}
                onChange={(event) => {
                    setValue({
                        ...value,
                        [fieldKey]: event.target.value
                    });
                }}/>;
        } else if (type === "date") {
            return <DateTimeField value={entryValue as Date | null | undefined}
                                  aria-label={fieldKey ? `${t("value")}: ${fieldKey}` : t("value")}
                                  size={"medium"}
                                  locale={locale}
                                  disabled={valueDisabled}
                                  onChange={(date) => {
                                      setValue({
                                          ...value,
                                          [fieldKey]: date
                                      });
                                  }}/>;
        } else if (type === "boolean") {
            return <BooleanSwitchWithLabel value={entryValue as boolean | null}
                                           aria-label={fieldKey ? `${t("value")}: ${fieldKey}` : t("value")}
                                           size={"medium"}
                                           position={"start"}
                                           disabled={valueDisabled}
                                           onValueChange={(newValue) => {
                                               setValue({
                                                   ...value,
                                                   [fieldKey]: newValue
                                               });
                                           }}/>;
        } else if (type === "array") {
            const arrayValue = (entryValue as string[]) || [];
            return <div
                className={cls(defaultBorderMixin, "ml-2 pl-2 border-l border-solid")}>
                <ArrayContainer value={arrayValue}
                                newDefaultEntry={""}
                                droppableId={id.toString()}
                                addLabel={fieldKey ? t("add_to_field", { fieldName: fieldKey }) : t("add")}
                                size={"small"}
                                disabled={valueDisabled}
                                canAddElements={true}
                                onValueChange={(newValue) => {
                                    setValue({
                                        ...value,
                                        [fieldKey]: newValue
                                    });
                                }}
                                buildEntry={({
                                                 index,
                                                 internalId
                                             }) => {
                                    return <ArrayKeyValueRow
                                        index={index}
                                        id={internalId}
                                        value={arrayValue[index]}
                                        disabled={valueDisabled}
                                        propertyKey={propertyKey}
                                        onPendingKeyChange={onPendingKeyChange}
                                        setValue={(newValue) => {
                                            const newArrayValue: unknown[] = [...arrayValue];
                                            newArrayValue[index] = newValue;
                                            setValue({
                                                ...value,
                                                [fieldKey]: newArrayValue
                                            });
                                        }}
                                    />
                                }}/>
            </div>;
        } else if (type === "map") {
            return <div
                className={cls(defaultBorderMixin, "ml-2 pl-2 border-l border-solid")}>
                <MapEditView value={entryValue as Record<string, unknown> | undefined}
                             propertyKey={propertyKey}
                             onPendingKeyChange={onPendingKeyChange}
                             fieldName={fieldKey}
                             disabled={valueDisabled}
                             setValue={(updatedValue) => {
                                 setValue({
                                     ...value,
                                     [fieldKey]: updatedValue
                                 });
                             }}/>
            </div>;
        } else {
            return <Typography
                variant={"caption"}>
                {t("data_type_not_supported", { dataType: type })}
            </Typography>;
        }
    }

    function doUpdatetype(type: DataType) {
        updatetype(id, type);
    }

    return (<>
            <Typography key={id.toString()}
                        component={"div"}
                        className="font-mono flex flex-row gap-1">
                <div className="w-[300px] max-w-[30%]">
                    <TextField
                        value={typedKey}
                        error={keyError !== undefined}
                        aria-describedby={keyError ? keyErrorId : undefined}
                        aria-label={t("key")}
                        placeholder={t("key_placeholder")}
                        disabled={disabled || (entryValue !== undefined && entryValue !== null && entryValue !== "")}
                        size={"medium"}
                        onChange={(event) => {
                            setTypedKey(event.target.value);
                            const willBePending = event.target.value !== fieldKey;
                            if (willBePending || isPending) onPendingKeyChange(willBePending);
                        }}
                        onBlur={commitKey}
                        onKeyDown={(event) => {
                            // Enter names the entry; pressed again it is the
                            // form's own. Not the one that ends a composition.
                            if (event.key !== "Enter" || event.nativeEvent.isComposing || !isPending) return;
                            event.preventDefault();
                            commitKey();
                        }}/>
                </div>

                <div className="grow">
                    {(type !== "map" && type !== "array") && buildInput(entryValue, fieldKey, type)}
                </div>
                <div className={"flex flex-col"}>
                    <Menu
                        trigger={<IconButton aria-label={t("change_value_type")} size={"smallest"} disabled={disabled}>
                            <ChevronDownIcon size={iconSize.small}/>
                        </IconButton>}
                    >
                        <MenuItem dense
                                  onClick={() => doUpdatetype("string")}>{t("string")}</MenuItem>
                        <MenuItem dense
                                  onClick={() => doUpdatetype("number")}>{t("number")}</MenuItem>
                        <MenuItem dense
                                  onClick={() => doUpdatetype("boolean")}>{t("boolean")}</MenuItem>
                        <MenuItem dense
                                  onClick={() => doUpdatetype("date")}>{t("date")}</MenuItem>
                        <MenuItem dense
                                  onClick={() => doUpdatetype("map")}>{t("map")}</MenuItem>
                        <MenuItem dense
                                  onClick={() => doUpdatetype("array")}>{t("array")}</MenuItem>
                    </Menu>

                    <IconButton aria-label={t("delete")}
                                size={"smallest"}
                                disabled={disabled}
                                onClick={onDeleteClick}>
                        <MinusIcon size={iconSize.smallest}/>
                    </IconButton>
                </div>
            </Typography>

            {keyError && <Typography id={keyErrorId} variant="caption" color="error" component="div" role="alert">{keyError}</Typography>}

            {(type === "map" || type === "array") && buildInput(entryValue, fieldKey, type)}

        </>

    );
}

/** A number of a map or of a list in one. What is typed and is no number stays out of the value, and holds the save. */
function NumberEntryInput({ propertyKey, label, value, disabled, setValue }: {
    /** The form's field the number is in, however deep. */
    propertyKey: string,
    label: string,
    value: unknown,
    disabled?: boolean,
    setValue: (value: number | null) => void
}) {
    const { t } = useTranslation();
    const errorId = useId();
    const { notANumber, onNumberInput, onNumberBlur } = useTextThatIsNoNumber(propertyKey, value, () => setValue(null));
    return <>
        <TextField
            aria-label={label}
            aria-describedby={notANumber.error ? errorId : undefined}
            placeholder={t("value_placeholder")}
            value={notANumber.held ? "" : value as string | number | undefined}
            type="number"
            size="medium"
            disabled={disabled}
            error={notANumber.error !== undefined}
            onInput={onNumberInput}
            onBlur={onNumberBlur}
            onChange={(event) => {
                if (event.target.validity.badInput) return;
                const number = parseFloat(event.target.value);
                setValue(Number.isNaN(number) ? null : number);
            }}/>
        {notANumber.error && <Typography id={errorId} variant="caption" color="error" component="div" role="alert">{notANumber.error}</Typography>}
    </>;
}

function ArrayKeyValueRow<T>({
                                 id,
                                 index,
                                 value,
                                 propertyKey,
                                 onPendingKeyChange,
                                 setValue,
                                 disabled
                             }: {
    id: number,
    index: number,
    value: T,
    propertyKey: string,
    onPendingKeyChange: (pending: boolean) => void,
    setValue: (value: T | null) => void,
    disabled?: boolean,
}) {
    const { t } = useTranslation();

    const { locale } = useCustomizationController();
    const [selectedtype, setSelectedtype] = useState<DataType>(gettype(value) ?? "string");

    function doUpdatetype(type: DataType) {
        setSelectedtype(type);
    }

    function buildInput(entryValue: unknown, type: DataType) {
        if (type === "number") {
            return <NumberEntryInput
                propertyKey={propertyKey}
                label={`${t("value")} ${index + 1}`}
                value={entryValue}
                disabled={disabled}
                setValue={(number) => setValue(number as T | null)}/>;
        } else if (type === "string") {
            return <TextField value={entryValue as string | number | undefined}
                              aria-label={`${t("value")} ${index + 1}`}
                              type="text"
                              size={"medium"}
                              disabled={disabled}
                              onChange={(event) => {
                                  setValue(event.target.value as T);
                              }}/>;
        } else if (type === "date") {
            return <DateTimeField value={entryValue as Date | null | undefined}
                                  aria-label={`${t("value")} ${index + 1}`}
                                  size={"medium"}
                                  locale={locale}
                                  disabled={disabled}
                                  onChange={(date) => {
                                      setValue(date as T);
                                  }}/>;
        } else if (type === "boolean") {
            return <BooleanSwitchWithLabel value={entryValue as boolean | null}
                                           aria-label={`${t("value")} ${index + 1}`}
                                           size={"small"}
                                           position={"start"}
                                           disabled={disabled}
                                           onValueChange={(v) => {
                                               setValue(v as T);
                                           }}/>;
        } else if (type === "array") {
            return <Typography variant={"caption"}>
                {t("arrays_of_arrays_not_supported")}
            </Typography>;
        } else if (type === "map") {
            const mapValue = (entryValue && typeof entryValue === "object") ? (entryValue as Record<string, unknown>) : undefined;
            return <div className={cls(defaultBorderMixin, "ml-2 pl-2 border-l border-solid")}>
                <MapEditView value={mapValue}
                             propertyKey={propertyKey}
                             onPendingKeyChange={onPendingKeyChange}
                             disabled={disabled}
                             setValue={(updatedValue) => {
                                 setValue(updatedValue as T | null);
                             }}/>
            </div>;
        } else {
            return <Typography
                variant={"caption"}>
                {t("data_type_not_supported", { dataType: type })}
            </Typography>;
        }
    }

    return (<>
            <Typography key={id.toString()}
                        component={"div"}
                        className="font-mono flex min-h-12 flex-row gap-1 items-center">

                <div className="grow">
                    {selectedtype !== "map" && buildInput(value, selectedtype)}
                </div>

                <Menu
                    trigger={<IconButton aria-label={t("change_value_type")} size={"small"}
                                         disabled={disabled}
                                         className="h-7 w-7">
                        <ChevronDownIcon/>
                    </IconButton>}>
                    <MenuItem dense
                              onClick={() => doUpdatetype("string")}>{t("string")}</MenuItem>
                    <MenuItem dense
                              onClick={() => doUpdatetype("number")}>{t("number")}</MenuItem>
                    <MenuItem dense
                              onClick={() => doUpdatetype("boolean")}>{t("boolean")}</MenuItem>
                    <MenuItem dense
                              onClick={() => doUpdatetype("map")}>{t("map")}</MenuItem>
                    <MenuItem dense
                              onClick={() => doUpdatetype("date")}>{t("date")}</MenuItem>
                </Menu>

            </Typography>

            {selectedtype === "map" && buildInput(value, selectedtype)}

        </>

    );
}

/** The entry under `key`; not what every object answers to, as `constructor`. */
function ownEntry(value: Record<string, unknown> | undefined, key: string): unknown {
    return value && Object.hasOwn(value, key) ? value[key] : undefined;
}

function getRandomId() {
    return Math.floor(Math.random() * Math.floor(Number.MAX_SAFE_INTEGER));
}

function gettype(value: unknown): DataType | undefined {
    if (typeof value === "string" || value === null) {
        return "string";
    } else if (typeof value === "number") {
        return "number";
    } else if (typeof value === "boolean") {
        return "boolean";
    } else if (Array.isArray(value)) {
        return "array";
    } else if (value instanceof Date) {
        return "date";
    } else if (value && typeof value === "object" && "isEntityReference" in value && typeof (value as Record<string, unknown>).isEntityReference === "function" && (value as Record<string, (...args: unknown[]) => unknown>).isEntityReference()) {
        return "reference";
    } else if (value instanceof GeoPoint) {
        return "geopoint";
    } else if (typeof value === "object") {
        return "map";
    }

    return undefined;
}
