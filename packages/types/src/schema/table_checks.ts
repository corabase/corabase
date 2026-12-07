import type { PolicyExpression } from "../types/policy";

/**
 * A rule across the columns of one row, enforced by Postgres as a `CHECK`
 * constraint: `{ name: "ends_after_start", condition: policy.compare(policy.field("endsAt"), "gt", policy.field("startsAt")) }`.
 *
 * `condition` is written with the same structured expressions RLS rules use
 * (`policy.*`), restricted to what a constraint can evaluate on the row alone:
 * `and`, `or`, `not`, `true`, `false`, `compare` between columns and literals,
 * and `raw` SQL with `{column}` placeholders. Anything about the caller
 * (`authUid`, roles, claims) or another table (`existsIn`) is refused when the
 * schema compiles.
 *
 * As with every CHECK, a row for which the condition is `NULL` passes: a rule
 * comparing two nullable columns says nothing about a row where either is
 * empty.
 *
 * A write that breaks the rule is refused by the database through every door
 * — the API, SQL run as the caller, a migration — and the API answers
 * `VALIDATION_CONSTRAINT` naming the columns the condition reads and
 * `message`.
 *
 * @group Schema
 */
export interface TableCheck {
    /**
     * The rule's name: lower-case letters, digits and `_`. The constraint is
     * `<table>_<name>_check`; renaming the rule creates a new constraint.
     */
    name: string;
    /** What every row must satisfy. */
    condition: PolicyExpression;
    /** The API error when a write breaks the rule. */
    message?: string;
}
