import type { FieldProps } from "@corabase/cms-types";
import type { ArrayProperty, StringProperty } from "@corabase/cms-types";
import React, { useCallback, useState, useId } from "react";

import { StorageConfig } from "@corabase/cms-types";
import type { PreviewSize } from "../../types/components/PropertyPreviewProps";
import { useDropzone } from "react-dropzone";
import { FieldHelperText } from "../components/FieldHelperText";
import { LabelWithIcon } from "../components/LabelWithIcon";

import { isDisabled, isReadOnly } from "@corabase/app";
import { getIconForProperty } from "../../util/property_utils";
import { useAuthController, useSnackbarController, useStorageSource, useTranslation } from "@corabase/app";
import { StorageSourceContext } from "@corabase/app";
import {
    closestCenter,
    DndContext,
    DragEndEvent,
    DragStartEvent,
    KeyboardSensor,
    PointerSensor,
    useSensor,
    useSensors
} from "@dnd-kit/core";
import {
    horizontalListSortingStrategy,
    SortableContext,
    sortableKeyboardCoordinates,
    useSortable
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { StorageFieldItem, useStorageUploadController } from "@corabase/app";
import { StorageUploadProgress } from "../components/StorageUploadProgress";
import { StorageItemPreview } from "../components/StorageItemPreview";
import { fileRejectionMessages } from "../../util/file_rejections";
import {
    cls,
    fieldBackgroundDisabledMixin,
    fieldBackgroundHoverMixin,
    fieldBackgroundMixin,
    Typography,
    useUiLabels
} from "@corabase/ui";

// Height comes from the thumbnails now. It used to be a flat `min-h-[254px]`
// on top of another 250px inside, so a field holding one small image
// reserved close to 300px of the form for mostly empty space.
// One fixed height for the whole zone — 126px of preview row, 34px of hint,
// and the padding between. Pinned on the root rather than on the children
// because the hint reflows once files exist ("Drag to reorder"), and any
// content-driven height makes a filled field taller than the same field
// empty. Extra thumbnails scroll horizontally instead of growing it.
const dropZoneClasses = "box-border relative pt-[2px] items-center border border-transparent outline-none rounded-lg duration-200 ease-[cubic-bezier(0.4,0,0.2,1)] focus:border-primary";
const disabledClasses = fieldBackgroundDisabledMixin;
const nonActiveDropClasses = fieldBackgroundHoverMixin
const activeDropClasses = "pt-0 border-2 border-solid"
const acceptDropClasses = "transition-colors duration-200 ease-[cubic-bezier(0,0,0.2,1)] border-2 border-solid border-green-500"
const rejectDropClasses = "transition-colors duration-200 ease-[cubic-bezier(0,0,0.2,1)] border-2 border-solid border-red-500"

export function StorageUploadFieldBinding({
                                              propertyKey,
                                              value,
                                              setValue,
                                              error,
                                              showError,
                                              autoFocus,
                                              minimalistView,
                                              property,
                                              includeDescription,
                                              hideLabel,
                                              context,
                                              isSubmitting,
                                              disabled: disabledProp
                                          }: FieldProps<StringProperty | ArrayProperty>) {
    const errorId = useId();
    const describedBy = showError && error ? errorId : undefined;

    const authController = useAuthController();

    const storageSource = useStorageSource();
    const disabled = Boolean(disabledProp || isReadOnly(property) || isDisabled(property) || isSubmitting || context.disabled);

    const {
        internalValue,
        setInternalValue,
        onFilesAdded,
        storage,
        onFileUploadComplete,
        storagePathBuilder,
        multipleFilesSupported,
        resolvedStorageSource
    } = useStorageUploadController({
        entityValues: context.values,
        entityId: context.id,
        path: context.path,
        collectionSlug: context.collection?.slug,
        property,
        propertyKey,
        value: value as string | string[] | null,
        storageSource,
        disabled,
        onChange: setValue
    });

    return (

        <>

            {!minimalistView && !hideLabel &&
                <LabelWithIcon
                    propertyKey={propertyKey}
                    icon={getIconForProperty(property, "small")}
                    required={property.validation?.required}
                    title={property.name ?? propertyKey}
                    className={"h-8 text-text-secondary dark:text-text-secondary-dark ml-3.5"}/>}

            <StorageSourceContext.Provider value={resolvedStorageSource}>
                <StorageUpload
                    aria-label={property.name ?? propertyKey}
                    aria-describedby={describedBy}
                    value={internalValue}
                    name={propertyKey}
                    disabled={disabled}
                    autoFocus={autoFocus ?? false}
                    property={property}
                    onChange={setValue}
                    setInternalValue={setInternalValue}
                    onFilesAdded={onFilesAdded}
                    onFileUploadComplete={onFileUploadComplete}
                    storagePathBuilder={storagePathBuilder}
                    storage={storage}
                    multipleFilesSupported={multipleFilesSupported}/>
            </StorageSourceContext.Provider>

            <FieldHelperText id={errorId}
                includeDescription={includeDescription}
                             showError={showError}
                             error={error}
                             disabled={disabled}
                             property={property}/>

        </>
    );
}

interface SortableStorageItemProps {
    id: number;
    entry: StorageFieldItem;
    property: StringProperty;
    name: string;
    metadata?: Record<string, unknown>;
    storagePathBuilder: (file: File) => string;
    onFileUploadComplete: (uploadedPath: string, entry: StorageFieldItem, fileMetadata?: Record<string, unknown>) => Promise<void>;
    onClear: (clearedStoragePathOrDownloadUrl: string) => void;
    disabled: boolean;
    isSortable: boolean; // Kept for consistency, though dnd-kit handles sortability via context
}

function SortableStorageItem({
                                 id,
                                 entry,
                                 property,
                                 metadata,
                                 storagePathBuilder,
                                 onFileUploadComplete,
                                 onClear,
                                 disabled
                             }: SortableStorageItemProps) {

    const {
        attributes,
        listeners,
        setNodeRef,
        transform,
        transition,
        isDragging
    } = useSortable({ id });

    const style: React.CSSProperties = {
        transform: CSS.Transform.toString(transform),
        transition,
        zIndex: isDragging ? 100 : undefined
    };

    const getImageSizeNumber = (previewSize: PreviewSize): number => {
        switch (previewSize) {
            case "small":
                return 40;
            case "medium":
                return 118;
            case "large":
                return 220;
            default:
                return 118;
        }
    };

    let child: React.ReactNode;
    if (entry.storagePathOrDownloadUrl) {
        child = (
            <StorageItemPreview
                name={`storage_preview_${entry.storagePathOrDownloadUrl}`}
                property={property}
                disabled={disabled}
                value={entry.storagePathOrDownloadUrl}
                onRemove={() => onClear(entry.storagePathOrDownloadUrl!)}
                size={entry.size as PreviewSize}/>
        );
    } else if (entry.file) {
        child = (
            <StorageUploadProgress
                entry={entry}
                metadata={metadata}
                storagePath={storagePathBuilder(entry.file)}
                onFileUploadComplete={onFileUploadComplete}
                imageSize={getImageSizeNumber(entry.size as PreviewSize)}
                simple={false}
            />
        );
    }

    return (
        <div
            ref={setNodeRef}
            style={style}
            {...attributes}
            {...listeners}
            // No vertical margin: the strip already pads itself, and `m-1` made
            // each item 8px taller than the row's content box — enough to make a
            // field holding one image scroll vertically behind a hidden
            // scrollbar. `shrink-0` keeps thumbnails square once there are more
            // of them than fit across.
            className={cls("rounded-md shrink-0")}
            tabIndex={-1}
        >
            {child}
        </div>
    );
}

function FileDropComponent({
                               storage,
                               disabled,
                               onFilesAdded,
                               multipleFilesSupported,
                               autoFocus,
                               internalValue,
                               property,
                               onClear,
                               metadata,
                               storagePathBuilder,
                               onFileUploadComplete,
                               name,
                               helpText,
                               ariaLabel,
                               ariaDescribedBy,
                               isDndItemDragging
                           }: {
    storage: StorageConfig,
    disabled: boolean,
    onFilesAdded: (acceptedFiles: File[]) => Promise<void>,
    multipleFilesSupported: boolean,
    autoFocus: boolean,
    internalValue: StorageFieldItem[],
    property: StringProperty,
    onClear: (clearedStoragePathOrDownloadUrl: string) => void,
    metadata?: Record<string, unknown>,
    storagePathBuilder: (file: File) => string,
    onFileUploadComplete: (uploadedPath: string, entry: StorageFieldItem, fileMetadata?: Record<string, unknown>) => Promise<void>,
    name: string,
    helpText: string,
    ariaLabel?: string,
    ariaDescribedBy?: string,
    isDndItemDragging?: boolean
}) {

    const { t } = useTranslation();
    const snackbarContext = useSnackbarController();

    const {
        getRootProps,
        getInputProps,
        isDragActive, // This is for files dragged from OS
        isDragAccept,
        isDragReject
    } = useDropzone({
            accept: storage.acceptedFiles ? storage.acceptedFiles.reduce((acc, ext) => ({
                ...acc,
                [ext]: []
            }), {}) : undefined,
            disabled: disabled || isDndItemDragging,
            // react-dropzone defaults to `multiple: true`, so a
            // `type: "string"` property with a storage config offered a picker
            // that took several files, uploaded the first, and never mentioned
            // the rest — one thumbnail, one 201, and the others gone without a
            // word. The field holds one path; the picker should ask for one.
            multiple: multipleFilesSupported,
            noDragEventsBubbling: true,
            maxSize: storage.maxSize,
            onDrop: onFilesAdded,
            onDropRejected: (fileRejections) => {
                console.error("Files refused: ", fileRejections);
                for (const message of fileRejectionMessages(fileRejections, t, storage.maxSize)) {
                    snackbarContext.open({ type: "error", message });
                }
            }
        }
    );

    const singleFilled = !multipleFilesSupported && internalValue.length > 0;

    return (
        <div
            {...getRootProps()}
            // Pressing it opens the file picker. With files in it, it holds
            // their own buttons, which a button cannot.
            role={internalValue.length > 0 ? "group" : "button"}
            aria-label={ariaLabel}
            aria-describedby={ariaDescribedBy}
            aria-disabled={disabled || undefined}
            className={cls(
                fieldBackgroundMixin,
                disabled ? fieldBackgroundDisabledMixin : fieldBackgroundHoverMixin,
                disabled ? "text-surface-accent-600 dark:text-surface-accent-500" : "",
                dropZoneClasses,
                singleFilled ? "flex flex-row items-center min-h-[112px] py-2 px-3 gap-3" : "h-[172px] flex flex-col justify-center",
                {
                    [nonActiveDropClasses]: !isDragActive,
                    [activeDropClasses]: isDragActive, // OS file drag active
                    [rejectDropClasses]: isDragReject, // OS file drag reject
                    [acceptDropClasses]: isDragAccept, // OS file drag accept
                    [disabledClasses]: disabled || isDndItemDragging // Visually disable if internal drag
                })}
        >
            <div
                className={cls("flex items-center gap-2 no-scrollbar",
                    singleFilled ? "shrink-0" : "p-1 px-3",
                    // Horizontal only. `overflow-auto` scrolls both axes, so any
                    // pixel of vertical overflow turned the field into a
                    // scrollable box with nothing visible to scroll to.
                    multipleFilesSupported && internalValue.length ? "overflow-x-auto overflow-y-hidden w-full" : "",
                    singleFilled ? "" : (internalValue.length ? "h-[126px]" : "")
                )}
            >
                <input
                    autoFocus={autoFocus}
                    {...getInputProps({ disabled, "aria-label": t("upload_file") })}/>

                {internalValue.map((entry) => (
                    <SortableStorageItem
                        key={entry.id}
                        id={entry.id}
                        entry={entry}
                        property={property}
                        name={name}
                        metadata={metadata}
                        storagePathBuilder={storagePathBuilder}
                        onFileUploadComplete={onFileUploadComplete}
                        onClear={onClear}
                        disabled={disabled}
                        isSortable={multipleFilesSupported}
                    />
                ))}

                {/* Placeholder for empty dropzone text is handled by the outer Typography */}
            </div>

            <div
                className={cls(
                    "box-border flex items-center",
                    singleFilled
                        ? "flex-1 min-w-0 justify-start text-left"
                        : "mx-3 mb-2.5 h-[34px] justify-center text-center"
                )}>
                <Typography align={singleFilled ? "left" : "center"}
                            variant={"caption"}
                            color={"disabled"}
                            className={disabled ? "text-surface-accent-600 dark:text-surface-accent-500" : ""}>
                    {/* A disabled field takes no file, so it offers none. */}
                    {singleFilled ? (disabled ? null : t("drag_drop_replace")) : helpText}
                </Typography>
            </div>
        </div>
    );
}

export interface StorageUploadProps {
    value: StorageFieldItem[];
    setInternalValue: (v: StorageFieldItem[]) => void;
    name: string;
    property: StringProperty | ArrayProperty;
    onChange: (value: string | string[] | null) => void;
    multipleFilesSupported: boolean;
    autoFocus: boolean;
    disabled: boolean;
    storage: StorageConfig;
    onFilesAdded: (acceptedFiles: File[]) => Promise<void>; // Updated from useStorageUploadController
    storagePathBuilder: (file: File) => string;
    onFileUploadComplete: (uploadedPath: string, entry: StorageFieldItem, fileMetadata?: Record<string, unknown>) => Promise<void>;
    /** Names the drop zone, which takes the focus. */
    "aria-label"?: string;
    /** The id of the text that describes it: the error under the field. */
    "aria-describedby"?: string;
}

export function StorageUpload({
                                  "aria-label": ariaLabel,
                                  "aria-describedby": ariaDescribedBy,
                                  property,
                                  name,
                                  value, // This is internalValue from useStorageUploadController
                                  setInternalValue,
                                  onChange,
                                  multipleFilesSupported,
                                  onFileUploadComplete,
                                  disabled,
                                  onFilesAdded,
                                  autoFocus,
                                  storage,
                                  storagePathBuilder
                              }: StorageUploadProps) {

    if (multipleFilesSupported) {
        const arrayProperty = property as ArrayProperty;
        if (arrayProperty.of) {
            if (Array.isArray(arrayProperty.of)) {
                throw Error("Storage field using array must be of data type string");
            }
            if (arrayProperty.of.type !== "string") {
                throw Error("Storage field using array must be of data type string");
            }
        } else {
            throw Error("Storage field using array must be of data type string");
        }
    }

    const metadata: Record<string, unknown> | undefined = storage?.metadata;
    const [isDndItemDragging, setIsDndItemDragging] = useState(false);

    const moveItem = useCallback((fromIndex: number, toIndex: number) => {
        if (!multipleFilesSupported || fromIndex === toIndex) return;
        const newValue = [...value];
        const item = newValue[fromIndex];
        newValue.splice(fromIndex, 1);
        newValue.splice(toIndex, 0, item);
        setInternalValue(newValue);
        const fieldValue = newValue
            .filter(e => !!e.storagePathOrDownloadUrl)
            .map(e => e.storagePathOrDownloadUrl as string);
        onChange(fieldValue);
    }, [multipleFilesSupported, onChange, setInternalValue, value]);

    const sensors = useSensors(
        useSensor(PointerSensor, {
            activationConstraint: {
                distance: 5 // Start dragging after 5px movement
            }
        }),
        useSensor(KeyboardSensor, {
            coordinateGetter: sortableKeyboardCoordinates
        })
    );

    const handleDragStart = useCallback((event: DragStartEvent) => {
        setIsDndItemDragging(true);
    }, []);

    const handleDragEnd = useCallback((event: DragEndEvent) => {
        setIsDndItemDragging(false);
        const {
            active,
            over
        } = event;
        if (over && active.id !== over.id) {
            const oldIndex = value.findIndex(item => item.id === active.id);
            const newIndex = value.findIndex(item => item.id === over.id);
            if (oldIndex !== -1 && newIndex !== -1) {
                moveItem(oldIndex, newIndex);
            }
        }
    }, [value, moveItem]);

    const onClear = useCallback((clearedStoragePathOrDownloadUrl: string) => {
        let newValue: StorageFieldItem[];
        if (multipleFilesSupported) {
            newValue = value.filter(v => v.storagePathOrDownloadUrl !== clearedStoragePathOrDownloadUrl);
            onChange(newValue.filter(v => !!v.storagePathOrDownloadUrl).map(v => v.storagePathOrDownloadUrl as string));
        } else {
            newValue = [];
            onChange(null);
        }
        setInternalValue(newValue);
    }, [value, multipleFilesSupported, onChange, setInternalValue]);

    const { t } = useTranslation();
    // Said aloud: on the page a preview takes the place of the shimmering box.
    const [uploaded, setUploaded] = useState<string | undefined>(undefined);
    const onUploaded: typeof onFileUploadComplete = async (uploadedPath, entry, fileMetadata) => {
        await onFileUploadComplete(uploadedPath, entry, fileMetadata);
        setUploaded(entry.fileName ?? entry.file?.name);
    };
    const uploadedStatus = <span role="status" className="sr-only">
        {uploaded !== undefined && t("file_uploaded_named", { name: uploaded })}
    </span>;
    const { dragInstructions } = useUiLabels();
    const helpText = multipleFilesSupported
        ? t("drag_drop_multiple")
        : t("drag_drop_single");

    const renderProperty: StringProperty = multipleFilesSupported
        ? (property as ArrayProperty).of as StringProperty
        : property as StringProperty;

    const fileDropProps = {
        storage,
        disabled,
        onFilesAdded,
        multipleFilesSupported,
        autoFocus,
        internalValue: value, // Pass current internalValue
        property: renderProperty,
        onClear,
        metadata,
        storagePathBuilder,
        onFileUploadComplete: onUploaded,
        name,
        helpText,
        ariaLabel,
        ariaDescribedBy,
        isDndItemDragging // Pass this down
    };

    if (multipleFilesSupported) {
        return (
            <DndContext
                accessibility={{ screenReaderInstructions: { draggable: dragInstructions } }}
                sensors={sensors}
                collisionDetection={closestCenter}
                onDragStart={handleDragStart}
                onDragEnd={handleDragEnd}
            >
                <SortableContext items={(value ?? []).map(v => v.id)} strategy={horizontalListSortingStrategy}>
                    <FileDropComponent {...fileDropProps}/>
                </SortableContext>
                {uploadedStatus}
            </DndContext>
        );
    } else {
        // For single file, no D&D context is needed
        return <>
            <FileDropComponent {...fileDropProps} isDndItemDragging={false}/>
            {uploadedStatus}
        </>;
    }
}
