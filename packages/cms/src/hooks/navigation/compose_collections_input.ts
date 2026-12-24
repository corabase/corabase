import type { CollectionConfigsBuilder } from "@corabase/cms-types";
import type { CollectionSources } from "./compose_collections";
import { registeredCollection } from "./registered_collection";

const loadComposer = () => import("./compose_collections");

/**
 * Asks for the composer without waiting for it, so that it travels beside the
 * tables rather than after them. One that did not load is asked for again, and
 * reported, when it is needed.
 */
export function preloadComposer(): void {
    loadComposer().catch(() => undefined);
}

/**
 * `composeCollections` as the builder the navigation resolves, so a slug
 * collision becomes the navigation's loading error, shown with what collided,
 * rather than a crash of the whole panel.
 */
export function composeCollectionsInput(sources: CollectionSources): CollectionConfigsBuilder {
    return async () => {
        // Loaded with the first resolution rather than with the shell: the
        // projector and the customization merge are not needed to paint the
        // login screen.
        const { composeCollections } = await loadComposer();
        return composeCollections(sources).map(registeredCollection);
    };
}
