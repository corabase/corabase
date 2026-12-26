import { getPolicyOperations } from "@corabase/utils";
import type { RlsDescriptor, SecurityOperation } from "@corabase/types";
import { rawSqlIn } from "./rls-enforcement";

/** Functions that read the caller, not the rows: Corabase's own, Supabase's, and the settings behind both. */
const CALLER_FUNCTIONS = /\b(?:(?:cora|rebase|auth)\.(?:uid|roles|role|jwt|claims?|is_request_role)|current_setting|string_to_array|coalesce|nullif|lower|upper)\s*\(/gi;

/** A word that a parenthesis follows without being called. */
const NOT_A_CALL = /\b(?:and|or|not|in|any|all|some|array|case|when|then|else|is|between|like|ilike|as|exists|select|from|where|on)\s*\(/gi;

/** What is left to call: a function of the project's own, or a `count` over a view. */
const CALL = /[\w"]\s*\(/;

/**
 * Whether a rule that covers one of `operations` may count the rows it guards:
 * "keep one owner", "three at most". It takes SQL, and a function: a policy
 * that reads its own table is refused by Postgres as recursive.
 *
 * Postgres asks such a rule of the rows as they were before the statement. Two
 * owners deleted by one statement both have another beside them, so what is
 * written in bulk under one goes a row at a time.
 */
export function rulesMayCountRows(rls: RlsDescriptor, operations: readonly SecurityOperation[]): boolean {
    return rls.rules.some(rule =>
        getPolicyOperations(rule).some(operation => operation === "all" || operations.includes(operation))
        && [rule.using, rule.withCheck, ...rawSqlIn(rule.condition), ...rawSqlIn(rule.check)].some(sql =>
            sql !== undefined && CALL.test(sql.replace(/'(?:[^']|'')*'/g, "''").replace(CALLER_FUNCTIONS, " ").replace(NOT_A_CALL, " "))));
}
