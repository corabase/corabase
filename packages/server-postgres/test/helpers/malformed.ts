/**
 * Malformed input, for the tests that pin how the planner treats a value its
 * types exclude — a hand-written config or JSON read at runtime can carry one.
 *
 * The fixture is built valid, so the compiler checks everything else about it,
 * and the out-of-type fields are written over it at runtime. Its static type is
 * left as it was: the point is the value the code receives, not a new type.
 */
export function malformed<T extends object>(value: T, fields: Record<string, unknown>): T {
    for (const [key, field] of Object.entries(fields)) Reflect.set(value, key, field);
    return value;
}
