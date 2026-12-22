/**
 * The checks a `.rollup()` column needs, which only the whole set of tables can
 * answer: the relation it names, the child table that relation reaches, and the
 * child columns its aggregate and its `where` read.
 *
 * Shared with the planner: {@link rollupConditionExpression} is how both turn a
 * rollup's `where` into the one expression the trigger compiles, so a condition
 * the compiler accepted is exactly the condition the database enforces.
 */
import {
    isNumericColumnType,
    isTemporalColumnType,
    isTextColumnType,
    type ColumnDescriptor,
    type PolicyExpression,
    type RollupDescriptor,
    type TableDescriptor
} from "@corabase/types";
import { policyConditionToExpression } from "../util/policy/policyCondition";
import type { SchemaDefinitionProblem } from "./errors";

/**
 * The dollar-quote tag the trigger function's body is written in. A raw
 * `where` holding it would close the body early, so it is refused.
 */
export const ROLLUP_BODY_TAG = "$cora_rollup$";

/** The `where` of a rollup as one expression, or `undefined` when it has none. */
export function rollupConditionExpression(rollup: RollupDescriptor, table?: string): PolicyExpression | undefined {
    if (rollup.where === undefined) return undefined;
    return policyConditionToExpression(rollup.where, { table, clause: "condition" });
}

/**
 * The child keys a rollup condition names through `policy.field(...)`, and
 * whether it holds raw SQL (which may read any column).
 */
export function rollupConditionFields(expression: PolicyExpression | undefined): { fields: string[]; raw: boolean } {
    const fields = new Set<string>();
    let raw = false;
    const walk = (node: PolicyExpression): void => {
        switch (node.kind) {
            case "and":
            case "or":
                node.operands.forEach(walk);
                return;
            case "not":
                walk(node.operand);
                return;
            case "compare":
                for (const operand of [node.left, node.right]) if (operand.kind === "field") fields.add(operand.name);
                return;
            case "raw":
                raw = true;
                return;
            default:
                return;
        }
    };
    if (expression) walk(expression);
    return { fields: [...fields].sort(), raw };
}

/**
 * What a rollup condition may not say, each as a sentence: a node that depends
 * on the caller or on another table, a `field` the child does not have.
 */
export function rollupConditionProblems(expression: PolicyExpression, hasField: (key: string) => boolean): string[] {
    const problems: string[] = [];
    const walk = (node: PolicyExpression): void => {
        switch (node.kind) {
            case "true":
            case "false":
                return;
            case "and":
            case "or":
                node.operands.forEach(walk);
                return;
            case "not":
                walk(node.operand);
                return;
            case "compare":
                for (const operand of [node.left, node.right]) {
                    if (operand.kind === "field") {
                        if (!hasField(operand.name)) problems.push(`\`policy.field("${operand.name}")\` names no column of the child table`);
                    } else if (operand.kind !== "literal") {
                        problems.push(
                            `\`${operand.kind}\` depends on who is writing, and the database recomputes a rollup on every write ` +
                            "whoever makes it; compare child columns with literals"
                        );
                    }
                }
                return;
            case "raw":
                if (node.sql.includes(ROLLUP_BODY_TAG)) problems.push(`raw SQL may not contain \`${ROLLUP_BODY_TAG}\``);
                return;
            case "existsIn":
                problems.push("`policy.existsIn` reads another table, whose writes do not recompute the rollup; filter on the child's own columns");
                return;
            default:
                problems.push(`\`${node.kind}\` depends on who is writing, and the database recomputes a rollup on every write whoever makes it`);
        }
    };
    walk(expression);
    return problems;
}

const typeFamily = (column: ColumnDescriptor): "number" | "time" | "text" | "other" =>
    isNumericColumnType(column.type) ? "number"
        : isTemporalColumnType(column.type) ? "time"
            : isTextColumnType(column.type) ? "text"
                : "other";

/** The column a key names on a table: a column key, or a `belongsTo` relation standing for its foreign key. */
export function rollupChildColumn(child: TableDescriptor, key: string): ColumnDescriptor | undefined {
    const direct = child.columns.find(c => c.key === key);
    if (direct) return direct;
    const link = child.relations.find(r => r.name === key && r.kind === "belongsTo");
    return link && link.kind === "belongsTo" ? child.columns.find(c => c.key === link.localField) : undefined;
}

/**
 * Every problem with every `.rollup()` column of `descriptors`, each naming the
 * table, the column and what to write instead.
 */
export function checkRollups(descriptors: readonly TableDescriptor[]): SchemaDefinitionProblem[] {
    const problems: SchemaDefinitionProblem[] = [];
    const bySlug = new Map(descriptors.map(d => [d.slug, d]));
    for (const table of descriptors) {
        for (const column of table.columns) {
            const rollup = column.rollup;
            if (!rollup) continue;
            const refuse = (message: string): void => {
                problems.push({ table: table.name, key: column.key, message });
            };
            const call = `\`.rollup("${rollup.relation}", …)\``;
            if (table.kind !== "table") {
                refuse(`${call} is declared on a view; a view stores nothing. Declare it on a table.`);
                continue;
            }
            if (column.generated) refuse(`${call} and \`.generatedAlwaysAs()\` contradict each other: keep one of the two.`);
            if (column.stamp) refuse(`${call} and a stamp (\`.onCreateNow()\`, \`.onUpdateUser()\`, …) contradict each other: the database writes a rollup.`);
            if (column.primaryKey) refuse(`${call} cannot be part of the primary key: its value changes with every child write.`);
            if (column.transforms?.beforeSave) refuse(`${call} and a \`.transform({ beforeSave })\` contradict each other: nobody but the database writes a rollup.`);
            const countLike = rollup.aggregate === "count" || rollup.aggregate === "sum";
            const zeroDefault = column.default?.kind === "literal" && column.default.value === 0;
            if (countLike && column.default !== undefined && !zeroDefault) {
                refuse(`${call} stores 0 for a row with no child rows, so its column defaults to 0: drop the column's own default.`);
            }
            if (!countLike && column.default !== undefined) {
                refuse(`${call} stores null for a row with no child rows: drop the column's default.`);
            }
            if (!countLike && !column.nullable) {
                refuse(`${call} is null for a row with no child rows, so its column cannot be \`.notNull()\`.`);
            }

            const relation = table.relations.find(r => r.name === rollup.relation);
            if (!relation) {
                const many = table.relations.filter(r => r.kind === "hasMany").map(r => `"${r.name}"`);
                refuse(`${call} names no relation of the table. ${many.length > 0 ? `Its \`hasMany\` relations are ${many.join(", ")}.` : "Declare the `hasMany` relation under `relations` first."}`);
                continue;
            }
            if (relation.kind !== "hasMany") {
                refuse(`${call} aggregates the rows of a \`hasMany\` relation, and "${rollup.relation}" is a \`${relation.kind}\`.`);
                continue;
            }
            const child = bySlug.get(relation.target);
            if (!child) {
                refuse(`${call}: the relation's target "${relation.target}" is not among the compiled tables.`);
                continue;
            }
            if (child.kind !== "table") {
                refuse(`${call}: "${child.name}" is a view, and a view has no writes to recompute on. Aggregate a table.`);
                continue;
            }
            if (!child.columns.some(c => c.column === relation.foreignKey)) {
                refuse(`${call}: "${child.name}" has no column "${relation.foreignKey}" pointing back here. Declare the \`belongsTo\` on "${child.name}", or name its column with \`foreignKey\`.`);
            }

            if (rollup.aggregate === "count") {
                if (!isNumericColumnType(column.type)) refuse(`${call} stores a count: make the column a number (\`col.integer()\`).`);
            } else {
                const field = rollup.field ?? "";
                const source = rollupChildColumn(child, field);
                if (!source) {
                    refuse(`${call} aggregates "${field}", which is no column of "${child.name}". Name a column by its key.`);
                } else if (source.private) {
                    refuse(`${call} aggregates "${field}", a \`.private()\` column of "${child.name}": a rollup is served to every reader of this table.`);
                } else if (source.access?.read !== undefined && column.private !== true && column.access?.read === undefined) {
                    refuse(`${call} aggregates "${field}", which only some roles may read on "${child.name}", into a column every reader of this table is served. Give this column a \`read\` list too: \`.access({ read: [...] })\`.`);
                } else if (rollup.aggregate === "sum") {
                    if (!isNumericColumnType(source.type)) refuse(`${call} sums "${field}", which is not a number.`);
                    if (!isNumericColumnType(column.type)) refuse(`${call} stores a sum: make the column a number (\`col.numeric()\`).`);
                } else {
                    const family = typeFamily(source);
                    if (family === "other") {
                        refuse(`${call} takes the ${rollup.aggregate} of "${field}", and only a number, a time or a text column has one.`);
                    } else if (typeFamily(column) !== family) {
                        refuse(`${call} stores the ${rollup.aggregate} of "${field}", a ${family} column: give this column the same kind of type.`);
                    }
                }
            }

            if (rollup.where !== undefined) {
                let expression: PolicyExpression | undefined;
                try {
                    expression = rollupConditionExpression(rollup, table.name);
                } catch (error) {
                    refuse(`${call} has a \`where\` that is no policy condition: ${error instanceof Error ? error.message : String(error)}`);
                }
                if (expression) {
                    for (const problem of rollupConditionProblems(expression, key => rollupChildColumn(child, key) !== undefined)) {
                        refuse(`${call} \`where\`: ${problem}.`);
                    }
                }
            }
        }
    }
    return problems;
}
