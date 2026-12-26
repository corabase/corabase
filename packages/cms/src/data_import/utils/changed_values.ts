import { GeoPoint, type Properties, type Property, RowReference, RowRelation, Vector } from "@corabase/cms-types";
import { deepEqual } from "fast-equals";

function isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Date);
}

function isLink(property: Property | undefined): boolean {
    return property?.type === "relation" || property?.type === "reference";
}

/** The key of the row a relation or a reference points at, as text: a file has no other. */
function linkedKey(value: unknown): unknown {
    const key = value instanceof RowRelation || value instanceof RowReference || (isObject(value) && "id" in value) ? value.id : value;
    return typeof key === "number" ? String(key) : key;
}

/** A value as an exported file shows it, for comparing: no classes, and no difference a file cannot hold. */
function asInFile(value: unknown, property: Property | undefined): unknown {
    if (value === undefined || value === null) return null;
    if (isLink(property)) {
        // The rows a relation links have no order.
        return Array.isArray(value) ? value.map(linkedKey).map(String).sort() : linkedKey(value);
    }
    if (value instanceof Date) return value.getTime();
    if (property?.type === "date" && typeof value === "string") {
        const time = new Date(value).getTime();
        return Number.isNaN(time) ? value : time;
    }
    if (value instanceof Vector) return value.value;
    if (value instanceof GeoPoint) return { latitude: value.latitude, longitude: value.longitude };
    if (Array.isArray(value)) {
        const of = property?.type === "array" ? property.of : undefined;
        // An item nobody filled in and an empty one are the same blank cell.
        return value.map((item, index) => item === "" ? null : asInFile(item, Array.isArray(of) ? of[index] : of));
    }
    if (isObject(value)) {
        const properties: Properties | undefined = property?.type === "map" ? property.properties : undefined;
        return Object.fromEntries(Object.entries(value)
            .filter(([, child]) => child !== undefined)
            .map(([key, child]) => [key, asInFile(child, properties && Object.hasOwn(properties, key) ? properties[key] : undefined)]));
    }
    return value;
}

function isSame(a: unknown, b: unknown, property: Property | undefined): boolean {
    return deepEqual(asInFile(a, property), asInFile(b, property));
}

/**
 * The parts of a map a file carries in columns of their own (`address.city`),
 * put into the stored map. The keys the file has no column for stay.
 *
 * @param splitColumns the columns that carry a part of a map, by property path
 */
function mergeParts(stored: Record<string, unknown>,
    given: Record<string, unknown>,
    property: Property | undefined,
    path: string,
    splitColumns: readonly string[]): Record<string, unknown> {
    const properties: Properties | undefined = property?.type === "map" ? property.properties : undefined;
    const merged = { ...stored };
    for (const [key, value] of Object.entries(given)) {
        const childPath = `${path}.${key}`;
        const child = properties && Object.hasOwn(properties, key) ? properties[key] : undefined;
        const before = stored[key];
        if (isObject(value) && isObject(before) && splitColumns.some(column => column.startsWith(`${childPath}.`))) {
            merged[key] = mergeParts(before, value, child, childPath, splitColumns);
        } else if (!isSame(value, before, child)) {
            merged[key] = value;
        }
    }
    return merged;
}

/**
 * What importing `given` over a stored row changes.
 *
 * A file holds less than the database: a date to the millisecond, a number to
 * what a double holds, a map without the keys the schema does not name. Written
 * back whole, a file nobody had edited changed all of those. A value the file
 * shows as it is stored is not written, and one that arrives in parts is put
 * into what is stored.
 */
export function changedValues(stored: Record<string, unknown>,
    given: Record<string, unknown>,
    properties: Properties,
    splitColumns: readonly string[] = []): Record<string, unknown> {
    const changed: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(given)) {
        const property = Object.hasOwn(properties, key) ? properties[key] : undefined;
        const before = stored[key];
        const next = isObject(value) && isObject(before) && splitColumns.some(column => column.startsWith(`${key}.`))
            ? mergeParts(before, value, property, key, splitColumns)
            : value;
        if (!isSame(next, before, property)) changed[key] = next;
    }
    return changed;
}
