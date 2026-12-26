
type RowCustomView<M extends Record<string, unknown> = Record<string, unknown>> = { key: string; [key: string]: unknown };
import { getCollectionPathsCombinations, removeInitialAndTrailingSlashes } from "./navigation_utils";
import { splitDataPath } from "@corabase/common";
import { getSubcollections } from "@corabase/cms-types";
import type { AdminCollection } from "@corabase/cms-types";
import { withOldNames } from "@corabase/cms-types";

const ROW_ID = { entityId: "rowId" } as const;

/**
 * What a path of the admin's leads to, one entry for each step.
 *
 * @outsidePromise How the admin panel reads its own addresses.
 */
export type NavigationViewInternal<M extends Record<string, unknown> = Record<string, unknown>> =
    | NavigationViewRowInternal<M>
    | NavigationViewCollectionInternal<M>
    | NavigationViewRowCustomInternal<M>;

/** @outsidePromise How the admin panel reads its own addresses. */
export interface NavigationViewRowInternal<M extends Record<string, unknown>> {
    type: "entity";
    rowId: string | number;
    /** @deprecated Use `rowId` instead. */
    entityId: string | number;
    slug: string;
    path: string;
    parentCollection: AdminCollection<M>;
}

/** @outsidePromise How the admin panel reads its own addresses. */
export interface NavigationViewCollectionInternal<M extends Record<string, unknown>> {
    type: "collection";
    id: string;
    slug: string;
    path: string;
    collection: AdminCollection<M>;
}

/** @outsidePromise How the admin panel reads its own addresses. */
export interface NavigationViewRowCustomInternal<M extends Record<string, unknown>> {
    type: "custom_view";
    slug: string;
    path: string;
    rowId: string | number;
    /** @deprecated Use `rowId` instead. */
    entityId: string | number;
    view: RowCustomView<M>;
}

export function getNavigationEntriesFromPath(props: {
    path: string,
    collections: AdminCollection[] | undefined,
    currentFullPath?: string,
    contextEntityViews?: RowCustomView[]
}): NavigationViewInternal[] {

    const {
        path,
        collections = [],
        currentFullPath
    } = props;

    const subpaths = removeInitialAndTrailingSlashes(path).split("/");
    const subpathCombinations = getCollectionPathsCombinations(subpaths);

    const result: NavigationViewInternal[] = [];
    for (let i = 0; i < subpathCombinations.length; i++) {
        const subpathCombination = subpathCombinations[i];

        const collection = collections && collections.find((entry) => entry.slug === subpathCombination);

        if (collection) {
            const collectionPath = currentFullPath && currentFullPath.length > 0
                ? (currentFullPath + "/" + collection.slug)
                : collection.slug;
            result.push({
                type: "collection",
                id: collection.slug,
                slug: collectionPath,
                path: collectionPath,
                collection
            });
            const restOfThePath = removeInitialAndTrailingSlashes(removeInitialAndTrailingSlashes(path).replace(subpathCombination, ""));
            const nextSegments = restOfThePath.length > 0 ? restOfThePath.split("/") : [];
            if (nextSegments.length > 0) {
                const [entityId] = splitDataPath(nextSegments[0]);
                const path = collectionPath + "/" + nextSegments[0];
                result.push(withOldNames("getNavigationEntriesFromPath", {
                    type: "entity",
                    rowId: entityId,
                    slug: collectionPath,
                    path,
                    parentCollection: collection
                }, ROW_ID));
                if (nextSegments.length > 1) {
                    const newPath = nextSegments.slice(1).join("/");
                    if (!collection) {
                        throw Error("collection not found resolving path: " + collection);
                    }
                    const rowViews = collection.rowViews;
                    const customView = rowViews && rowViews
                        .map((entry) => resolveRowView(entry, props.contextEntityViews))
                        .filter((v): v is RowCustomView => v != null)
                        .find((entry) => entry.key === newPath);
                    const subcollections = getSubcollections(collection);
                    if (customView) {
                        result.push(withOldNames("getNavigationEntriesFromPath", {
                            type: "custom_view",
                            slug: collectionPath,
                            rowId: entityId,
                            path: path + "/" + customView.key,
                            view: customView
                        }, ROW_ID));
                    } else if (subcollections) {
                        result.push(...getNavigationEntriesFromPath({
                            path: newPath,
                            collections: subcollections,
                            currentFullPath: path,
                            contextEntityViews: props.contextEntityViews
                        }));
                    }
                }
            }
            break;
        }

    }
    return result;
}

function resolveRowView(entityView: string | RowCustomView, contextEntityViews?: RowCustomView[]): RowCustomView | undefined {
    if (typeof entityView === "string") {
        return contextEntityViews?.find((entry) => entry.key === entityView);
    } else {
        return entityView;
    }
}
