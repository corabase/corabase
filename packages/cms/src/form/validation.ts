import type { Properties } from "@corabase/cms-types";
import type { ArrayProperty, MapProperty, NumberProperty, Property, BooleanProperty, DateProperty, GeopointProperty, ReferenceProperty, RelationProperty, StringProperty, VectorProperty, BinaryProperty } from "@corabase/cms-types";
import { z, ZodTypeAny } from "zod";
import { deepEqual as isDeepEqual } from "fast-equals";
import { DEFAULT_ONE_OF_TYPE, DEFAULT_ONE_OF_VALUE, isPropertyBuilder, enumToObjectEntries } from "@corabase/cms-types";
import { normalizeText } from "@corabase/common";
import { getValueInPath, hydrateRegExp, isPlainObject, prettifyIdentifier } from "@corabase/utils";
import { inEnglish, type Translate } from "../util/in_english";
import { blankTextOf } from "../util/blank_text";
import { withOldNames } from "@corabase/cms-types";
import { ROW_ID } from "../util/old_names";

/** Whether an authored relation yields many rows. Derived from its kind. */
/**
 * What to call this field in a validation message.
 *
 * `property.name` is the author's label and is optional — a headless project has
 * no panel and no reason to invent display names. Every message here
 * interpolated it directly, so an unnamed property produced
 * "undefined must be min 3 characters long" in front of a user.
 *
 * The fallback is the field's own key, prettified the same way the panel derives
 * a column header, so the message names the field the author would recognise.
 */
function fieldLabel(property: Property, t: Translate, name?: string): string {
    return property.name ?? (name ? prettifyIdentifier(name) : t("validation_this_field"));
}

/**
 * A message written when the value is refused, not when the schema is built: a
 * table keeps its schemas, and the app's own translations can arrive later.
 */
function message(t: Translate, key: string, vars?: Record<string, string | number>) {
    return { error: () => t(key, vars) };
}

/** The author's own words for a missing value, or the panel's. */
function required(requiredMessage: string | undefined, t: Translate) {
    return requiredMessage ? { message: requiredMessage } : message(t, "required");
}

function relationCardinality(relation: { kind?: string; cardinality?: string } | undefined): "one" | "many" | undefined {
    if (!relation) return undefined;
    if (relation.kind === "via") return relation.cardinality as "one" | "many" | undefined;
    if (relation.kind === "hasMany" || relation.kind === "manyToMany") return "many";
    if (relation.kind === "belongsTo" || relation.kind === "hasOne") return "one";
    return relation.cardinality as "one" | "many" | undefined;
}


export type CustomFieldValidator = (props: {
    name: string,
    value: unknown,
    property: Property,
    rowId?: string | number,
    /** @deprecated Use `rowId` instead. */
    entityId?: string | number,
    parentProperty?: MapProperty | ArrayProperty,
}) => Promise<boolean>;

interface PropertyContext<P extends Property> {
    property: P,
    parentProperty?: MapProperty | ArrayProperty,
    entityId?: string | number,
    customFieldValidator?: CustomFieldValidator,
    name?: string,
    /** The panel's language; English when it is left out. */
    t?: Translate
}

/**
 * `validation.unique`, for the top-level properties that declare it: whether
 * another record already holds the value, asked of the data source through
 * `validator`. One error per field that fails, keyed like the schema's.
 *
 * Asked only for a value worth asking about — set (not empty), changed from
 * `storedValues` when there are any (a value the edit left alone is the stored
 * record's business, and it may predate the rule), and without an error of its
 * own already in `errors` — so a save makes one lookup per unique field it
 * actually changes, and typing makes none: this runs where validation runs, on
 * submit.
 */
export async function uniqueValueErrors({
    properties,
    values,
    storedValues,
    entityId,
    errors,
    validator,
    t = inEnglish
}: {
    properties: Properties,
    values: Record<string, unknown>,
    storedValues?: Record<string, unknown>,
    entityId?: string | number,
    errors?: Record<string, unknown>,
    validator: CustomFieldValidator,
    t?: Translate
}): Promise<Record<string, string>> {
    const found: Record<string, string> = {};
    await Promise.all(Object.entries(properties as Record<string, Property>).map(async ([name, property]) => {
        if (!property?.validation?.unique) return;
        if (errors && name in errors) return;
        const value = values[name];
        if (value === undefined || value === null || value === "") return;
        if (storedValues && isDeepEqual(value, storedValues[name])) return;
        const unique = await validator(withOldNames("uniqueFieldValidator", { name, value, property, rowId: entityId }, ROW_ID));
        if (!unique) found[name] = t("validation_unique", { field: fieldLabel(property, t, name) });
    }));
    return found;
}

export function getEntitySchema<M extends Record<string, unknown>>(
    entityId: string | number | undefined,
    properties: Properties,
    customFieldValidator?: CustomFieldValidator,
    t?: Translate): z.ZodObject<Record<string, ZodTypeAny>> {
    const shape: Record<string, ZodTypeAny> = {};
    Object.entries(properties as Record<string, Property>)
        .forEach(([name, property]) => {
            const isStringOrNumber = property.type === "string" || property.type === "number";
            const isIdAndAuto = isStringOrNumber && "isId" in property && typeof property.isId === "string" && property.isId !== "manual";
            if (entityId === undefined && isIdAndAuto) {
                return; // Skip validation for auto-generated IDs on new entities
            }
            shape[name] = mapPropertyToZod({
                property: property as Property,
                customFieldValidator,
                name,
                entityId,
                t
            });
        });
    return z.object(shape).passthrough();
}


export function mapPropertyToZod(propertyContext: PropertyContext<Property>): ZodTypeAny {

    const { property, t = inEnglish } = propertyContext;
    if (isPropertyBuilder(property) && !property.type) {
        console.error("Error in property", propertyContext);
        // Return a schema that always fails
        return z.any().refine(
            () => false,
            message(t, "validation_unresolved_property")
        );
    }

    if (property.type === "string") {
        return getZodStringSchema(propertyContext as PropertyContext<StringProperty>);
    } else if (property.type === "number") {
        return getZodNumberSchema(propertyContext as PropertyContext<NumberProperty>);
    } else if (property.type === "boolean") {
        return getZodBooleanSchema(propertyContext as PropertyContext<BooleanProperty>);
    } else if (property.type === "map") {
        return getZodMapObjectSchema(propertyContext as PropertyContext<MapProperty>);
    } else if (property.type === "array") {
        return getZodArraySchema(propertyContext as PropertyContext<ArrayProperty>);
    } else if (property.type === "date") {
        return getZodDateSchema(propertyContext as PropertyContext<DateProperty>);
    } else if (property.type === "geopoint") {
        return getZodGeoPointSchema(propertyContext as PropertyContext<GeopointProperty>);
    } else if (property.type === "reference") {
        return getZodReferenceSchema(propertyContext as PropertyContext<ReferenceProperty>);
    } else if (property.type === "relation") {
        return getZodRelationSchema(propertyContext as PropertyContext<RelationProperty>);
    } else if (property.type === "vector") {
        return getZodVectorSchema(propertyContext as PropertyContext<VectorProperty>);
    } else if (property.type === "binary") {
        return getZodBinarySchema(propertyContext as PropertyContext<BinaryProperty>);
    }

    // Log the error but don't crash the form
    console.error("Unsupported data type in zod mapping", property);
    const dataType = "dataType" in (property as Record<string, unknown>) ? String((property as Record<string, unknown>).dataType) : "unknown";
    return z.any().refine(
        () => false,
        message(t, "validation_unsupported_type", { type: dataType })
    );
}


export function getZodMapObjectSchema({
    property,
    entityId,
    customFieldValidator,
    name,
    t = inEnglish
}: PropertyContext<MapProperty>): ZodTypeAny {
    const shape: Record<string, ZodTypeAny> = {};
    const validation = property.validation;
    if (property.properties)
        Object.entries(property.properties).forEach(([childName, childProperty]) => {
            const typedChildProperty = childProperty as Readonly<Property>;
            try {
                shape[childName] = mapPropertyToZod({
                    property: typedChildProperty,
                    parentProperty: property as MapProperty,
                    customFieldValidator,
                    name: `${name}[${childName}]`,
                    entityId,
                    t
                });
            } catch (e: unknown) {
                console.error(`Error creating validation schema for property ${childName}:`, e);
                shape[childName] = z.any().refine(
                    () => false,
                    message(t, "validation_error_with", { message: e instanceof Error ? e.message : String(e) })
                );
            }
        });

    let schema: ZodTypeAny = z.object(shape).passthrough();
    if (validation?.required) {
        schema = schema.nullable().optional().refine(
            (value) => value !== undefined,
            required(validation?.requiredMessage, t)
        );
    } else {
        schema = schema.nullable().optional();
    }
    return schema;
}

function getZodStringSchema({
    property,
    parentProperty,
    customFieldValidator,
    name,
    entityId,
    t = inEnglish
}: PropertyContext<StringProperty>): ZodTypeAny {
    let schema: ZodTypeAny = z.string().nullable().optional();
    const validation = property.validation;

    const isRequired = validation?.required || property.isId === true || property.isId === "manual";

    if (property.enum) {
        if (isRequired) {
            schema = z.string().nullable().optional().refine(
                (value) => value !== undefined && value !== null && value !== "",
                required(validation?.requiredMessage, t)
            );
        }
        const entries = enumToObjectEntries(property.enum);
        const allowedValues = (isRequired ? entries : [...entries, null])
            .map((enumValueConfig) => enumValueConfig?.id ?? null);
        schema = schema.refine(
            (value: unknown) => allowedValues.includes(value as string | null),
            message(t, "validation_one_of", { values: allowedValues.filter(Boolean).join(", ") })
        );
    }

    if (isRequired && !property.enum) {
        const blankIsMissing = blankTextOf(property) !== "";
        schema = schema.refine(
            (value: unknown) => value !== undefined && value !== null && !(value === "" && blankIsMissing),
            required(validation?.requiredMessage, t)
        );
    }

    if (validation) {

        if (validation.min || validation.min === 0) schema = schema.refine(
            (value: unknown) => value == null || (typeof value === "string" && value.length >= validation.min!),
            message(t, "validation_min_length", { field: fieldLabel(property, t, name), min: validation.min })
        );
        // The length of a `varchar(n)` arrives as `max`, and Postgres counts an
        // emoji as one character. A smaller `max` stated beside it counts two,
        // and the server says so.
        const inCharacters = property.columnType === "varchar" || property.columnType === "char";
        if (validation.max || validation.max === 0) schema = schema.refine(
            (value: unknown) => value == null || (typeof value === "string" && (inCharacters ? Array.from(value) : value).length <= validation.max!),
            message(t, "validation_max_length", { field: fieldLabel(property, t, name), max: validation.max })
        );
        if (validation.matches) {
            const regExp = toMatchesPattern(validation.matches);
            if (regExp) {
                schema = schema.refine(
                    (value: unknown) => value == null || (typeof value === "string" && regExp.test(value)),
                    validation.matchesMessage != null ? { message: validation.matchesMessage } : message(t, "validation_invalid_format")
                );
            }
        }
        if (validation.length !== undefined) schema = schema.refine(
            (value: unknown) => value == null || (typeof value === "string" && value.length === validation.length),
            message(t, "validation_exact_length", { field: fieldLabel(property, t, name), length: validation.length })
        );
        if (validation.trim || validation.lowercase || validation.uppercase) schema = z.preprocess(
            (v: unknown) => typeof v === "string" ? normalizeText(v, validation) : v,
            schema
        );
    }

    // Checked the way the server checks them: on every string that declares
    // them, `validation` block or not, and with the empty string let through —
    // it is what a cleared text field holds, and whether the field may be
    // empty is `required`'s question.
    if (property.email) schema = schema.refine(
        (value: unknown) => value == null || value === "" || (typeof value === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)),
        message(t, "validation_email", { field: fieldLabel(property, t, name) })
    );
    if (property.url) {
        if (!property.storage || property.storage?.storeUrl) {
            schema = schema.refine(
                (value: unknown) => {
                    if (value == null || value === "") return true;
                    try {
                        new URL(value as string);
                        return true;
                    } catch {
                        return false;
                    }
                },
                message(t, "validation_url", { field: fieldLabel(property, t, name) })
            );
        } else {
            console.warn(`Property ${fieldLabel(property, t, name)} has a url validation but its storage configuration is not set to store urls`);
        }
    }
    return schema;
}

/**
 * `validation.matches` as a regex that answers the same for the same value
 * every time. A `g` or `y` regex keeps `lastIndex` between `test` calls, so a
 * value it accepted once it refused on the next validation; the flags are
 * dropped, as the server's write validation drops them.
 */
function toMatchesPattern(matches: string | RegExp): RegExp | undefined {
    const regExp = typeof matches === "string" ? hydrateRegExp(matches) : matches;
    if (!regExp) return undefined;
    return regExp.global || regExp.sticky ? new RegExp(regExp.source, regExp.flags.replace(/[gy]/g, "")) : regExp;
}

/**
 * The values as they are to be written: every `trim`, `lowercase` and
 * `uppercase` a string property declares applied to its value, inside maps and
 * arrays too.
 *
 * A Corabase server applies the same rules (`normalizeText`) to what it stores.
 * They are applied here too so the form holds the value that will be stored,
 * and for a data source that is not a Corabase server.
 *
 * Returns `values` itself when nothing changes.
 */
export function applyValueTransforms<M extends Record<string, unknown>>(values: M, properties: Properties): M {
    let result: M = values;
    for (const [key, property] of Object.entries(properties)) {
        if (!(key in values)) continue;
        const transformed = transformValue(property, values[key]);
        if (transformed !== values[key]) {
            result = { ...result, [key]: transformed };
        }
    }
    return result;
}

function transformValue(property: Property, value: unknown): unknown {
    if (!property || typeof property !== "object") return value;
    if (property.type === "string") {
        return typeof value === "string" && property.validation
            ? normalizeText(value, property.validation)
            : value;
    }
    if (property.type === "map" && property.properties && isPlainObject(value)) {
        return applyValueTransforms(value, property.properties);
    }
    if (property.type === "array" && property.of && Array.isArray(value)) {
        const of = property.of;
        const items = value.map((item, index) => {
            const itemProperty = Array.isArray(of) ? of[index] : of;
            return itemProperty ? transformValue(itemProperty, item) : item;
        });
        return items.some((item, index) => item !== value[index]) ? items : value;
    }
    return value;
}

function getZodNumberSchema({
    property,
    parentProperty,
    customFieldValidator,
    name,
    entityId,
    t = inEnglish
}: PropertyContext<NumberProperty>): ZodTypeAny {
    const validation = property.validation;
    // Accept number or null, coerce non-numbers to fail
    let schema: ZodTypeAny = z.preprocess(
        (val) => {
            if (val === null || val === undefined) return null;
            if (typeof val === "number") return val;
            const n = Number(val);
            return isNaN(n) ? val : n; // pass through non-numeric to let refine catch it
        },
        z.number(message(t, "validation_number")).nullable()
    );

    const isRequired = validation?.required || property.isId === true || property.isId === "manual";

    if (isRequired) {
        schema = schema.refine(
            (value: unknown) => value !== undefined && value !== null,
            required(validation?.requiredMessage, t)
        );
    }

    if (validation) {

        if (validation.min || validation.min === 0) schema = schema.refine(
            (value: unknown) => value == null || (typeof value === "number" && value >= validation.min!),
            message(t, "validation_min", { field: fieldLabel(property, t, name), min: validation.min })
        );
        if (validation.max || validation.max === 0) schema = schema.refine(
            (value: unknown) => value == null || (typeof value === "number" && value <= validation.max!),
            message(t, "validation_max", { field: fieldLabel(property, t, name), max: validation.max })
        );
        if (validation.lessThan || validation.lessThan === 0) schema = schema.refine(
            (value: unknown) => value == null || (typeof value === "number" && value < validation.lessThan!),
            message(t, "validation_less_than", { field: fieldLabel(property, t, name), bound: validation.lessThan })
        );
        if (validation.moreThan || validation.moreThan === 0) schema = schema.refine(
            (value: unknown) => value == null || (typeof value === "number" && value > validation.moreThan!),
            message(t, "validation_more_than", { field: fieldLabel(property, t, name), bound: validation.moreThan })
        );
        if (validation.positive) schema = schema.refine(
            (value: unknown) => value == null || (typeof value === "number" && value > 0),
            message(t, "validation_positive", { field: fieldLabel(property, t, name) })
        );
        if (validation.negative) schema = schema.refine(
            (value: unknown) => value == null || (typeof value === "number" && value < 0),
            message(t, "validation_negative", { field: fieldLabel(property, t, name) })
        );
    }
    // An integer column takes a whole number whether or not the property says
    // `validation.integer`; without it, a fraction reached Postgres and came
    // back as `Invalid data format` naming no field.
    if (validation?.integer || isIntegerColumn(property.columnType)) schema = schema.refine(
        (value: unknown) => value == null || (typeof value === "number" && Number.isInteger(value)),
        message(t, "validation_integer", { field: fieldLabel(property, t, name) })
    );
    return schema;
}

function getZodGeoPointSchema({
    property,
    parentProperty,
    customFieldValidator,
    name,
    entityId,
    t = inEnglish
}: PropertyContext<GeopointProperty>): ZodTypeAny {
    // The field marks a coordinate off the globe in red; the schema has to
    // refuse it too, or Save wrote latitude 200 under the red message.
    // A `GeoPoint` instance or a plain `{ latitude, longitude }`.
    const coordinate = (value: unknown, axis: "latitude" | "longitude"): number | undefined => {
        if (typeof value !== "object" || value === null) return undefined;
        const n = (value as Record<string, unknown>)[axis];
        return typeof n === "number" ? n : undefined;
    };
    let schema: ZodTypeAny = z.object({}).passthrough().nullable().optional()
        .refine(
            (value: unknown) => Math.abs(coordinate(value, "latitude") ?? 0) <= 90,
            message(t, "latitude_range", { min: -90, max: 90 })
        )
        .refine(
            (value: unknown) => Math.abs(coordinate(value, "longitude") ?? 0) <= 180,
            message(t, "longitude_range", { min: -180, max: 180 })
        );
    const validation = property.validation;

    if (validation?.required) {
        schema = schema.refine(
            (value: unknown) => value !== undefined && value !== null,
            required(validation?.requiredMessage, t)
        );
    }
    return schema;
}

function getZodDateSchema({
    property,
    parentProperty,
    customFieldValidator,
    name,
    entityId,
    t = inEnglish
}: PropertyContext<DateProperty>): ZodTypeAny {
    if (property.autoValue) {
        return z.date().nullable().optional();
    }
    // Accept Date objects and null, reject everything else
    let schema: ZodTypeAny = z.custom<Date | null | undefined>(
        (v) => v === null || v === undefined || v instanceof Date,
        message(t, "validation_date")
    ).optional();
    const validation = property.validation;

    if (validation) {
        if (validation.required) {
            schema = schema.refine(
                (value: unknown) => value !== undefined && value !== null,
                required(validation?.requiredMessage, t)
            );
        }

        // Both bounds are inclusive, and the message says so: it said "after"
        // the bound, which the bound itself is not, and printed the bound with
        // `Date.toString()` ("Wed Jan 01 2020 01:00:00 GMT+0100 (…)").
        if (validation.min) schema = schema.refine(
            (value: unknown) => value == null || (value instanceof Date && value >= validation.min!),
            message(t, "validation_not_before", { field: fieldLabel(property, t, name), bound: formatDateBound(validation.min, property.columnType) })
        );
        if (validation.max) schema = schema.refine(
            (value: unknown) => value == null || (value instanceof Date && value <= validation.max!),
            message(t, "validation_not_after", { field: fieldLabel(property, t, name), bound: formatDateBound(validation.max, property.columnType) })
        );
    }
    return schema;
}

function getZodReferenceSchema({
    property,
    parentProperty,
    customFieldValidator,
    name,
    entityId,
    t = inEnglish
}: PropertyContext<ReferenceProperty>): ZodTypeAny {
    let schema: ZodTypeAny = z.object({}).passthrough().nullable().optional();
    const validation = property.validation;

    if (validation) {
        if (validation.required) {
            schema = schema.refine(
                (value: unknown) => value !== undefined && value !== null,
                required(validation?.requiredMessage, t)
            );
        }

    }
    return schema;
}

function getZodRelationSchema({
    property,
    parentProperty,
    customFieldValidator,
    name,
    entityId,
    t = inEnglish
}: PropertyContext<RelationProperty>): ZodTypeAny {
    const isMany = relationCardinality(property.relation) === "many";
    let schema: ZodTypeAny = isMany
        ? z.array(z.object({}).passthrough()).nullable().optional()
        : z.object({}).passthrough().nullable().optional();
    const validation = property.validation;

    if (validation) {
        if (validation.required) {
            schema = schema.refine(
                (value: unknown) => {
                    if (isMany) {
                        return value !== undefined && value !== null && Array.isArray(value) && value.length > 0;
                    }
                    return value !== undefined && value !== null;
                },
                required(validation?.requiredMessage, t)
            );
        }

    }
    return schema;
}

function getZodBooleanSchema({
    property,
    parentProperty,
    customFieldValidator,
    name,
    entityId,
    t = inEnglish
}: PropertyContext<BooleanProperty>): ZodTypeAny {
    let schema: ZodTypeAny = z.boolean().nullable().optional();
    const validation = property.validation;

    if (validation) {
        if (validation.required) {
            schema = schema.refine(
                (value: unknown) => value !== undefined && value !== null,
                required(validation?.requiredMessage, t)
            );
        }

    }
    return schema;
}

/** The Postgres number column types that hold whole numbers only. */
function isIntegerColumn(columnType: string | undefined): boolean {
    return columnType === "integer" || columnType === "bigint" || columnType === "serial" || columnType === "bigserial";
}

/** A date bound as a reader writes it: the day for a date column, else an ISO instant. */
function formatDateBound(bound: Date, columnType: string | undefined): string {
    const date = bound instanceof Date ? bound : new Date(bound);
    if (Number.isNaN(date.getTime())) return String(bound);
    return columnType === "date" ? date.toISOString().slice(0, 10) : date.toISOString();
}

/**
 * What `uniqueInArray` compares an item by. Relations and references are
 * objects built per read, so comparing them by identity never found the same
 * row linked twice; they compare by the row they point at.
 */
function uniqueInArrayKey(value: unknown): unknown {
    if (value instanceof Date) return `date:${value.getTime()}`;
    if (typeof value === "object" && value !== null && "id" in value) {
        const { id, path } = value as { id?: unknown; path?: unknown };
        if (typeof id === "string" || typeof id === "number") return `row:${typeof path === "string" ? path : ""}:${String(id)}`;
    }
    return value;
}

function hasUniqueInArrayModifier(property: Property): boolean | [string, Property][] {
    if (property.validation?.uniqueInArray) {
        return true;
    } else if (property.type === "map" && property.properties) {
        return Object.entries(property.properties)
            .filter(([key, childProperty]) => (childProperty as Readonly<Property>).validation?.uniqueInArray) as [string, Property][];
    }
    return false;
}

function getZodArraySchema({
    property,
    parentProperty,
    customFieldValidator,
    name,
    entityId,
    t = inEnglish
}: PropertyContext<ArrayProperty>): ZodTypeAny {

    let arraySchema: ZodTypeAny = z.array(z.any()).nullable().optional();

    if (!property.of && property.oneOf?.properties) {
        // Blocks: each item is `{ [typeField]: key, [valueField]: value }`, and
        // its value answers to `oneOf.properties[key]`, as an `of` item answers
        // to `of`. The error lands on `blocks.<i>.<valueField>`, which is the
        // key the block's inner field is bound to.
        const typeField = property.oneOf.typeField ?? DEFAULT_ONE_OF_TYPE;
        const valueField = property.oneOf.valueField ?? DEFAULT_ONE_OF_VALUE;
        const blockProperties = property.oneOf.properties as Record<string, Property>;
        const blockSchemas = new Map<string, ZodTypeAny>();
        const schemaFor = (type: string): ZodTypeAny | undefined => {
            if (!Object.prototype.hasOwnProperty.call(blockProperties, type)) return undefined;
            const blockProperty = blockProperties[type];
            if (!blockProperty || isPropertyBuilder(blockProperty)) return undefined;
            let schema = blockSchemas.get(type);
            if (!schema) {
                schema = mapPropertyToZod({ property: blockProperty, parentProperty: property, entityId, name: type, t });
                blockSchemas.set(type, schema);
            }
            return schema;
        };
        arraySchema = z.array(z.any()).superRefine(async (items, ctx) => {
            for (let index = 0; index < items.length; index++) {
                const item: unknown = items[index];
                if (!isPlainObject(item)) continue;
                const type = (item as Record<string, unknown>)[typeField];
                if (typeof type !== "string") continue;
                const schema = schemaFor(type);
                if (!schema) continue;
                const result = await schema.safeParseAsync((item as Record<string, unknown>)[valueField]);
                if (!result.success) {
                    result.error.issues.forEach((issue) => {
                        ctx.addIssue({
                            code: "custom",
                            message: issue.message,
                            path: [index, valueField, ...issue.path]
                        });
                    });
                }
            }
        }).nullable().optional();
    }

    if (property.of) {
        if (Array.isArray(property.of)) {
            // One property per position: the value is a tuple, and item `i`
            // answers to `of[i]` alone. Checked against every position, a
            // mixed tuple failed its own declaration and could never be saved.
            const positionSchemas: ZodTypeAny[] = (property.of as Property[]).map((p, index) => {
                try {
                    return mapPropertyToZod({
                        property: p as Property,
                        parentProperty: property,
                        entityId,
                        t
                    });
                } catch (e: unknown) {
                    console.error(`Error creating validation schema for array item ${index}:`, e);
                    return z.any().refine(
                        () => false,
                        message(t, "validation_error_with", { message: e instanceof Error ? e.message : String(e) })
                    );
                }
            });
            arraySchema = z.array(z.any()).superRefine(async (items, ctx) => {
                for (let index = 0; index < items.length && index < positionSchemas.length; index++) {
                    const result = await positionSchemas[index].safeParseAsync(items[index]);
                    if (!result.success) {
                        result.error.issues.forEach((issue) => {
                            ctx.addIssue({
                                code: "custom",
                                message: issue.message,
                                path: [index, ...issue.path]
                            });
                        });
                    }
                }
            }).nullable().optional();
        } else {
            try {
                const ofSchema = mapPropertyToZod({
                    property: property.of,
                    parentProperty: property,
                    entityId,
                    t
                });
                arraySchema = z.array(ofSchema).nullable().optional();
            } catch (e: unknown) {
                console.error("Error creating validation schema for array of property:", e);
                arraySchema = z.array(z.any().refine(
                    () => false,
                    message(t, "validation_error_with", { message: e instanceof Error ? e.message : String(e) })
                )).nullable().optional();
            }
            const arrayUniqueFields = hasUniqueInArrayModifier(property.of);
            if (arrayUniqueFields) {
                if (typeof arrayUniqueFields === "boolean") {
                    arraySchema = arraySchema.refine(
                        (values: unknown) => !values || !Array.isArray(values) || values.length === new Set(values.map(uniqueInArrayKey)).size,
                        message(t, "validation_unique_in_array", { field: fieldLabel(property, t, name) })
                    );
                } else if (Array.isArray(arrayUniqueFields)) {
                    arrayUniqueFields.forEach(([fieldName, childProperty]) => {
                        arraySchema = arraySchema.refine(
                            (values: unknown) => !values || !Array.isArray(values) || values.length === new Set(values.map((v: unknown) => uniqueInArrayKey(v && typeof v === "object" ? (v as Record<string, unknown>)[fieldName] : v))).size,
                            message(t, "validation_unique_in_array", { field: `${fieldLabel(property, t, name)} → ${childProperty.name ?? fieldName}` })
                        );
                    });
                }
            }
        }
    }
    const validation = property.validation;

    if (validation) {
        if (validation.required) {
            arraySchema = arraySchema.refine(
                (value: unknown) => value !== undefined && value !== null && Array.isArray(value) && value.length > 0,
                required(validation?.requiredMessage, t)
            );
        }
        if (validation.min || validation.min === 0) arraySchema = arraySchema.refine(
            (value: unknown) => !value || !Array.isArray(value) || value.length >= validation.min!,
            message(t, "validation_min_entries", { field: fieldLabel(property, t, name), min: validation.min })
        );
        if (validation.max) arraySchema = arraySchema.refine(
            (value: unknown) => !value || !Array.isArray(value) || value.length <= validation.max!,
            message(t, "validation_max_entries", { field: fieldLabel(property, t, name), max: validation.max })
        );
        // Handle uniqueInArray at the array level
        if (validation.uniqueInArray) {
            arraySchema = arraySchema.refine(
                (values: unknown) => !values || !Array.isArray(values) || values.length === new Set(values.map(uniqueInArrayKey)).size,
                message(t, "validation_unique_in_array", { field: fieldLabel(property, t, name) })
            );
        }
    }
    return arraySchema;
}

function getZodVectorSchema({
    property,
    t = inEnglish
}: PropertyContext<VectorProperty>): ZodTypeAny {
    let schema: ZodTypeAny = z.preprocess(
        (val: unknown) => {
            if (val && typeof val === "object" && "__type" in val && (val as Record<string, unknown>).__type === "Vector") {
                return (val as Record<string, unknown>).value;
            }
            if (val && typeof val === "object" && "value" in val && Array.isArray((val as Record<string, unknown>).value)) {
                return (val as Record<string, unknown>).value;
            }
            return val;
        },
        z.array(z.number()).nullable().optional()
    );

    if (property.dimensions) {
        schema = schema.refine(
            (val: unknown) => val === null || val === undefined || (Array.isArray(val) && val.length === property.dimensions),
            message(t, "validation_dimensions", { field: property.name ?? t("validation_vector"), dimensions: property.dimensions })
        );
    }

    if (property.validation?.required) {
        schema = schema.refine(
            (val: unknown) => val !== null && val !== undefined && Array.isArray(val) && val.length > 0,
            required(property.validation?.requiredMessage, t)
        );
    }

    return schema;
}

function getZodBinarySchema({
    property,
    t = inEnglish
}: PropertyContext<BinaryProperty>): ZodTypeAny {
    let schema: ZodTypeAny = z.string().nullable().optional();
    const validation = property.validation;

    if (validation?.required) {
        schema = schema.nullable().optional().refine(
            (value: unknown) => value !== undefined && value !== null && value !== "",
            required(validation?.requiredMessage, t)
        );
    }
    return schema;
}
