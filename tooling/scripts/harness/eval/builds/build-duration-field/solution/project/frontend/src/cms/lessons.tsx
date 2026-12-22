import { customizeTable } from "@corabase/cms";
import { DurationField } from "../fields/DurationField";
import { DurationPreview } from "../fields/DurationPreview";

export const lessonsCms = customizeTable("lessons", {
    fields: { minutes: { Field: DurationField, Preview: DurationPreview } }
});
