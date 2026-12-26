
import { hasRowId } from "../util/identity";
import * as React from "react";
import { useEffect, useMemo } from "react";

import type { PreviewSize } from "../types/components/PropertyPreviewProps";
import { buildEnumLabel, getRowImagePreviewPropertyKey, useTranslation } from "@corabase/app";
import { enumToObjectEntries, AdminRow } from "@corabase/cms-types";
import {
    ArrowRightToLineIcon,
    Chip,
    cls,
    defaultBorderMixin,
    IconButton,
    Skeleton,
    Tooltip,
    Typography
} from "@corabase/ui";
import { PropertyPreview, SkeletonPropertyComponent } from "../preview";
import {
    useAuthController,
    useCustomizationController,
    useData,
    ErrorView
} from "@corabase/app";
import { useAnalyticsController } from "@corabase/app";
import { IconForView } from "@corabase/app";
import { getPropertyInPath } from "../util/property_utils";
import { resolveCollectionSlotKeys } from "./CollectionViewBinding/usePreviewSlots";
import { useRowTitle } from "../hooks/useEntityDisplay";
import { getValueInPath } from "@corabase/utils";
import { useCollectionRegistryController } from "../hooks/navigation/contexts/CollectionRegistryContext";
import { useSidePanel } from "../hooks/useSidePanel";
import { RowPreviewLayout, NestedRowPreviewBoundary } from "./EntityPreviewNesting";
import { isEmptyPreviewValue } from "../preview/util";
import type { AdminCollection, Property } from "@corabase/cms-types";
import { readRenamedProps, type OrOldNames } from "@corabase/cms-types";

/** The names its props had before. */
const ROW = { entity: "adminRow" } as const;

export type RowPreviewBindingProps = {
    size?: PreviewSize,
    actions?: React.ReactNode,
    collection?: AdminCollection,
    hover?: boolean;
    previewKeys?: string[],
    disabled?: boolean,
    /** The record as the admin holds it, `{ id, path, values }`, not the row the server sends. */
    adminRow: AdminRow<any>,
    /** @deprecated Use `adminRow` instead. */
    entity?: AdminRow<any>,
    includeId?: boolean,
    includeTitle?: boolean,
    includeRowLink?: boolean,
    includeImage?: boolean,
    onClick?: (e: React.SyntheticEvent) => void;
    onSidePanelClick?: (entity: AdminRow) => void,
};

export type EntityPreviewBindingDataProps = {
    size?: "smallest" | "small" | "medium" | "large",
    actions?: React.ReactNode,
    collection?: AdminCollection,
    previewKeys?: string[],
    entity: AdminRow<any>,
    onSidePanelClick?: (entity: AdminRow) => void,
    includeId?: boolean,
    includeTitle?: boolean,
    includeRowLink?: boolean,
    includeImage?: boolean,
    /**
     * `row` draws the record as a line of a table row instead of a card: see
     * {@link RowPreviewLayout}. No id, no open button — the title opens the
     * record — and only as many supporting lines as the row has room for.
     */
    layout?: RowPreviewLayout,
};

/**
 * This component contains the main logic and content for displaying a entity preview,
 * without any container wrapper. Used internally by RowPreviewBinding.
 */
export function EntityPreviewBindingData({
    actions,
    collection: collectionProp,
    previewKeys,
    size = "medium",
    includeId = true,
    onSidePanelClick,
    includeTitle = true,
    includeRowLink = true,
    includeImage = true,
    layout = "card",
    entity
}: EntityPreviewBindingDataProps) {
    const { t } = useTranslation();

    const analyticsController = useAnalyticsController();
    const sidePanelController = useSidePanel();

    const collectionRegistryController = useCollectionRegistryController();

    const collection = collectionProp ?? collectionRegistryController.getCollection(entity.path);

    // Above the `!collection` return, because hooks are. `useRowTitle`
    // tolerates a missing collection for exactly this reason.
    const title = useRowTitle({
        collection,
        adminRow: entity
    });

    // What the card says under the title: see `usePreviewCardKeys`.
    const { listProperties } = usePreviewCardKeys(collection, previewKeys);

    if (!collection) {
        return (
            <>
                <ErrorView error={t("collection_not_found_path", { path: entity.path })}/>
            </>
        );
    }

    const titleProperty = includeTitle ? title.source?.key : undefined;
    const imagePropertyKey = includeImage ? getRowImagePreviewPropertyKey(collection) : undefined;
    const imageProperty = imagePropertyKey ? collection.properties[imagePropertyKey] : undefined;
    const ofProp = imageProperty && "of" in imageProperty ? imageProperty.of : undefined;
    const usedImageProperty = ofProp ? (Array.isArray(ofProp) ? ofProp[0] : ofProp) : imageProperty;
    const restProperties = listProperties.filter(p => p !== titleProperty && p !== imagePropertyKey);

    const openInSidePanel = () => {
        onSidePanelClick?.(entity);
        analyticsController.onAnalyticsEvent?.("entity_click_from_reference", {
            path: entity.path,
            entityId: entity.id
        });
        sidePanelController.open({
            id: entity.id,
            path: entity.path,
            collection,
            updateUrl: true
        });
    };

    const imageValue = imagePropertyKey ? getValueInPath(entity.values, imagePropertyKey) : undefined;
    const usedImageValue: unknown = imageProperty !== undefined ? ("of" in imageProperty
        ? (Array.isArray(imageValue) ? imageValue[0] : undefined)
        : imageValue)
        : undefined;

    if (layout === "row")
        return <EntityRowPreviewContent size={size}
            entity={entity}
            collection={collection}
            title={title.value ?? String(entity.id)}
            imageProperty={usedImageProperty}
            imagePropertyKey={imagePropertyKey}
            imageValue={usedImageValue}
            supportingKeys={restProperties}
            onOpen={includeRowLink ? openInSidePanel : undefined}/>;

    return (
        // Everything below renders *inside* this preview: a reference or
        // relation among the preview properties collapses to one line instead
        // of nesting another bordered card with its own id and action button.
        <NestedRowPreviewBoundary>
            {/* `overflow-hidden`: the image slot is a fixed box, and a thumbnail
                that fails to load renders a "file not found" message sized for a
                full preview — which spilled across the title beside it. */}
            <div className={cls("flex shrink-0 overflow-hidden", {
                "w-6 h-6 mx-1 my-0.5": size === "small" || size === "smallest",
                "w-8 h-8 ml-1 mr-2 m-2 self-start": size === "medium",
                "w-10 h-10 ml-2 mr-2 m-2 self-start": size === "large"
            })}>
                {usedImageProperty && usedImageValue ? <PropertyPreview property={usedImageProperty}
                    propertyKey={imagePropertyKey as string}
                    size={"small"}
                    value={usedImageValue}/> : null}
                {(!usedImageProperty || !usedImageValue) ? <IconForView collectionOrView={collection}
                    color={"primary"}
                    size={size}
                    className={"m-auto"}/> : null}
            </div>

            <div
                className={"flex flex-col grow w-full m-1 shrink min-w-0 text-text-primary dark:text-text-primary-dark flex-1 mr-2"}>

                {includeId && (
                    entity
                        ? <div className={"block whitespace-nowrap overflow-hidden truncate"}>
                            <Typography variant={"caption"}
                                color={"disabled"}
                                className={"font-mono"}>
                                {entity.id}
                            </Typography>
                        </div>
                        : <Skeleton/>)}

                {/* A title that came from a property keeps that property's own
                    rendering — an enum stays its coloured chip, a relation stays
                    a link. A computed one is text, because that is all a
                    resolver returns. */}
                {includeTitle && (titleProperty || title.value) && (
                    <div
                        dir={directionOf(titleProperty ? title.source?.value : title.value)}
                        className={"truncate my-0.5 text-left text-sm font-medium text-text-primary dark:text-text-primary-dark"}>
                        {!entity && titleProperty
                            ? <SkeletonPropertyComponent
                                property={getPropertyInPath(collection.properties, titleProperty) as Property}
                                size={"medium"}/>
                            : titleProperty
                                ? <PropertyPreview
                                    propertyKey={titleProperty}
                                    value={title.source?.value}
                                    property={getPropertyInPath(collection.properties, titleProperty) as Property}
                                    size={"medium"}/>
                                : title.value}
                    </div>
                )}

                {restProperties && restProperties.map((key) => {
                    const childProperty = getPropertyInPath(collection.properties, key);
                    if (!childProperty) return null;

                    const valueInPath = getValueInPath(entity.values, key);
                    return (
                        // `truncate` clamps a line of text; it does nothing to a
                        // preview that renders blocks. Custom `admin.Preview`
                        // components can render anything at all, so the height
                        // is capped here as well — a card that loses the tail of
                        // an unusual value beats a card the size of a document.
                        <div key={"ref_prev_" + key}
                            dir={directionOf(valueInPath)}
                            className={cls("truncate text-left min-w-0 max-h-8 overflow-hidden",
                                restProperties.length > 1 ? "my-0.5" : "my-0")}>
                            {
                                entity
                                    ? <PropertyPreview
                                        propertyKey={key as string}
                                        value={valueInPath}
                                        property={childProperty as Property}
                                        size={"small"}/>
                                    : <SkeletonPropertyComponent
                                        property={childProperty as Property}
                                        size={"small"}/>
                            }
                        </div>
                    );
                })}

            </div>

            {entity && includeRowLink &&
                <div className="flex-shrink-0">
                    <Tooltip title={t("see_details_for", { name: String(entity.id) })} className={"shrink-0"}>
                        <IconButton aria-label={t("see_details_for", { name: String(entity.id) })}
                            size={"small"}
                            className={size !== "small" ? "self-start" : ""}
                            onClick={(e) => {
                                e.stopPropagation();
                                e.preventDefault();
                                openInSidePanel();
                            }}>
                            <ArrowRightToLineIcon/>
                        </IconButton>
                    </Tooltip>
                </div>}

            {actions && <div className="flex-shrink-0">{actions}</div>}
        </NestedRowPreviewBoundary>
    );
}

/** A line of text is cut at its own end. Of another value, the layout would turn round. */
function directionOf(value: unknown): "auto" | undefined {
    return typeof value === "string" ? "auto" : undefined;
}

/**
 * A record as a line of a table row: its image, a title that opens it, and the
 * supporting lines that fit — one at `medium`, two at `large`. Supporting
 * values that are empty are skipped rather than drawn as an empty bar, so the
 * line under a name is the first thing the record actually has to say.
 */
function EntityRowPreviewContent({
    size,
    entity,
    collection,
    title,
    imageProperty,
    imagePropertyKey,
    imageValue,
    supportingKeys,
    onOpen
}: {
    size: "smallest" | "small" | "medium" | "large";
    entity: AdminRow<Record<string, unknown>>;
    collection: AdminCollection;
    title: string;
    imageProperty?: Property;
    imagePropertyKey?: string;
    imageValue: unknown;
    supportingKeys: string[];
    onOpen?: () => void;
}) {
    const { t } = useTranslation();
    const maxLines = size === "large" ? 2 : 1;
    const lines = supportingKeys
        .map(key => ({
            key,
            property: getPropertyInPath(collection.properties, key),
            value: getValueInPath(entity.values, key)
        }))
        .filter((line): line is { key: string, property: Property, value: unknown } =>
            Boolean(line.property) && !isEmptyPreviewValue(line.value))
        .slice(0, maxLines);

    const titleNode = <span dir="auto" className={"truncate"}>{title}</span>;

    return (
        <NestedRowPreviewBoundary>
            <div className={"flex items-center gap-2.5 min-w-0 w-full text-left"}>
                {imagePropertyKey && <div className={cls("flex shrink-0 items-center justify-center overflow-hidden rounded-md",
                    size === "large" ? "w-10 h-10" : "w-8 h-8")}>
                    {imageProperty && imageValue
                        ? <PropertyPreview property={imageProperty}
                            propertyKey={imagePropertyKey}
                            size={"small"}
                            value={imageValue}/>
                        : <IconForView collectionOrView={collection}
                            color={"primary"}
                            size={"small"}/>}
                </div>}
                <div className={"flex flex-col min-w-0 flex-1"}>
                    <div className={"flex min-w-0 text-sm font-medium text-text-primary dark:text-text-primary-dark"}>
                        {onOpen
                            ? <Tooltip title={t("see_details_for", { name: title })} asChild={true}>
                                <span role={"button"}
                                    tabIndex={0}
                                    className={"inline-flex min-w-0 max-w-full cursor-pointer hover:underline underline-offset-2"}
                                    // See InlineEntityPreview: a press does not
                                    // move the focus, or a table cell would
                                    // select itself mid-click.
                                    onMouseDown={(event) => event.preventDefault()}
                                    onClick={(event) => {
                                        event.preventDefault();
                                        event.stopPropagation();
                                        onOpen();
                                    }}
                                    onKeyDown={(event) => {
                                        if (event.key !== "Enter" && event.key !== " ") return;
                                        event.preventDefault();
                                        event.stopPropagation();
                                        onOpen();
                                    }}>
                                    {titleNode}
                                </span>
                            </Tooltip>
                            : titleNode}
                    </div>
                    {lines.map(({ key, property, value }) =>
                        <div key={key}
                            dir={directionOf(value)}
                            className={"truncate text-left min-w-0 max-h-5 overflow-hidden text-xs text-text-secondary dark:text-text-secondary-dark"}>
                            <PropertyPreview propertyKey={key}
                                value={value}
                                property={property}
                                size={"small"}/>
                        </div>)}
                </div>
            </div>
        </NestedRowPreviewBoundary>
    );
}

/**
 * What a card says under its title, and the property its title would come
 * from — one answer for the card and for the skeleton standing in for it, so
 * the two always have the same lines.
 *
 * A stated list wins outright — `previewProperties` is the one place a
 * developer says "show these", and nothing here is allowed to second-guess
 * it. Failing that, the card fills the same slots as every other surface
 * that renders one record in a row: a supporting line and a status. It used
 * to take the first few properties in declaration order instead, which is
 * how an author card ended up rendering an entire Markdown biography.
 */
function usePreviewCardKeys(collection: AdminCollection | undefined, previewKeys: string[] | undefined) {
    const authController = useAuthController();
    const customizationController = useCustomizationController();
    const statedKeys = previewKeys ?? (collection?.previewProperties as string[] | undefined);
    return useMemo(() => {
        if (!collection) return { listProperties: [], titleKey: undefined };
        const slotKeys = resolveCollectionSlotKeys(
            collection as AdminCollection<Record<string, unknown>>,
            authController,
            customizationController.propertyConfigs);
        const listProperties = statedKeys && statedKeys.length > 0
            ? statedKeys.filter(key => getPropertyInPath(collection.properties, key))
            : [slotKeys.subtitleKey, slotKeys.statusKey].filter(Boolean) as string[];
        return { listProperties, titleKey: slotKeys.titleKey };
    }, [statedKeys, collection, authController, customizationController.propertyConfigs]);
}

/**
 * A card that has not loaded yet, drawn as the card it will be: the image
 * slot, a title, one placeholder per line the card will show and the open
 * button's room. A single bar in a 48px box grew to the full card when the
 * record arrived and pushed everything under it down.
 *
 * Which lines a card shows is known before its record is — they come from
 * the collection, not the values — so the count is right whatever the
 * collection declares. Each placeholder sits in the line's own wrapper with
 * the line's own type, and an enum's is a chip, so a line is as tall
 * loading as loaded without any height written down here.
 */
export function EntityPreviewBindingSkeleton({
    collection,
    previewKeys,
    size = "medium",
    includeTitle = true,
    includeImage = true,
    includeRowLink = true
}: {
    collection: AdminCollection,
    previewKeys?: string[],
    size?: "smallest" | "small" | "medium" | "large",
    includeTitle?: boolean,
    includeImage?: boolean,
    includeRowLink?: boolean
}) {
    const { t } = useTranslation();
    const { listProperties, titleKey } = usePreviewCardKeys(collection, previewKeys);
    const imagePropertyKey = includeImage ? getRowImagePreviewPropertyKey(collection) : undefined;
    const lines = listProperties.filter(key => key !== (includeTitle ? titleKey : undefined) && key !== imagePropertyKey);

    return (
        <>
            <div className={cls("flex shrink-0 overflow-hidden", {
                "w-6 h-6 mx-1 my-0.5": size === "small" || size === "smallest",
                "w-8 h-8 ml-1 mr-2 m-2 self-start": size === "medium",
                "w-10 h-10 ml-2 mr-2 m-2 self-start": size === "large"
            })}>
                {imagePropertyKey
                    ? <Skeleton className={"w-full h-full"}/>
                    : <IconForView collectionOrView={collection}
                        color={"primary"}
                        size={size}
                        className={"m-auto"}/>}
            </div>

            <div className={"flex flex-col grow w-full m-1 shrink min-w-0 text-text-primary dark:text-text-primary-dark flex-1 mr-2"}
                aria-busy={true}>
                {includeTitle && (
                    <div className={"truncate my-0.5 text-sm font-medium"}>
                        {"\u200b"}<Skeleton className={"inline-block align-middle"} width={160}/>
                    </div>
                )}
                {lines.map(key => {
                    const property = getPropertyInPath(collection.properties, key);
                    if (!property) return null;
                    return (
                        <div key={"ref_prev_" + key}
                            className={cls("truncate text-left min-w-0 max-h-8 overflow-hidden",
                                lines.length > 1 ? "my-0.5" : "my-0")}>
                            <SkeletonCardLine property={property as Property}/>
                        </div>
                    );
                })}
            </div>

            {includeRowLink &&
                <div className="flex-shrink-0" aria-hidden={true}>
                    <IconButton size={"small"}
                        aria-label={t("see_details")}
                        tabIndex={-1}
                        disabled={true}
                        className={cls("invisible", size !== "small" ? "self-start" : "")}>
                        <ArrowRightToLineIcon/>
                    </IconButton>
                </div>}
        </>
    );
}

/** One card line, loading: a chip for an enum, as the loaded line draws it, else a bar in a line of text. */
function SkeletonCardLine({ property }: { property: Property }) {
    const enumValues = (property.type === "string" || property.type === "number") ? property.enum : undefined;
    if (enumValues) {
        const [first] = enumToObjectEntries(enumValues);
        return (
            <Chip size={"small"}>
                <span className={"invisible"}>{first ? buildEnumLabel(first) : "\u00a0"}</span>
            </Chip>
        );
    }
    return (
        <span className={"text-sm"}>
            {"\u200b"}<Skeleton className={"inline-block align-middle"} width={120}/>
        </span>
    );
}

export function EntityPreviewBindingWithId({
    entityId,
    path,
    ...props
}: Omit<RowPreviewBindingProps, "row"> & {
    entityId: string | number;
    path: string;
    databaseId?: string;
}) {
    const { t } = useTranslation();

    const [entity, setEntity] = React.useState<AdminRow | undefined>();
    const [dataLoading, setDataLoading] = React.useState(false);
    const dataClient = useData();

    useEffect(() => {
        let isMounted = true;
        if (!hasRowId(entityId) || !path) {
            setEntity(undefined);
            return;
        }
        const fetchOne = async () => {
            setDataLoading(true);
            try {
                const fetchedEntity = await dataClient.table(path).findById(entityId);
                if (isMounted) {
                    setEntity(fetchedEntity);
                }
            } catch (error) {
                console.error("Error fetching entity:", error);
                if (isMounted) {
                    setEntity(undefined);
                }
            } finally {
                if (isMounted) {
                    setDataLoading(false);
                }
            }
        }

        fetchOne();

        return () => {
            isMounted = false;
        }
    }, [entityId, path]);

    if (dataLoading && !entity) {
        return (
            <EntityPreviewContainer
                hover={props.hover}
                size={props.size}>
                <Skeleton/>
            </EntityPreviewContainer>
        );
    }

    if (!entity) {
        return (
            <EntityPreviewContainer
                hover={props.hover}
                size={props.size}>
                <div className={"text-text-secondary dark:text-text-secondary-dark"}>
                    {t("entity_not_found")}
                </div>
            </EntityPreviewContainer>
        );
    }

    return <EntityPreviewBindingData
        {...props}
        entity={entity}/>;
}

/**
 * This view is used to display a preview of a entity.
 * It is used by default in reference fields and whenever a reference is displayed.
 */
export function RowPreviewBinding(given: OrOldNames<RowPreviewBindingProps, typeof ROW>) {
    const {
        actions,
        disabled,
        hover,
        collection,
        previewKeys,
        onClick,
        size = "medium",
        includeId = true,
        includeTitle = true,
        includeRowLink = true,
        includeImage = true,
        onSidePanelClick,
        adminRow: entity
    } = readRenamedProps<RowPreviewBindingProps>("RowPreviewBinding", given, ROW);

    return (
        <EntityPreviewContainer
            onClick={disabled ? undefined : onClick}
            hover={disabled ? undefined : hover}
            size={size}>
            <EntityPreviewBindingData
                actions={actions}
                collection={collection}
                previewKeys={previewKeys}
                size={size}
                includeId={includeId}
                includeTitle={includeTitle}
                includeRowLink={includeRowLink}
                includeImage={includeImage}
                onSidePanelClick={onSidePanelClick}
                entity={entity}
            />
        </EntityPreviewContainer>
    );
}

export type EntityPreviewContainerProps = {
    children: React.ReactNode;
    hover?: boolean;
    fullwidth?: boolean;
    size?: PreviewSize;
    className?: string;
    style?: React.CSSProperties;
    onClick?: (e: React.SyntheticEvent) => void;
};

export const EntityPreviewContainer = React.forwardRef<HTMLDivElement, EntityPreviewContainerProps>(({
    children,
    hover,
    onClick,
    size = "medium",
    style,
    className,
    fullwidth = true,
    ...props
}, ref) => {
    return <div
        ref={ref}
        tabIndex={onClick ? 0 : undefined}
        style={style}
        className={cls(
            "bg-surface-card",
            // On the shared 28/32/40/48 control scale. `44px` was between two
            // steps of it, so a reference in a form was 4px short of the field
            // next to it and their boxes never quite agreed.
            size === "small" ? "min-h-[32px]" : "min-h-[48px]",
            fullwidth ? "w-full" : "",
            "items-center overflow-hidden",
            hover ? "hover:bg-surface-hover group-hover:bg-surface-hover" : "",
            size === "small" ? "p-1" : "px-2 py-1",
            "flex border rounded-lg",
            onClick ? "cursor-pointer" : "",
            defaultBorderMixin,
            className)}
        role={onClick ? "button" : undefined}
        onClick={(event) => {
            if (onClick) {
                event.preventDefault();
                onClick(event);
            }
        }}
        onKeyDown={(event) => {
            // Keys on a control inside bubble here too, and are its own.
            if (onClick && event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) {
                event.preventDefault();
                onClick(event);
            }
        }}
        {...props}>
        {children}
    </div>;
});

EntityPreviewContainer.displayName = "EntityPreviewContainer";
