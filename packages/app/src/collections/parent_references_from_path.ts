import { getCollectionPathsCombinations, removeInitialAndTrailingSlashes } from "./navigation_utils";
import { splitDataPath } from "@corabase/common";
import { getSubcollections, RowReference } from "@corabase/cms-types";
import type { AdminCollection } from "@corabase/cms-types";

export function getParentReferencesFromPath(props: {
    path: string,
    collections: AdminCollection[] | undefined,
    currentFullPath?: string,
}): RowReference[] {

    const {
        path,
        collections = [],
        currentFullPath
    } = props;

    const subpaths = removeInitialAndTrailingSlashes(path).split("/");
    const subpathCombinations = getCollectionPathsCombinations(subpaths);

    const result: RowReference[] = [];
    for (let i = 0; i < subpathCombinations.length; i++) {
        const subpathCombination = subpathCombinations[i];

        const collection: AdminCollection | undefined = collections && collections.find((entry) => entry.slug === subpathCombination);

        // If we find a collection, we add the reference and continue
        if (collection) {
            const collectionPath = currentFullPath && currentFullPath.length > 0
                ? (currentFullPath + "/" + collection.slug) // Use the current full path if provided
                : collection.slug;

            const restOfThePath = removeInitialAndTrailingSlashes(removeInitialAndTrailingSlashes(path).replace(subpathCombination, ""));
            const nextSegments = restOfThePath.length > 0 ? restOfThePath.split("/") : [];
            if (nextSegments.length > 0) {
                const [entityId] = splitDataPath(nextSegments[0]);
                const path = collectionPath + "/" + nextSegments[0];
                result.push(new RowReference({ id: entityId,
path: collectionPath }));
                if (nextSegments.length > 1) {
                    const newPath = nextSegments.slice(1).join("/");
                    if (!collection) {
                        throw Error("collection not found resolving path: " + collection);
                    }
                    if (getSubcollections(collection).length > 0) {
                        result.push(...getParentReferencesFromPath({
                            path: newPath,
                            collections: getSubcollections(collection),
                            currentFullPath: path
                        }));
                    }
                }
            }
            break;
        }

    }
    return result;
}
