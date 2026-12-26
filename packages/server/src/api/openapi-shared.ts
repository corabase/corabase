/**
 * What the operations of an OpenAPI document say alike, said once.
 *
 * Every table's routes take the same list parameters and refuse in the same
 * ways, so a document that spells them out on each operation is mostly
 * repetition: 14 MB for 200 tables. A parameter, an answer, a body or a body's
 * property that stands on more than one operation moves to `components`, and a
 * `$ref` takes its place. Resolving the refs gives the document back.
 */

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);

type Section = "parameters" | "responses" | "requestBodies" | "schemas";

const STATUS_NAMES: Record<string, string> = {
    200: "OK", 201: "Created", 204: "NoContent",
    400: "BadRequest", 401: "Unauthorized", 403: "Forbidden", 404: "NotFound", 409: "Conflict",
    412: "PreconditionFailed", 413: "ContentTooLarge", 422: "UnprocessableContent", 428: "PreconditionRequired", 429: "TooManyRequests",
    500: "InternalServerError", 501: "NotImplemented", 503: "ServiceUnavailable", 504: "GatewayTimeout"
};

/** One section of `components`: what is offered to it, how often, and the name each took. */
class Shared {
    private readonly seen = new Map<string, { name?: string; count: number; value: Json }>();
    /** The text of an object already read: the callers hand the same objects over and over. */
    private readonly texts = new Map<Json, string>();
    private readonly taken: Set<string>;

    constructor(private readonly section: Section, private readonly into: Json) {
        this.taken = new Set(Object.keys(into));
    }

    private entry(value: Json) {
        let text = this.texts.get(value);
        if (text === undefined) this.texts.set(value, text = JSON.stringify(value));
        let entry = this.seen.get(text);
        if (!entry) this.seen.set(text, entry = { count: 0, value });
        return entry;
    }

    count(value: Json): void {
        this.entry(value).count += 1;
    }

    /** `value`, or the `$ref` to it when more than one operation says it. A second value of the same name is told apart by the operation it was met on. */
    refer(value: Json, name: string, operationId: string): Json {
        const entry = this.entry(value);
        if (entry.count < 2) return value;
        if (entry.name === undefined) {
            const plain = name.replace(/[^a-zA-Z0-9._-]/g, "_");
            let free = this.taken.has(plain) ? `${plain}.${operationId}` : plain;
            for (let n = 2; this.taken.has(free); n++) free = `${plain}.${operationId}.${n}`;
            this.taken.add(free);
            entry.name = free;
            this.into[free] = entry.value;
        }
        return { $ref: `#/components/${this.section}/${entry.name}` };
    }
}

/** The JSON body's own schema and its properties, when it lists them inline. */
function inlineBody(operation: Json): { body: Json; media: Json; schema: Json; properties: Json } | undefined {
    const body = operation.requestBody;
    const media = isObject(body) && isObject(body.content) ? body.content["application/json"] : undefined;
    const schema = isObject(media) ? media.schema : undefined;
    const properties = isObject(schema) ? schema.properties : undefined;
    return isObject(body) && isObject(media) && isObject(schema) && isObject(properties) ? { body, media, schema, properties } : undefined;
}

/**
 * Move what several operations of `paths` say alike to `components`, in place.
 * An object the document names more than once is read, never changed.
 */
export function shareAcrossOperations(paths: Json, components: Json): void {
    const operations = Object.values(paths).filter(isObject).flatMap(item => Object.values(item).filter(isObject));
    const schemas = isObject(components.schemas) ? components.schemas : {};
    const sections = { parameters: {}, responses: {}, requestBodies: {} };
    const parameters = new Shared("parameters", sections.parameters);
    const responses = new Shared("responses", sections.responses);
    const bodies = new Shared("requestBodies", sections.requestBodies);
    // A table's schema has a PascalCase name, so a dotted one is never a table's.
    const properties = new Shared("schemas", schemas);

    const listOf = (operation: Json) => Array.isArray(operation.parameters) ? operation.parameters.filter(isObject) : [];
    const answersOf = (operation: Json) => Object.entries(isObject(operation.responses) ? operation.responses : {})
        .flatMap(([status, answer]) => isObject(answer) ? [[status, answer] as const] : []);
    // A property that already is a `$ref`, or says less than one, stays.
    const worthSharing = (property: unknown): property is Json => isObject(property) && !("$ref" in property) && "description" in property;

    for (const operation of operations) {
        for (const parameter of listOf(operation)) parameters.count(parameter);
        for (const [, answer] of answersOf(operation)) responses.count(answer);
        for (const property of Object.values(inlineBody(operation)?.properties ?? {})) {
            if (worthSharing(property)) properties.count(property);
        }
    }

    for (const operation of operations) {
        const id = String(operation.operationId);
        if (operation.parameters !== undefined) {
            operation.parameters = listOf(operation).map(parameter => parameters.refer(parameter, `${parameter.in}.${parameter.name}`, id));
        }
        operation.responses = Object.fromEntries(answersOf(operation).map(([status, answer]) =>
            [status, responses.refer(answer, STATUS_NAMES[status] ?? `Status${status}`, id)]));
        const inline = inlineBody(operation);
        if (inline) {
            const { body, media, schema } = inline;
            operation.requestBody = {
                ...body,
                content: {
                    "application/json": {
                        ...media,
                        schema: {
                            ...schema,
                            properties: Object.fromEntries(Object.entries(inline.properties).map(([name, property]) =>
                                [name, worthSharing(property) ? properties.refer(property, `body.${name}`, id) : property]))
                        }
                    }
                }
            };
        }
    }

    // Last, once their properties are refs: the bodies of every nested listing are then one.
    for (const { requestBody } of operations) if (isObject(requestBody)) bodies.count(requestBody);
    for (const operation of operations) {
        if (isObject(operation.requestBody)) {
            operation.requestBody = bodies.refer(operation.requestBody, "Body", String(operation.operationId));
        }
    }

    for (const [name, section] of Object.entries(sections)) {
        if (Object.keys(section).length > 0) components[name] = section;
    }
}
