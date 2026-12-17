/**
 * The published wire schemas, and a validator for the part of JSON Schema they
 * use: `type`, `required`, `properties`, `additionalProperties: false`,
 * `enum`, `pattern`, `minimum`/`maximum` and local `$ref`s. Anything else in a
 * schema is refused rather than skipped, so a schema that grows a keyword this
 * does not read fails its test instead of passing unchecked.
 *
 * The schemas live in `website/public/schemas/`, which is where
 * `https://corabase.dev/schemas/…` is served from.
 */
import fs from "node:fs";
import path from "node:path";

const SCHEMAS_DIR = path.resolve(__dirname, "../../../../website/public/schemas");

export type JsonSchema = { [keyword: string]: unknown };

/** A schema from `website/public/schemas/`, by file name. */
export function wireSchema(file: "error-envelope.json" | "socket-error-frame.json"): JsonSchema {
    return JSON.parse(fs.readFileSync(path.join(SCHEMAS_DIR, file), "utf8")) as JsonSchema;
}

const ANNOTATIONS = new Set(["$schema", "$id", "title", "description", "$defs", "default", "examples"]);
const READ = new Set(["type", "required", "properties", "additionalProperties", "enum", "pattern", "minimum", "maximum", "$ref"]);

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function typeOf(value: unknown): string {
    if (value === null) return "null";
    if (Array.isArray(value)) return "array";
    if (typeof value === "number") return Number.isInteger(value) ? "integer" : "number";
    return typeof value;
}

/**
 * Every way `value` breaks `schema`, as `path: problem` lines. Empty when it
 * conforms.
 */
export function schemaViolations(schema: JsonSchema, value: unknown, root: JsonSchema = schema, at = "$"): string[] {
    for (const keyword of Object.keys(schema)) {
        if (!ANNOTATIONS.has(keyword) && !READ.has(keyword)) {
            throw new Error(`wire-schemas: ${at} uses \`${keyword}\`, which this validator does not read`);
        }
    }
    if (typeof schema.$ref === "string") {
        const match = /^#\/\$defs\/(.+)$/.exec(schema.$ref);
        const defs = root.$defs;
        const target = match && isRecord(defs) ? defs[match[1]] : undefined;
        if (!isRecord(target)) throw new Error(`wire-schemas: ${at} names ${schema.$ref}, which is not defined`);
        return schemaViolations(target, value, root, at);
    }
    const problems: string[] = [];
    if (typeof schema.type === "string") {
        const actual = typeOf(value);
        const fits = actual === schema.type || (schema.type === "number" && actual === "integer");
        if (!fits) return [`${at}: is ${actual}, not ${schema.type}`];
    }
    if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
        problems.push(`${at}: ${JSON.stringify(value)} is not one of ${JSON.stringify(schema.enum)}`);
    }
    if (typeof schema.pattern === "string" && typeof value === "string" && !new RegExp(schema.pattern).test(value)) {
        problems.push(`${at}: ${JSON.stringify(value)} does not match ${schema.pattern}`);
    }
    if (typeof schema.minimum === "number" && typeof value === "number" && value < schema.minimum) {
        problems.push(`${at}: ${value} is below ${schema.minimum}`);
    }
    if (typeof schema.maximum === "number" && typeof value === "number" && value > schema.maximum) {
        problems.push(`${at}: ${value} is above ${schema.maximum}`);
    }
    if (isRecord(value)) {
        const properties = isRecord(schema.properties) ? schema.properties : {};
        for (const name of Array.isArray(schema.required) ? schema.required : []) {
            if (typeof name === "string" && !(name in value)) problems.push(`${at}: lacks \`${name}\``);
        }
        for (const [name, child] of Object.entries(value)) {
            const childSchema = properties[name];
            if (isRecord(childSchema)) {
                problems.push(...schemaViolations(childSchema, child, root, `${at}.${name}`));
            } else if (schema.additionalProperties === false) {
                problems.push(`${at}: has \`${name}\`, which the schema does not allow`);
            }
        }
    }
    return problems;
}
