import fs from "fs";
import path from "path";
import chalk from "chalk";
import type { TableDescriptor } from "@corabase/types";

import { out, outWarn } from "./cli-output";
import { withAppClient } from "./cli-helpers";
import { generatedSqlDir } from "./generated-sql";
import {
    EXISTING_CHECKS_SQL,
    checkDeclaredTables,
    countViolatorsStatement,
    planCheckConstraintActions,
    planCheckConstraints,
    unvalidatedChecks,
    utf16LengthFunction,
    validateCheckStatement,
    type CheckConstraintAction,
    type ExistingCheckConstraint
} from "./schema/plan/check-constraints";

/**
 * Declared validation as CHECK constraints, in the `db` commands: the
 * `checks.sql` a migration carries, the lines a `db push --dry-run` lists,
 * the apply a `db push` runs and the `--validate-checks` step.
 *
 * Atlas never sees these constraints: it manages only the CHECKs `schema.sql`
 * declares, which is none, and every other CHECK is kept out of its plan by
 * name (`undeclaredConstraintExcludes`). Corabase applies them itself, after
 * Atlas, like the triggers.
 *
 * @module
 */

/** The generated `checks.sql`, if the schema declares any constraint. */
export function readChecksDdl(sqlDir: string = generatedSqlDir()): string {
    const file = path.join(sqlDir, "checks.sql");
    if (!fs.existsSync(file)) return "";
    return fs.readFileSync(file, "utf-8").trim();
}

async function tablesIn(schemaDir: string): Promise<TableDescriptor[]> {
    const { loadTables } = await import("./schema/load-tables");
    return (await loadTables(schemaDir)).map(table => table.descriptor);
}

/** What the push would change, read from the database. */
async function plannedActions(databaseUrl: string, tables: readonly TableDescriptor[]): Promise<CheckConstraintAction[]> {
    const existing = await withAppClient(databaseUrl, async client =>
        (await client.query<ExistingCheckConstraint>(EXISTING_CHECKS_SQL)).rows);
    return planCheckConstraintActions(planCheckConstraints(tables), existing, checkDeclaredTables(tables));
}

/** One line per change, as a dry-run and an apply list them. */
export function describeCheckAction(action: CheckConstraintAction): string {
    switch (action.kind) {
        case "add":
            return `+ CHECK ${action.plan.name} on ${action.plan.schema}.${action.plan.table}: ${action.plan.expression} (NOT VALID)`;
        case "replace":
            return `~ CHECK ${action.plan.name} on ${action.plan.schema}.${action.plan.table}: ${action.plan.expression} (NOT VALID)`;
        case "drop":
            return `- CHECK ${action.constraint.name} on ${action.constraint.schema}.${action.constraint.table}: no rule declares it any more`;
        case "conflict":
            return `! CHECK ${action.plan.name} on ${action.plan.schema}.${action.plan.table}: a constraint of that name is not Corabase's; left as it is`;
    }
}

/** The lines a `db push --dry-run` prints for the CHECK constraints. Empty when nothing would change. */
export async function checkConstraintDryRunLines(databaseUrl: string, schemaDir: string): Promise<string[]> {
    const actions = await plannedActions(databaseUrl, await tablesIn(schemaDir));
    if (actions.length === 0) return [];
    return ["  CHECK constraints (declared validation):", ...actions.map(action => `       ${describeCheckAction(action)}`)];
}

/**
 * Bring the database's CHECK constraints to what the schema declares, then —
 * with `validate` — validate the ones still `NOT VALID`, naming each that
 * existing rows break instead of failing on it.
 */
export async function applyCheckConstraints(
    databaseUrl: string,
    schemaDir: string,
    options: { validate?: boolean } = {}
): Promise<void> {
    const tables = await tablesIn(schemaDir);
    const plans = planCheckConstraints(tables);
    const actions = await plannedActions(databaseUrl, tables);
    if (plans.length > 0) await withAppClient(databaseUrl, client => client.query(utf16LengthFunction()));
    const changes = actions.filter(action => action.kind !== "conflict");
    if (changes.length > 0) {
        await withAppClient(databaseUrl, async client => {
            await client.query("BEGIN");
            for (const action of changes) for (const statement of action.statements) await client.query(statement);
            await client.query("COMMIT");
        });
        out(chalk.gray(`  ✓ Applied ${changes.length} CHECK constraint change(s) (declared validation, NOT VALID)`));
    }
    for (const action of actions) {
        if (action.kind === "conflict") outWarn(chalk.yellow(`  ⚠️  ${describeCheckAction(action)}`));
    }

    const existing = await withAppClient(databaseUrl, async client =>
        (await client.query<ExistingCheckConstraint>(EXISTING_CHECKS_SQL)).rows);
    const pending = unvalidatedChecks(plans, existing);
    if (pending.length === 0) return;
    if (!options.validate) {
        out(chalk.gray(`  ${pending.length} CHECK constraint(s) hold new writes but have not read the rows already stored.`));
        out(chalk.gray("  `cora db push --validate-checks` validates them and names any rule an existing row breaks."));
        return;
    }
    for (const plan of pending) {
        const broken = await withAppClient(databaseUrl, async client =>
            Number((await client.query<{ n: number }>(countViolatorsStatement(plan))).rows[0]?.n ?? 0));
        if (broken > 0) {
            outWarn(chalk.yellow(`  ⚠️  ${plan.name}: ${broken} row(s) of ${plan.schema}.${plan.table} break it (${plan.violation.message}) — left NOT VALID.`));
            outWarn(chalk.gray(`       Find them: ${countViolatorsStatement(plan).replace("count(*)::int AS n", "*")}`));
            continue;
        }
        await withAppClient(databaseUrl, client => client.query(validateCheckStatement(plan)));
        out(chalk.gray(`  ✓ Validated ${plan.name}`));
    }
}
