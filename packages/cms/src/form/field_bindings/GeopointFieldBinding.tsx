import type { FieldProps } from "@corabase/cms-types";
import type { GeopointProperty } from "@corabase/cms-types";
import React, { useCallback, useEffect, useId, useRef, useState } from "react";
import { IconButton, TextField, Trash2Icon } from "@corabase/ui";

import { FieldHelperText } from "../components/FieldHelperText";
import { LabelWithIcon } from "../components/LabelWithIcon";
import { getIconForProperty } from "../../util/property_utils";
import { useFormPendingEdits, useFormSettled } from "../form_pending_edits";
import { useTranslation } from "@corabase/app";

/** Latitude runs −90…90, longitude −180…180. Anything else is not a place. */
const LAT_RANGE: [number, number] = [-90, 90];
const LNG_RANGE: [number, number] = [-180, 180];

interface Coordinates { latitude: number; longitude: number }

/**
 * Read whatever the driver handed us as a pair of coordinates.
 *
 * A geopoint arrives as a `GeoPoint` instance from the client, but as a plain
 * object once it has been through JSON — and PostGIS-backed rows may present it
 * as `{ x, y }`, where `x` is the longitude. Reading only one of those shapes
 * would render an empty field over data that is actually there.
 */
export function readCoordinates(value: unknown): Coordinates | null {
    if (!value || typeof value !== "object") return null;
    const v = value as Record<string, unknown>;

    const lat = typeof v.latitude === "number" ? v.latitude : (typeof v.y === "number" ? v.y : undefined);
    const lng = typeof v.longitude === "number" ? v.longitude : (typeof v.x === "number" ? v.x : undefined);

    if (typeof lat !== "number" || typeof lng !== "number") return null;
    return { latitude: lat, longitude: lng };
}

const inRange = (n: number, [min, max]: [number, number]) => n >= min && n <= max;

/** Whether the text of one coordinate can never be one: not a number, or off the globe. */
const isInvalid = (text: string, range: [number, number]) =>
    text.trim() !== "" && (!Number.isFinite(Number(text)) || !inRange(Number(text), range));

/** The two inputs' text for a value. */
function textsOf(coordinates: Coordinates | null): { lat: string; lng: string } {
    return {
        lat: coordinates ? String(coordinates.latitude) : "",
        lng: coordinates ? String(coordinates.longitude) : ""
    };
}

/**
 * Field binding for `type: "geopoint"`.
 *
 * The model has defined this type all along and the admin had no way to render
 * it: the widget lookup fell off the end of its chain, logged to the console
 * and returned undefined, so the field simply did not appear on the form. A
 * geopoint column was invisible in the admin panel, and unreachable in the
 * property editor.
 *
 * Two number inputs rather than a map. A map needs a tile provider, which means
 * a network dependency and an API key, and neither belongs in a field binding
 * that has to work offline and in every deployment. Coordinates are typed,
 * pasted and copied far more often than they are dropped on a map.
 *
 * @group Form fields
 */
export function GeopointFieldBinding({
    propertyKey,
    value,
    setValue,
    error,
    showError,
    disabled,
    autoFocus,
    property,
    includeDescription,
    hideLabel,
    size = "large"
}: FieldProps<GeopointProperty>) {
    const { t } = useTranslation();

    const coordinates = readCoordinates(value);

    // Held as text while editing: a half-typed "-" or "12." is not a number
    // yet, and rounding it through `Number` on every keystroke fights the user.
    const errorId = useId();
    const [texts, setTexts] = useState(() => textsOf(coordinates));

    // The coordinates the text was last written as. The text is the user's
    // while it stands for the value: written back from it, `-0` became `0` on
    // the way to `-0.5`.
    const coordinatesKey = JSON.stringify(coordinates);
    const writtenKey = useRef(coordinatesKey);
    useEffect(() => {
        if (coordinatesKey === writtenKey.current) return;
        writtenKey.current = coordinatesKey;
        setTexts(textsOf(coordinates));
    }, [coordinatesKey]);

    const latInvalid = isInvalid(texts.lat, LAT_RANGE);
    const lngInvalid = isInvalid(texts.lng, LNG_RANGE);

    // One side filled and the other still empty is a location half typed, not
    // a location. Written, the empty side would go through `Number("")`, which
    // is 0 and perfectly finite, and drop the point in the Gulf of Guinea.
    const halfEntered = (texts.lat.trim() === "") !== (texts.lng.trim() === "");

    const localError = latInvalid
        ? t("latitude_range", { min: LAT_RANGE[0], max: LAT_RANGE[1] })
        : lngInvalid
            ? t("longitude_range", { min: LNG_RANGE[0], max: LNG_RANGE[1] })
            : halfEntered
                ? t("location_needs_both")
                : undefined;

    const edit = (next: { lat: string; lng: string }) => {
        setTexts(next);
        const lat = next.lat.trim();
        const lng = next.lng.trim();
        // Both empty means "no location", which is different from 0,0 — a real
        // point in the Gulf of Guinea.
        if (lat === "" && lng === "") {
            writtenKey.current = JSON.stringify(null);
            setValue(null);
            return;
        }
        // Text that is no location stays out of the value, and is held back below.
        if (lat === "" || lng === "" || isInvalid(lat, LAT_RANGE) || isInvalid(lng, LNG_RANGE)) return;
        const point = { latitude: Number(lat), longitude: Number(lng) };
        writtenKey.current = JSON.stringify(point);
        setValue(point);
    };

    // A Save does not go ahead without text that could not be written. Refused
    // only then: half typed, it holds up no autosave of another field. A stored
    // value that is out of range is not an edit, and is left alone.
    const stored = textsOf(coordinates);
    const isHeldBack = localError !== undefined && (texts.lat !== stored.lat || texts.lng !== stored.lng);
    const [refused, setRefused] = useState<typeof texts | undefined>(undefined);
    const pendingEdits = useFormPendingEdits();
    const latestPending = { commit: () => setRefused(texts), error: () => refused === texts ? localError : undefined };
    const pendingRef = useRef(latestPending);
    pendingRef.current = latestPending;
    useEffect(() => {
        if (!isHeldBack) return undefined;
        return pendingEdits?.register(propertyKey, {
            commit: () => pendingRef.current.commit(),
            error: () => pendingRef.current.error()
        });
    }, [isHeldBack, pendingEdits, propertyKey]);
    useFormSettled((settled) => {
        if (settled === "discarded") setTexts(stored);
    });

    const handleClear = useCallback((e: React.MouseEvent) => {
        e.stopPropagation();
        e.preventDefault();
        setTexts({ lat: "", lng: "" });
        setValue(null);
    }, [setValue]);

    return (
        <div className="flex flex-col gap-2 w-full">
            {/* Label only, and only when there is one: a row that survives
                `hideLabel` still spends its `mb-1` and the column's `gap-2`, so
                the pair of inputs sat below the control next to them even
                though the two labels were level. */}
            {!hideLabel && <div className="flex items-center justify-between mb-1">
                <LabelWithIcon
                    icon={getIconForProperty(property, "small")}
                    required={property.validation?.required}
                    title={property.name ?? propertyKey}
                />
            </div>}

            {/* Clear sits beside the inputs rather than above them, so
                entering a location does not grow the field by a row and
                knock it out of line with its neighbour. */}
            <div className="flex gap-4 w-full items-center">
                <TextField
                    className="flex-1"
                    size={size}
                    label={t("latitude")}
                    value={texts.lat}
                    autoFocus={autoFocus}
                    disabled={disabled}
                    error={showError ? Boolean(error) || latInvalid : latInvalid}
                    aria-describedby={latInvalid || (showError && error) ? errorId : undefined}
                    onChange={(e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
                        edit({ ...texts, lat: e.target.value });
                    }}
                    placeholder={t("coordinate_example", { value: "41.3874" })}
                    inputClassName="font-mono"
                />
                <TextField
                    className="flex-1"
                    size={size}
                    label={t("longitude")}
                    value={texts.lng}
                    disabled={disabled}
                    error={showError ? Boolean(error) || lngInvalid : lngInvalid}
                    aria-describedby={lngInvalid || (showError && error) ? errorId : undefined}
                    onChange={(e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
                        edit({ ...texts, lng: e.target.value });
                    }}
                    placeholder={t("coordinate_example", { value: "2.1686" })}
                    inputClassName="font-mono"
                />
                {!disabled && (texts.lat || texts.lng) && (
                    <IconButton
                        size="small"
                        onClick={handleClear}
                        className="shrink-0 text-text-secondary dark:text-text-secondary-dark hover:text-red-500 dark:hover:text-red-500"
                        aria-label={t("clear_location")}
                    >
                        <Trash2Icon size={14}/>
                    </IconButton>
                )}
            </div>

            <FieldHelperText
                id={errorId}
                includeDescription={includeDescription}
                showError={showError || Boolean(localError)}
                error={localError || error}
                disabled={disabled}
                property={property}
            />
        </div>
    );
}
