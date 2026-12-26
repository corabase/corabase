import type { CorabaseTranslations } from "@corabase/cms-types";
import { enStart } from "./en_start";
import { enStudio } from "./en_studio";

/**
 * English baseline translations for @corabase/app.
 *
 * This is the single source of truth for all default UI strings, in two files:
 *
 * - `en_studio.ts`: a `studio_…` text that only a Studio tool shows;
 * - `en_start.ts`: every other one. It comes with the first load.
 *
 * test/english-texts-split.test.ts says when a text is in the wrong one.
 * Override any key via the `translations` prop on Corabase entry-point components.
 *
 * @group Core
 */
export const en: CorabaseTranslations = {
    ...enStart,
    ...enStudio
};
