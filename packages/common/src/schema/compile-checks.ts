import type { ColumnDescriptor, PolicyExpression, PolicyOperand, TableCheck } from "@corabase/types";
import type { SchemaDefinitionProblem } from "./errors";

/**
 * What the compiler checks of a column's `access.mask` and of a table's
 * `checks`: the two declarative rules whose enforcement needs no project code.
 *
 * @module
 */

/** The column types a mask can stand in for: the masked value is text. */
const MASKABLE = new Set(["text", "varchar", "char"]);

/**
 * The problems with a column's `access.mask`, if it has one: a mask replaces
 * the value with text, so the column must hold text; a private column is on
 * no row to mask; a key column addresses rows, and a masked key addresses
 * nothing.
 *
 * @group Schema
 */
export function checkColumnMask(table: string, column: ColumnDescriptor): SchemaDefinitionProblem[] {
    if (column.access?.mask === undefined) return [];
    const refuse = (message: string): SchemaDefinitionProblem[] => [{ table, key: column.key, message }];
    if (column.private) {
        return refuse("the column is `.private()` and declares `access.mask`. A private column is on no row a caller receives; drop one of the two.");
    }
    if (!MASKABLE.has(column.type.kind)) {
        return refuse(`\`access.mask\` serves text in place of the value, and the column is ${column.type.kind}. Mask a text column, or leave \`mask\` out so the column is withheld.`);
    }
    if (column.primaryKey) {
        return refuse("a primary key cannot be masked: rows are addressed by it. Leave `mask` out.");
    }
    return [];
}

/** A rule name: what follows the table in `<table>_<name>_check`. */
const CHECK_NAME = /^[a-z][a-z0-9_]*$/;

/**
 * A table's `checks`, checked: a list of `{ name, condition, message? }`
 * with distinct names, each condition built only of what a `CHECK` can
 * evaluate on the row, naming only the table's columns (or `belongsTo`
 * relations, which stand for their foreign key).
 *
 * @group Schema
 */
export function compileTableChecks(
    table: string,
    checks: unknown,
    columnOf: (key: string) => ColumnDescriptor | undefined
): { checks?: TableCheck[]; problems: SchemaDefinitionProblem[] } {
    const problems: SchemaDefinitionProblem[] = [];
    if (checks === undefined) return { problems };
    const refuse = (message: string): void => {
        problems.push({ table, key: "checks", message });
    };
    if (!Array.isArray(checks)) {
        refuse("`checks` must be a list of `{ name, condition, message? }`.");
        return { problems };
    }
    const out: TableCheck[] = [];
    const seen = new Set<string>();
    checks.forEach((check: unknown, position: number) => {
        const at = `\`checks[${position}]\``;
        if (typeof check !== "object" || check === null || Array.isArray(check)) {
            refuse(`${at} must be \`{ name, condition, message? }\`.`);
            return;
        }
        const name: unknown = Reflect.get(check, "name");
        const condition: unknown = Reflect.get(check, "condition");
        const message: unknown = Reflect.get(check, "message");
        const extra = Object.keys(check).find(key => key !== "name" && key !== "condition" && key !== "message");
        if (extra !== undefined) refuse(`${at} has an unknown key "${extra}". Write \`{ name, condition, message? }\`.`);
        if (typeof name !== "string" || !CHECK_NAME.test(name)) {
            refuse(`${at} needs a \`name\` of lower-case letters, digits and \`_\`, starting with a letter; got ${JSON.stringify(name)}.`);
            return;
        }
        if (seen.has(name)) {
            refuse(`${at} repeats the name "${name}". Each rule names its own constraint.`);
            return;
        }
        seen.add(name);
        if (message !== undefined && typeof message !== "string") refuse(`${at} has a \`message\` that is not text.`);
        if (!isExpression(condition)) {
            refuse(`${at} needs a \`condition\`: a \`policy.*\` expression.`);
            return;
        }
        for (const why of conditionProblems(condition, columnOf)) refuse(`${at} ("${name}"): ${why}`);
        const stored: TableCheck = { name, condition };
        if (typeof message === "string") stored.message = message;
        out.push(stored);
    });
    return { checks: out, problems };
}

function isExpression(value: unknown): value is PolicyExpression {
    return typeof value === "object" && value !== null && typeof Reflect.get(value, "kind") === "string";
}

/** What a CHECK cannot hold in `condition`, one sentence each. */
function conditionProblems(
    condition: PolicyExpression,
    columnOf: (key: string) => ColumnDescriptor | undefined
): string[] {
    const problems: string[] = [];
    const operand = (value: PolicyOperand): void => {
        switch (value.kind) {
            case "field":
            case "outerField":
                if (!columnOf(value.name)) problems.push(`\`policy.field("${value.name}")\` names no column key or \`belongsTo\` relation of the table.`);
                return;
            case "literal":
                return;
            default:
                problems.push(`a check is evaluated on the row alone, and \`${value.kind}\` is about the caller. Use row-level security for rules about who writes.`);
        }
    };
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
                operand(node.left);
                operand(node.right);
                return;
            case "raw":
                for (const key of rawPlaceholders(node.sql)) {
                    if (!columnOf(key)) problems.push(`\`{${key}}\` in the raw SQL names no column key of the table.`);
                }
                return;
            default:
                problems.push(`a check is evaluated on the row alone, and \`${node.kind}\` reads the caller or another table. Use row-level security for rules about who writes.`);
        }
    };
    walk(condition);
    return problems;
}

/** The column keys a raw condition's `{column}` placeholders name, in order, each once. */
export function rawPlaceholders(sql: string): string[] {
    const out: string[] = [];
    for (const match of sql.matchAll(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g)) {
        if (!out.includes(match[1])) out.push(match[1]);
    }
    return out;
}

/**
 * The column keys a table check reads, in the order the condition names them:
 * what a refused write is reported against.
 *
 * @group Schema
 */
export function tableCheckColumnKeys(check: TableCheck): string[] {
    const out: string[] = [];
    const add = (key: string): void => {
        if (!out.includes(key)) out.push(key);
    };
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
                for (const side of [node.left, node.right]) {
                    if (side.kind === "field" || side.kind === "outerField") add(side.name);
                }
                return;
            case "raw":
                rawPlaceholders(node.sql).forEach(add);
                return;
            default:
                return;
        }
    };
    walk(check.condition);
    return out;
}
