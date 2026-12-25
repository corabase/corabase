/** Minimal OpenAPI 3.x types we care about */
export interface OpenApiSpec {
    openapi: string;
    info: { title: string; version: string; description?: string };
    servers?: { url: string; description?: string }[];
    paths: Record<string, OpenApiPathItem>;
    components?: {
        schemas?: Record<string, OpenApiSchema>;
        parameters?: Record<string, OpenApiParameter | OpenApiRef>;
        responses?: Record<string, OpenApiResponse | OpenApiRef>;
        securitySchemes?: Record<string, unknown>;
    };
    tags?: { name: string; description?: string }[];
    security?: Record<string, string[]>[];
}

/** Stands for a part of the document written once, under `components`. */
export interface OpenApiRef {
    $ref: string;
}

export interface OpenApiResponse {
    description?: string;
    content?: Record<string, { schema?: OpenApiSchema }>;
}

/**
 * One path's entry: an operation per HTTP method, beside the fields every
 * operation on the path shares.
 */
export interface OpenApiPathItem {
    summary?: string;
    description?: string;
    parameters?: (OpenApiParameter | OpenApiRef)[];
    get?: OpenApiOperation;
    put?: OpenApiOperation;
    post?: OpenApiOperation;
    delete?: OpenApiOperation;
    options?: OpenApiOperation;
    head?: OpenApiOperation;
    patch?: OpenApiOperation;
    trace?: OpenApiOperation;
}

export interface OpenApiOperation {
    operationId?: string;
    summary?: string;
    description?: string;
    tags?: string[];
    parameters?: (OpenApiParameter | OpenApiRef)[];
    requestBody?: {
        required?: boolean;
        content?: Record<string, { schema?: OpenApiSchema }>;
    };
    responses?: Record<string, OpenApiResponse | OpenApiRef>;
    security?: Record<string, string[]>[];
}

export interface OpenApiParameter {
    name: string;
    in: "query" | "path" | "header" | "cookie";
    description?: string;
    required?: boolean;
    schema?: OpenApiSchema;
}

export interface OpenApiSchema {
    type?: string;
    format?: string;
    description?: string;
    properties?: Record<string, OpenApiSchema>;
    required?: string[];
    items?: OpenApiSchema;
    enum?: (string | number)[];
    oneOf?: OpenApiSchema[];
    anyOf?: OpenApiSchema[];
    allOf?: OpenApiSchema[];
    $ref?: string;
    readOnly?: boolean;
    minimum?: number;
    maximum?: number;
    maxLength?: number;
    minLength?: number;
    default?: unknown;
    example?: unknown;
    additionalProperties?: boolean | OpenApiSchema;
}

export interface ParsedEndpoint {
    id: string;
    method: string;
    path: string;
    shortPath: string;
    summary: string;
    description: string;
    tags: string[];
    parameters: OpenApiParameter[];
    requestBody?: OpenApiOperation["requestBody"];
    responses: Record<string, OpenApiResponse>;
    security?: OpenApiOperation["security"];
    operationId?: string;
}

export interface EndpointGroup {
    tag: string;
    description?: string;
    endpoints: ParsedEndpoint[];
}
