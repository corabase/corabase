import { useEffect, useState } from "react";
import type { FieldProps } from "@corabase/cms";
import type { NumberProperty } from "@corabase/cms-types";
import { TextField, Typography } from "@corabase/ui";

export const formatDuration = (minutes: number) => `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}`;

export function DurationField({ value, setValue, property, disabled, error, showError }: FieldProps<NumberProperty>) {
    const stored = typeof value === "number" ? formatDuration(value) : "";
    const [text, setText] = useState(stored);
    useEffect(() => setText(stored), [stored]);

    const commit = () => {
        const typed = text.trim();
        if (typed === "") return setValue(null);
        const match = /^(\d+):([0-5]\d)$/.exec(typed);
        if (match) setValue(Number(match[1]) * 60 + Number(match[2]));
        else setText(stored);
    };

    return (
        <div className="flex flex-col gap-1">
            <TextField aria-label={property.name} label={property.name} value={text} disabled={disabled}
                onChange={e => setText(e.target.value)} onBlur={commit}/>
            {showError && error && <Typography variant="caption" color="error">{String(error)}</Typography>}
        </div>
    );
}
