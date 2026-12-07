import type { TableDescriptor } from "@corabase/types";
import { ApiError } from "@corabase/server";

import { checkConstraintNamed } from "../schema/plan/check-constraints";
import type { PostgresError } from "./pg-error-utils";

/**
 * A `23514` raised by a CHECK the schema declares, as the API error the API's
 * own check of that rule answers: `400 VALIDATION_CONSTRAINT`, with
 * `details.violations` naming the field, the rule's code (`min`,
 * `max_length`, …) and its message — so a client handles a refusal the same
 * way whichever side made it.
 *
 * `undefined` for any other error, and for a CHECK the schema does not
 * declare (someone else's), which keeps the database's generic answer.
 *
 * Never the value: Postgres's detail (`Failing row contains (…)`) is not read.
 */
export function declaredCheckViolation(pgError: PostgresError, table: TableDescriptor | undefined): ApiError | undefined {
    if (pgError.code !== "23514" || !table || !pgError.constraint) return undefined;
    const plan = checkConstraintNamed(table, pgError.constraint);
    if (!plan) return undefined;
    const { fields, code, message } = plan.violation;
    const violations = fields.map(field => ({ field, code, message }));
    return ApiError.badRequest(message, "VALIDATION_CONSTRAINT", {
        collection: table.slug,
        violations,
        messages: [message]
    });
}
