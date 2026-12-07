import { isPolicyExpressionKind, isPolicyShorthand, type PolicyCondition } from "../types/policy";

/**
 * Rollups: an aggregate of a `hasMany` relation, stored on the parent row and
 * kept current by Postgres.
 *
 * `customers.total_orders` is "how many orders this customer has", and a hook
 * that recomputes it after every order write is code a project has to run, on
 * every door, forever: a seed, a `psql` session or SQL run as the caller
 * bypasses it and the number is wrong from then on. Declared instead —
 *
 * ```ts
 * totalOrders: col.integer().notNull().rollup("orders", { count: true })
 * ```
 *
 * — the planner installs triggers on the child table that recompute the
 * aggregate for every parent a write touches, whoever writes. The column is
 * read-only through the API and in the SDK.
 *
 * @module
 */

/**
 * The aggregates a rollup can store.
 *
 * @group Schema
 */
export type RollupAggregate = "count" | "sum" | "min" | "max";

/** What every authoring form of a rollup carries besides its aggregate. */
interface RollupOptionsBase {
    /**
     * Which child rows count, as data: a policy condition over the child's own
     * columns — the shorthand `{ status: "paid" }` or an expression built with
     * `policy.and` / `policy.or` / `policy.not` / `policy.compare` over
     * `policy.field(...)` and `policy.literal(...)`. A `policy.raw(...)` is the
     * escape hatch, and must read only the child row. Anything that depends
     * on the caller (`policy.authUid()`, roles, claims) or on another table
     * (`policy.existsIn`) is refused: the database recomputes the value on
     * every write, whoever makes it.
     *
     * A soft-deleted child never counts, and on two tenant-scoped tables a
     * child counts only towards a parent of its own tenant; neither needs to
     * be written here.
     */
    where?: PolicyCondition;
}

/**
 * The second argument of `.rollup(relation, options)`: which aggregate, of
 * which child column, over which child rows.
 *
 * - `{ count: true }` — how many child rows.
 * - `{ sum: "total" }` — the sum of the child column `total` (0 when there are none).
 * - `{ min: "createdAt" }`, `{ max: "createdAt" }` — the smallest or largest
 *   value (`null` when there are none).
 *
 * The column is named by its key on the child table.
 *
 * @group Schema
 */
export type RollupOptions =
    | (RollupOptionsBase & { count: true; sum?: never; min?: never; max?: never })
    | (RollupOptionsBase & { sum: string; count?: never; min?: never; max?: never })
    | (RollupOptionsBase & { min: string; count?: never; sum?: never; max?: never })
    | (RollupOptionsBase & { max: string; count?: never; sum?: never; min?: never });

/**
 * A rollup as the descriptor carries it: plain JSON, every name a key.
 *
 * @group Schema
 */
export interface RollupDescriptor {
    /** The `hasMany` relation of this table whose rows are aggregated, by its key. */
    relation: string;
    aggregate: RollupAggregate;
    /** The child column aggregated, by its key on the child table. Absent for `count`. */
    field?: string;
    /** Which child rows count, exactly as written. */
    where?: PolicyCondition;
}

const AGGREGATES: readonly RollupAggregate[] = ["count", "sum", "min", "max"];

/**
 * The {@link RollupDescriptor} an authoring call stands for, or a thrown error
 * naming what to write instead.
 *
 * @group Schema
 */
export function normalizeRollup(relation: unknown, options: unknown): RollupDescriptor {
    if (typeof relation !== "string" || relation.length === 0) {
        throw new Error("`.rollup()` takes the key of a `hasMany` relation first: `.rollup(\"orders\", { count: true })`.");
    }
    if (typeof options !== "object" || options === null || Array.isArray(options)) {
        throw new Error("`.rollup(relation, options)` takes `{ count: true }`, `{ sum: \"<column>\" }`, `{ min: \"<column>\" }` or `{ max: \"<column>\" }`.");
    }
    const named = AGGREGATES.filter(aggregate => aggregate in options && Reflect.get(options, aggregate) !== undefined);
    if (named.length !== 1) {
        throw new Error(
            `\`.rollup("${relation}", …)\` names ${named.length === 0 ? "no aggregate" : `${named.length} aggregates (${named.join(", ")})`}: ` +
            "write exactly one of `count: true`, `sum: \"<column>\"`, `min: \"<column>\"` or `max: \"<column>\"`."
        );
    }
    const aggregate = named[0];
    const value: unknown = Reflect.get(options, aggregate);
    const out: RollupDescriptor = { relation, aggregate };
    if (aggregate === "count") {
        if (value !== true) throw new Error(`\`.rollup("${relation}", { count })\` takes \`count: true\`; it counts the child rows.`);
    } else {
        if (typeof value !== "string" || value.length === 0) {
            throw new Error(`\`.rollup("${relation}", { ${aggregate} })\` names the child column to aggregate, by its key: \`{ ${aggregate}: "total" }\`.`);
        }
        out.field = value;
    }
    const where: unknown = "where" in options ? options.where : undefined;
    if (where !== undefined) {
        if (!isPolicyCondition(where)) {
            throw new Error(`\`.rollup("${relation}", { where })\` takes a policy condition: \`{ status: "paid" }\` or \`policy.compare(…)\`.`);
        }
        out.where = where;
    }
    const unknown = Object.keys(options).filter(key => key !== "where" && !(AGGREGATES as readonly string[]).includes(key));
    if (unknown.length > 0) {
        throw new Error(`\`.rollup("${relation}", …)\` does not take ${unknown.map(key => `\`${key}\``).join(", ")}: it takes one aggregate and an optional \`where\`.`);
    }
    return out;
}

const isPolicyCondition = (value: unknown): value is PolicyCondition =>
    isPolicyShorthand(value)
    || (typeof value === "object" && value !== null && "kind" in value && isPolicyExpressionKind(value.kind));
