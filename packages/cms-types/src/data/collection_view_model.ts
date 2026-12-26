/**
 * The admin's view model of the rows the data layer serves.
 *
 * `@corabase/common`'s data layer (`buildCorabaseData`, `wrapAsAdminRowData`)
 * serves rows as the wire has them; the panel registers the conversions its
 * collections need through `AdminRowDataOptions` — built here from a collection
 * resolver by {@link collectionAdminRowDataOptions}.
 *
 * @module
 */
import { JUNCTION_PIVOT_KEY } from "@corabase/types";
import { RowReference, RowRelation, GeoPoint, Vector } from "../types/entity_values";
import { type CollectionConfig, isPostgresCollectionConfig } from "../types/collections";
import { toWireKey } from "@corabase/utils";
import {
    buildCompositeId,
    type PrimaryKeyInfo
} from "@corabase/common";
import {
    type AdminRowDataOptions
} from "./entity_data";
import {
    resolvePrimaryKeys
} from "../util/collection_keys";
import {
    fieldKeyForColumn,
    resolveCollectionRelations
} from "../util/collection_relations";
import { routeCrossSourceReferences, storeCrossSourceReferences } from "./cross_source_references";

/** A collection's config by slug — the admin's registry. */
export type CollectionResolver = (slug: string) => CollectionConfig | undefined;

/**
 * `AdminRowDataOptions` for the admin: rows addressed by their collection's
 * declared key, converted to the collection's view model on the way in;
 * on the way out, cross-source references stored as ids and — towards a
 * server, over `client.data` — the view model turned back into the wire values
 * the REST API documents ({@link viewModelToWire}), filters included. Every hook resolves
 * the collection when asked, not up front: the data layer is created by
 * `Corabase`, which sits above the admin that owns the collections.
 */
export function collectionAdminRowDataOptions(
    resolveCollection: CollectionResolver,
    options: Pick<AdminRowDataOptions, "resolveDataPath" | "resolveAccessor"> = {}
): AdminRowDataOptions {
    const viewModelOf = createViewModelConverter(resolveCollection);
    return {
        ...options,
        primaryKeysOf: createPrimaryKeyResolver(resolveCollection),
        viewModelOf,
        storedValuesOf: createStoredValuesConverter(resolveCollection),
        wireValuesOf: createWireValuesConverter(resolveCollection),
        wireFilterValueOf: () => toWireFilterValue,
        viewModelSourceOf: resolveCollection
    };
}

/** The key a collection's rows are addressed by; warns once for a collection that declares none. */
function createPrimaryKeyResolver(resolveCollection: CollectionResolver): (slug: string) => PrimaryKeyInfo[] | undefined {
    const warned = new Set<string>();
    return (slug: string) => {
        const collection = resolveCollection(slug);
        if (!collection) return undefined;
        const keys = resolvePrimaryKeys(collection);
        if (keys.length === 0 && !warned.has(slug)) {
            warned.add(slug);
            // Silence here surfaces much later as rows that cannot be opened,
            // linked, or saved, with nothing pointing back at the cause.
            console.warn(
                `[corabase] Collection '${slug}' declares no primary key, so its rows have no address: ` +
                `detail links, caching and relations will not work for it. ` +
                `Mark the key property with \`isId\` in its collection config — the server logs which ` +
                `column to mark at boot, if its schema knows the key.`
            );
        }
        return keys;
    };
}

/**
 * Build the admin's view model out of the row the wire serves.
 *
 * The wire has ONE shape, for every consumer: flat columns, typed the way the
 * database typed them, and a relation rendered as the target's own columns (or
 * only its foreign key, when nothing asked for it). That is the REST contract,
 * what `find()` returns, what `listen()` pushes, and what the generated types
 * describe.
 *
 * The admin renders neither of those directly. Its date field requires a real
 * `Date` and rejects a string outright; its relation cells read `.data.values`
 * off a relation ref. Those requirements are the *admin's*, so they are met
 * here — in the browser, from the collection config the panel already has —
 * rather than by asking the server for a second wire shape.
 *
 * That second shape is what this replaces. Until 2026-09-09 the realtime wire
 * carried the view model and every other read carried flat rows, so `find()`
 * and `listen()` answered one query two ways; unifying the wire without doing
 * this conversion is what left every date cell reading "Invalid date value"
 * and every relation cell "Unexpected value".
 *
 * Values already in view-model form pass through untouched: a direct driver
 * (Firestore, a custom one) that serves a `Date` or a `RowRelation` is
 * served by the same walk. A Corabase server never sends one — its every read
 * is the wire row.
 */
function toViewModelValues(
    values: Record<string, unknown>,
    properties: Record<string, unknown> | undefined,
    collection: CollectionConfig | undefined,
    resolveCollection?: CollectionResolver
): Record<string, unknown> {
    if (!properties) return values;

    const relations = collection
        ? resolveCollectionRelations(collection)
        : {};
    let out: Record<string, unknown> | undefined;
    const write = (key: string, value: unknown) => {
        out = out ?? { ...values };
        out[key] = value;
    };

    for (const [key, rawProperty] of Object.entries(properties)) {
        const property = rawProperty as ViewModelProperty | undefined;
        if (!property) continue;

        // A relation nobody included is still a relation: the row carries only
        // its foreign key, and an addressable ref with no data attached is what
        // lets the preview fetch the one record it needs. Without this the
        // record form showed an empty chip where the customer goes, on a read
        // that did not name the relation in its `include`.
        if (!(key in values)) {
            const fkRelation = relations[key];
            // `localKey` is the column; the row is keyed the way the wire keys
            // it: under a property that names the column, else that column
            // camelCased (`customer_id` → `customerId`).
            const column = fkRelation && "localKey" in fkRelation ? fkRelation.localKey : undefined;
            const fk = column !== undefined
                ? values[fieldKeyForColumn(collection, column)] ?? values[column] ?? values[toWireKey(column)]
                : undefined;
            const fkTarget = fkRelation?.targetSlug;
            if (fkTarget && (typeof fk === "string" || typeof fk === "number")) {
                write(key, new RowRelation(fk, fkTarget));
            }
            continue;
        }

        const value = values[key];
        if (value === null || value === undefined) continue;

        // A relation, under the property key or the relation name.
        const relation = relations[key];
        if (relation && (property.type === "relation" || (!Array.isArray(property.of) && property.of?.type === "relation") || property.type === "array")) {
            const target = relation.targetSlug;
            if (!target) continue;
            const targetProperties = resolveCollection?.(target)?.properties;
            const targetCollection = resolveCollection?.(target);
            const toRef = (item: unknown): unknown => {
                if (item instanceof RowRelation) return item;
                if (typeof item === "object" && item !== null && "__type" in item) return item;
                // The target's own columns: the id it is addressed by, and the
                // values a relation cell renders without a second fetch.
                if (typeof item === "object" && item !== null) {
                    const row = item as Record<string, unknown>;
                    const keys = targetCollection ? resolvePrimaryKeys(targetCollection) : [];
                    const id = keys.length > 0 ? buildCompositeId(row, keys) : row.id as string | number;
                    if (id === undefined || id === null || id === "") return item;
                    return new RowRelation(id, target, {
                        id,
                        path: target,
                        values: toViewModelValues(row, targetProperties, targetCollection, resolveCollection)
                    });
                }
                // Only the foreign key came back — nothing asked for the
                // relation. Addressable, with nothing to render but its id.
                if (typeof item === "string" || typeof item === "number") {
                    return new RowRelation(item, target);
                }
                return item;
            };
            write(key, Array.isArray(value) ? value.map(toRef) : toRef(value));
            continue;
        }

        const converted = toViewModelValue(value, property, resolveCollection);
        if (converted !== value) write(key, converted);
    }

    return out ?? values;
}

/** What {@link toViewModelValue} reads of a property. */
interface ViewModelProperty {
    type?: string;
    columnType?: string;
    of?: ViewModelProperty | ViewModelProperty[];
    properties?: Record<string, unknown>;
    oneOf?: { properties?: Record<string, ViewModelProperty>; typeField?: string; valueField?: string };
}

/**
 * The text a date inside a JSON document was served as. Saving the document
 * writes all of it, and a date nobody touched goes back as it was stored —
 * `2026-01-01`, `09:30`, microseconds — rather than as an instant.
 */
const servedDates = new WeakMap<Date, { text: string; time: number }>();

/** A time of day, as a `time` column is served. */
const TIME_OF_DAY = /^\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/;

/**
 * One value that is not a relation, as its field and preview take it: a date
 * as a `Date` (a time of day on 1970-01-01 UTC), wherever it is declared — in
 * a map, in a list, in a list's typed blocks. A value with nothing to convert
 * comes back as it is.
 */
function toViewModelValue(value: unknown, property: ViewModelProperty, resolveCollection?: CollectionResolver): unknown {
    if (value === null || value === undefined) return value;
    if (property.type === "date") {
        if (typeof value !== "string" && typeof value !== "number") return value;
        const timeOfDay = property.columnType === "time" && typeof value === "string" && TIME_OF_DAY.test(value);
        const date = new Date(timeOfDay ? `1970-01-01T${value}Z` : value);
        if (isNaN(date.getTime())) return null;
        if (typeof value === "string") servedDates.set(date, { text: value, time: date.getTime() });
        return date;
    }
    if (property.type === "map" && property.properties && typeof value === "object" && !Array.isArray(value)) {
        return toViewModelValues(value as Record<string, unknown>, property.properties, undefined, resolveCollection);
    }
    if (property.type === "array" && Array.isArray(value)) {
        const { of, oneOf } = property;
        const items = value.map((item, index) => {
            if (oneOf?.properties) {
                const { typeField = "type", valueField = "value" } = oneOf;
                if (typeof item !== "object" || item === null) return item;
                const block = item as Record<string, unknown>;
                const child = oneOf.properties[String(block[typeField])];
                const converted = child ? toViewModelValue(block[valueField], child, resolveCollection) : block[valueField];
                return converted === block[valueField] ? item : { ...block, [valueField]: converted };
            }
            const child = Array.isArray(of) ? of[index] : of;
            return child ? toViewModelValue(item, child, resolveCollection) : item;
        });
        return items.some((item, index) => item !== value[index]) ? items : value;
    }
    return value;
}

/**
 * The view-model converter for one collection, or `undefined` when there is no
 * collection config to build it from.
 *
 * Absent is the honest answer for every consumer that is not the admin: the
 * flat SDK derives itself from this same layer (`buildSdkData`) and must keep
 * the wire's own types, and it registers no collection resolver.
 */
function createViewModelConverter(resolveCollection: CollectionResolver) {
    return function converterFor(slug: string) {
        return (values: Record<string, unknown>): Record<string, unknown> => {
            // Resolved per call rather than memoized: the resolver is
            // late-bound (see `createPrimaryKeyResolver`) and a collection
            // edited in the schema editor should not need a reload here.
            const collection = resolveCollection(slug);
            if (!collection) return values;
            // A reference to a record of another data source is stored as
            // its id; in the view model it is a reference routed to that
            // source (see `routeCrossSourceReferences`).
            // One to a row of the same database is stored as its id too, and
            // there is nobody else to say so: Firestore reads its own.
            const converted = toViewModelValues(values, collection.properties, collection, resolveCollection);
            return routeCrossSourceReferences(
                isPostgresCollectionConfig(collection) ? withReferences(converted, collection.properties) : converted,
                collection,
                resolveCollection
            );
        };
    };
}

/**
 * The converter values pass through on their way to the store of one
 * collection — the inverse half of {@link createViewModelConverter}: a
 * reference to a record of another data source becomes that record's id
 * (see `storeCrossSourceReferences`). Identity where no collection resolver
 * is registered: the flat SDK writes what it is handed.
 */
function createStoredValuesConverter(resolveCollection: CollectionResolver) {
    return function storedValuesFor(slug: string) {
        return <V extends Record<string, unknown>>(values: V): V => {
            const collection = resolveCollection(slug);
            return collection ? storeCrossSourceReferences(values, collection) : values;
        };
    };
}

/**
 * The converter values pass through on their way to a server: the view model
 * of `slug`'s collection as wire values ({@link viewModelToWire}). Applied by
 * `wrapAsAdminRowData` only — a driver data source (Firestore) stores the view
 * model's classes natively.
 */
function createWireValuesConverter(resolveCollection: CollectionResolver) {
    return function wireValuesFor(slug: string) {
        return <V extends Record<string, unknown>>(values: V): V => ({
            ...values,
            ...viewModelToWire(values, resolveCollection(slug)?.properties)
        });
    };
}

/**
 * The admin's view model of a row as the values a write sends: what the REST
 * API documents and the server accepts — nothing else is accepted.
 *
 * - a relation (`RowRelation`, or a plain `{ id }` / relation ref the
 *   panel holds) as the related row's key — a to-many list as a list of keys,
 *   an element carrying a `_pivot` as `{ id, _pivot }`;
 * - a reference (`RowReference`) as the referenced id;
 * - a `Vector` as its list of numbers;
 * - a `GeoPoint` as `{ latitude, longitude }`;
 * - a `Date` as its ISO 8601 instant (an invalid one as `null`, as JSON has
 *   always sent it), and one inside a map or a list that was not changed as
 *   the text it was served as;
 * - a map's and a list's values walked, by their declared properties where
 *   there are some.
 *
 * Everything else is sent as it is. Without `properties` the values are still
 * walked, by what each value is.
 *
 * @param values the row's values in the admin's view model
 * @param properties the properties of the row's collection
 * @group Data
 */
export function viewModelToWire(
    values: Record<string, unknown>,
    properties: Record<string, unknown> | undefined
): Record<string, unknown> {
    return wireValues(values, properties, false);
}

/** {@link viewModelToWire}, saying whether the values are inside one column's document. */
function wireValues(values: Record<string, unknown>, properties: Record<string, unknown> | undefined, nested: boolean): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(values)) {
        Object.defineProperty(out, key, {
            value: wireValue(value, properties?.[key], nested),
            enumerable: true,
            writable: true,
            configurable: true
        });
    }
    return out;
}

/** Whether a property holds a link to another row: a relation, or a reference. */
function isLinkProperty(property: unknown): boolean {
    return isPlainRecord(property) && (property.type === "relation" || property.type === "reference");
}

/** The property a list's items are declared by: a relation's own (a to-many lists links), an array's `of`. */
function itemPropertyOf(property: unknown): unknown {
    if (!isPlainRecord(property)) return undefined;
    if (isLinkProperty(property)) return property;
    return property.type === "array" ? property.of : undefined;
}

function wireValue(value: unknown, property: unknown, nested: boolean): unknown {
    if (value === null || value === undefined) return value;
    if (value instanceof RowRelation || value instanceof RowReference) return value.id;
    if (value instanceof Vector) return [...value.value];
    if (value instanceof GeoPoint) return { latitude: value.latitude, longitude: value.longitude };
    if (value instanceof Date) {
        if (isNaN(value.getTime())) return null;
        const served = nested ? servedDates.get(value) : undefined;
        return served?.time === value.getTime() ? served.text : value.toISOString();
    }
    if (Array.isArray(value)) {
        const itemProperty = itemPropertyOf(property);
        return value.map(item => wireValue(item, itemProperty, true));
    }
    if (isPlainRecord(value)) {
        if (isLinkProperty(property) && (typeof value.id === "string" || typeof value.id === "number")) {
            const pivot = value[JUNCTION_PIVOT_KEY];
            return isPlainRecord(pivot) ? { id: value.id, [JUNCTION_PIVOT_KEY]: pivot } : value.id;
        }
        const children = isPlainRecord(property) && property.type === "map" && isPlainRecord(property.properties)
            ? property.properties
            : undefined;
        return wireValues(value, children, true);
    }
    return value;
}

/**
 * One filter value as a filter sends it to a server: a relation or a
 * reference the admin filters by (a `RowRelation`, a `RowReference`,
 * or the plain `{ __type: "relation" | "reference", id }` a filter persisted
 * as JSON holds) as the related row's key. Anything else unchanged.
 */
function toWireFilterValue(value: unknown): unknown {
    if (value instanceof RowRelation || value instanceof RowReference) return value.id;
    if (isPlainRecord(value) && (value.__type === "relation" || value.__type === "reference")
        && (typeof value.id === "string" || typeof value.id === "number")) {
        return value.id;
    }
    return value;
}

/**
 * A row as the server sends it, in the admin's view model of its collection:
 * the `values` `buildCorabaseData` and `wrapAsAdminRowData` give an `Entity` of
 * that collection — a date as a `Date`, a relation as a `RowRelation`,
 * also under its property's key where the row carries only the foreign key —
 * and a `reference` property's id as a `RowReference`. A collection the
 * resolver does not know leaves the row as it is.
 *
 * For code that holds a flat row and hands it to what expects the admin's
 * values, such as a collection's `browserCallbacks` or a preview.
 */
export function rowToViewModel(
    row: Record<string, unknown>,
    slug: string,
    resolveCollection: CollectionResolver
): Record<string, unknown> {
    const collection = resolveCollection(slug);
    if (!collection) return row;
    return routeCrossSourceReferences(
        withReferences(toViewModelValues(row, collection.properties, collection, resolveCollection), collection.properties),
        collection,
        resolveCollection
    );
}

/**
 * Each `reference` property's value — the referenced id, or `{ id, path }` —
 * as the `RowReference` the admin's reference field and preview read; an
 * array of references item by item.
 */
function withReferences(values: Record<string, unknown>, properties: Record<string, unknown> | undefined): Record<string, unknown> {
    if (!properties) return values;
    let out: Record<string, unknown> | undefined;
    for (const [key, property] of Object.entries(properties)) {
        if (!(key in values)) continue;
        const value = values[key];
        const path = referencePath(property);
        const arrayPath = isPlainRecord(property) && property.type === "array" ? referencePath(property.of) : undefined;
        if (path !== undefined) {
            out = out ?? { ...values };
            out[key] = toReference(value, path);
        } else if (arrayPath !== undefined && Array.isArray(value)) {
            out = out ?? { ...values };
            out[key] = value.map(item => toReference(item, arrayPath));
        }
    }
    return out ?? values;
}

/** The target path of a `reference` property; `undefined` for any other. */
function referencePath(property: unknown): string | undefined {
    if (!isPlainRecord(property) || property.type !== "reference") return undefined;
    return typeof property.path === "string" ? property.path : "";
}

function toReference(value: unknown, path: string): unknown {
    if (value === null || value === undefined || value === "") return null;
    if (value instanceof RowReference) return value;
    if ((typeof value === "string" || typeof value === "number") && path) {
        return new RowReference({ id: String(value), path });
    }
    if (isPlainRecord(value) && (typeof value.id === "string" || typeof value.id === "number")) {
        const target = typeof value.path === "string" ? value.path : path;
        if (target) return new RowReference({ id: String(value.id), path: target });
    }
    return value;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

