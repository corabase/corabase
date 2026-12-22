import type { FieldPreviewProps } from "@corabase/cms-types";
import { Typography } from "@corabase/ui";
import { formatDuration } from "./DurationField";

export function DurationPreview({ value }: FieldPreviewProps) {
    return <Typography variant="body2">{typeof value === "number" ? formatDuration(value) : "—"}</Typography>;
}
