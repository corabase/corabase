
import * as React from "react";
import { DefaultMissingReference } from "../../components/DefaultMissingReference";

import { RowRelation, AdminRow } from "@corabase/cms-types";
import type { PreviewSize } from "../../types/components/PropertyPreviewProps";
import { useCustomizationController, useFetch, ErrorView, useSlotComponent, CollectionScopeProvider, useTranslation } from "@corabase/app";
import { Skeleton } from "@corabase/ui";
import { RowPreviewBinding, EntityPreviewBindingData, EntityPreviewBindingSkeleton, EntityPreviewContainer } from "../../components/EntityPreviewBinding";
import {
    InlineEntityPreview,
    InlineEntityPreviewMissing,
    InlineEntityPreviewSkeleton
} from "../../components/InlineEntityPreview";
import { useEntityPreviewLayout, useIsNestedEntityPreview } from "../../components/EntityPreviewNesting";
import { useCollectionRegistryController } from "../../hooks/navigation/contexts/CollectionRegistryContext";
import type { AdminCollection } from "@corabase/cms-types";

export type RelationPreviewProps = {
    disabled?: boolean;
    relation: RowRelation,
    size?: PreviewSize;
    previewProperties?: string[];
    onClick?: (e: React.SyntheticEvent) => void;
    hover?: boolean;
    includeRowLink?: boolean;
    includeId?: boolean;
    textOnly?: boolean;
};

/**
 * Extract a display name from a plain relation-shaped object that isn't
 * a proper RowRelation instance. Tries common name fields in the
 * entity's values, then falls back to the id.
 */
function extractDisplayFromPlainObject(obj: unknown): string {
    if (!obj || typeof obj !== "object") return "—";
    const record = obj as Record<string, unknown>;

    // Try data.values.{name,title,...} (RowRelation.data is a Entity with .values)
    const data = record.data;
    if (data && typeof data === "object") {
        const dataRecord = data as Record<string, unknown>;
        const values = (dataRecord.values && typeof dataRecord.values === "object")
            ? dataRecord.values as Record<string, unknown>
            : dataRecord;
        const nameFields = ["name", "title", "label", "display_name", "displayName", "email", "username"];
        for (const field of nameFields) {
            const v = values[field];
            if (v && typeof v === "string") return v;
        }
    }

    // Try direct fields on the object itself (some serialization paths flatten the data)
    const directFields = ["name", "title", "label", "display_name", "displayName", "email"];
    for (const field of directFields) {
        const v = record[field];
        if (v && typeof v === "string") return v;
    }

    // Last resort: show the id
    if ("id" in record && record.id != null) return String(record.id);

    return "—";
}

/**
 * @group Preview components
 */
export const RelationPreview = function RelationPreview(props: RelationPreviewProps) {
    const { t } = useTranslation();
    const relation = props.relation;
    const nested = useIsNestedEntityPreview();
    if (!(typeof relation === "object" && "isEntityRelation" in relation && relation.isEntityRelation())) {
        console.warn("Relation preview received value of type", typeof relation);
        if (props.textOnly || nested) {
            const display = extractDisplayFromPlainObject(relation);
            return <span dir="auto" className="truncate">{display}</span>;
        }
        return <EntityPreviewContainer
            onClick={props.onClick}
            size={props.size}>
            <ErrorView error={t("unexpected_value_click_to_edit")}
                tooltip={JSON.stringify(relation)}/>
        </EntityPreviewContainer>;
    }
    return <RelationPreviewInternal {...props}/>;
};


function RelationPreviewInternalInner({
    disabled,
    relation,
    previewProperties,
    size,
    hover,
    onClick,
    includeRowLink = true,
    includeId = true,
    textOnly,
    collection
}: RelationPreviewProps & { collection?: AdminCollection }) {
    const { t } = useTranslation();
    const ResolvedMissingReference = useSlotComponent("row.missing-reference", DefaultMissingReference);
    const nested = useIsNestedEntityPreview();

    if (!collection) {
        if (ResolvedMissingReference !== DefaultMissingReference) {
            return <ResolvedMissingReference path={relation.path}/>;
        } else {
            if (textOnly) {
                return <span>{relation.path}</span>;
            }
            if (nested) {
                return <InlineEntityPreviewMissing label={String(relation.id)}
                    tooltip={t("collection_not_found_path", { path: relation.path })}/>;
            }
            return <EntityPreviewContainer size={size}>
                <ErrorView error={t("collection_not_found_path", { path: relation.path })}/>
            </EntityPreviewContainer>;
        }
    }

    return <RelationPreviewExisting
        relation={relation}
        collection={collection}
        previewProperties={previewProperties}
        size={size}
        disabled={disabled}
        includeRowLink={includeRowLink}
        includeId={includeId}
        onClick={onClick}
        textOnly={textOnly}
        hover={hover}/>
}

function RelationPreviewInternal(props: RelationPreviewProps) {
    const collectionRegistryController = useCollectionRegistryController();
    const collection = collectionRegistryController.getCollection(props.relation.path);

    const content = (
        <RelationPreviewInternalInner
            {...props}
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

function RelationPreviewExisting<M extends Record<string, unknown> = Record<string, unknown>>({
    relation,
    collection,
    previewProperties,
    size,
    disabled,
    includeRowLink,
    includeId,
    onClick,
    hover,
    textOnly
}: RelationPreviewProps & {
    collection: AdminCollection<M>
}) {
    const { t } = useTranslation();

    // admin wire format embeds relation data as { id, path, values }
    const passedEntity = relation.data as AdminRow<M> | undefined;
    const ResolvedEntityPreview = useSlotComponent("row.preview", RowPreviewBinding);
    const customizationController = useCustomizationController();
    const nested = useIsNestedEntityPreview();
    const layout = useEntityPreviewLayout();

    // Nested inside another preview, filling a title slot, or rendered small
    // (a table cell, a list row): one line of text, not a second card. The
    // card only makes sense where there is room for it. See {@link InlineEntityPreview}.
    const inline = nested || Boolean(textOnly) || size === "small";

    const {
        entity,
        dataLoading,
        dataLoadingError
    } = useFetch({
        path: relation.path,
        entityId: passedEntity ? undefined : relation.id,
        collection,
        useCache: true
    });

    // Only what the fetch currently reports. There used to be a module-level
    // Map behind this, written on every successful fetch and never invalidated:
    // when the target row was deleted `useFetch` correctly reported it gone and
    // the card carried on rendering the copy in the Map, so the "missing"
    // branches below were unreachable for anything previewed this session — and
    // the Map outlived a sign-out. `useFetch` keeps its own cache, seeds the
    // first render from it, and clears the entry when the row disappears.
    const usedEntity = passedEntity ?? entity;

    let body: React.ReactNode;

    if (!relation) {
        body = <ErrorView error={t("relation_not_set")}/>;
    } else if (usedEntity && !usedEntity.values) {
        body = <ErrorView error={t("relation_does_not_exist")}
            tooltip={relation.path}/>;
    }

    if (body) {
        if (inline) {
            return <InlineEntityPreviewMissing label={String(relation.id)}
                tooltip={relation.pathWithId}/>;
        }
        return (
            <EntityPreviewContainer onClick={disabled ? undefined : onClick}
                hover={disabled ? undefined : hover}
                size={size}>
                {body}
            </EntityPreviewContainer>
        );
    }

    if (dataLoading && !usedEntity) {
        if (inline) {
            return <InlineEntityPreviewSkeleton/>;
        }
        // The card it will be, so it does not grow when the record arrives;
        // an overridden preview or a table row is the developer's own shape,
        // and the bar stands in for it as before.
        const asCard = layout !== "row" && ResolvedEntityPreview === RowPreviewBinding;
        return (
            <EntityPreviewContainer onClick={disabled ? undefined : onClick}
                hover={disabled ? undefined : hover}
                size={size}>
                {asCard
                    ? <EntityPreviewBindingSkeleton collection={collection}
                        previewKeys={previewProperties}
                        size={size}
                        includeRowLink={includeRowLink}/>
                    : <Skeleton/>}
            </EntityPreviewContainer>
        );
    }

    if (!usedEntity) {
        if (inline) {
            return <InlineEntityPreviewMissing label={String(relation.id)}
                tooltip={t("entity_not_found")}/>;
        }
        return (
            <EntityPreviewContainer onClick={disabled ? undefined : onClick}
                hover={disabled ? undefined : hover}
                size={size}>
                <ErrorView error={t("entity_not_found")}/>
            </EntityPreviewContainer>
        );
    }

    if (inline) {
        return <InlineEntityPreview entity={usedEntity}
            collection={collection}
            disabled={disabled}
            onClick={onClick}
            // In a title slot the row itself is the click target; only a
            // preview nested inside a card opens its own side panel.
            includeRowLink={!textOnly && includeRowLink !== false}/>;
    }

    // A table cell tall enough for more than a line: the record as a row of
    // it, not a card taller than the row. An overridden preview is the
    // developer's own and is drawn as given.
    if (layout === "row" && ResolvedEntityPreview === RowPreviewBinding) {
        return <EntityPreviewBindingData layout={"row"}
            size={size}
            entity={usedEntity}
            collection={collection}
            previewKeys={previewProperties}
            includeRowLink={!disabled && includeRowLink !== false}/>;
    }

    return <ResolvedEntityPreview size={size}
        previewKeys={previewProperties}
        disabled={disabled}
        adminRow={usedEntity}
        collection={collection}
        onClick={onClick}
        includeRowLink={includeRowLink}
        includeId={false}
        hover={hover}/>;

}
