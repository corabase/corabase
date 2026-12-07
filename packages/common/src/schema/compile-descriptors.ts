/**
 * From plain-JSON {@link TableDescriptor}s to the tables the server runs on,
 * with no `defineTable` source in the process.
 *
 * A project's descriptors are everything its tables say as data: columns,
 * relations, row-level security, tenancy, soft delete, history, search,
 * indexes, views, the auth table's roles and scopes. The planner plans from
 * them and the data path serves from them, so a process given only the
 * descriptors — `JSON.parse(JSON.stringify(compileSchema(defs).map(t => t.descriptor)))`
 * — serves the same tables the definitions would. What it does not have is
 * code: a table's hooks and its columns' transforms are named on the
 * descriptor (`hooks`, `ColumnDescriptor.transforms`) and run only where the
 * source runs. `listProjectCode` lists them.
 *
 * @module
 */
import type { CompiledTable, TableDescriptor } from "@corabase/types";

import { SchemaDefinitionError, type SchemaDefinitionProblem } from "./errors";
import { keyTypeProblem } from "./validate-tables";
import { tableDefsFromDescriptors } from "./descriptor-to-def";

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);

const isString = (value: unknown): value is string => typeof value === "string" && value.length > 0;

const RLS_POSTURES = new Set(["admin-only", "rules", "external", "unmanaged", "view"]);

/**
 * What is wrong with one value that should be a {@link TableDescriptor}, as
 * far as a reader that serves it needs to know: its names, its columns, its
 * key, its relations and its row-level security are present and typed. Empty
 * when it is one.
 *
 * Descriptors reach a backend as JSON, written by a build or by hand, so this
 * is checked at run time whatever the type says.
 *
 * @group Schema
 */
export function tableDescriptorProblems(value: unknown, index = 0): SchemaDefinitionProblem[] {
    if (!isRecord(value)) {
        return [{ table: `#${index}`, message: "is not a table descriptor: expected an object." }];
    }
    const table = isString(value.name) ? value.name : `#${index}`;
    const problems: SchemaDefinitionProblem[] = [];
    const refuse = (message: string, key?: string): void => {
        problems.push(key === undefined ? { table, message } : { table, key, message });
    };
    for (const field of ["name", "slug", "table", "schema"] as const) {
        if (!isString(value[field])) refuse(`has no \`${field}\`: a table descriptor names its table, slug, SQL table and schema.`);
    }
    if (value.kind !== "table" && value.kind !== "view") refuse("has no `kind`: a descriptor is a \"table\" or a \"view\".");
    if (!Array.isArray(value.columns) || value.columns.length === 0) {
        refuse("has no `columns`.");
    } else {
        value.columns.forEach((column: unknown, position) => {
            if (!isRecord(column) || !isString(column.key) || !isString(column.column)) {
                refuse(`has a column (#${position}) without a \`key\` and a \`column\`.`);
                return;
            }
            if (!isRecord(column.type) || !isString(column.type.kind)) refuse("has no `type`.", column.key);
            if (typeof column.nullable !== "boolean") refuse("has no `nullable`.", column.key);
        });
    }
    if (!Array.isArray(value.primaryKey) || !value.primaryKey.every(isString)) refuse("has no `primaryKey`: a list of column keys, possibly empty.");
    if (!Array.isArray(value.relations)) {
        refuse("has no `relations`: a list, possibly empty.");
    } else {
        value.relations.forEach((relation: unknown, position) => {
            if (!isRecord(relation) || !isString(relation.name) || !isString(relation.kind) || !isString(relation.target)) {
                refuse(`has a relation (#${position}) without a \`name\`, a \`kind\` and a \`target\`.`);
            }
        });
    }
    const rls = value.rls;
    if (!isRecord(rls) || !isString(rls.posture) || !RLS_POSTURES.has(rls.posture) || !Array.isArray(rls.rules) || typeof rls.defaultPolicies !== "boolean") {
        refuse("has no usable `rls`: a `posture`, its `rules` and `defaultPolicies`.");
    }
    return problems;
}

/** What is wrong with the set as a whole: duplicate slugs, keys and targets that are not there. */
function setProblems(descriptors: readonly TableDescriptor[]): SchemaDefinitionProblem[] {
    const problems: SchemaDefinitionProblem[] = [];
    const slugs = new Map<string, string>();
    for (const descriptor of descriptors) {
        const other = slugs.get(descriptor.slug);
        if (other !== undefined) {
            problems.push({ table: descriptor.name, message: `has the slug "${descriptor.slug}", which "${other}" already has. Every table is served under its own slug.` });
        } else {
            slugs.set(descriptor.slug, descriptor.name);
        }
    }
    for (const descriptor of descriptors) {
        const columns = new Map(descriptor.columns.map(column => [column.key, column]));
        for (const key of descriptor.primaryKey) {
            const column = columns.get(key);
            if (column === undefined) {
                problems.push({ table: descriptor.name, key, message: "is in the `primaryKey` and is not one of the columns." });
                continue;
            }
            const problem = keyTypeProblem(column.type, column.semantic);
            if (problem !== undefined) problems.push({ table: descriptor.name, key, message: problem });
        }
        for (const relation of descriptor.relations) {
            if (!slugs.has(relation.target)) {
                problems.push({
                    table: descriptor.name,
                    key: relation.name,
                    message: `points at "${relation.target}", and no descriptor in the set has that slug.`
                });
            }
        }
    }
    return problems;
}

/**
 * Compile plain-JSON table descriptors into the tables the server runs on:
 * what a backend given `tableDescriptors` serves.
 *
 * Each descriptor is kept exactly as given. It is the whole of what the
 * planner plans from and the data path serves from, so the tables, policies,
 * routes and rows are those the definitions it was compiled from would give.
 * Beside it, `def` is a stand-in lowered from the descriptor itself
 * (`tableDefsFromDescriptors` with `standIn`): it states the same data and no
 * code. No table comes back with `hooks`, `transforms` or `auth` hooks: a
 * descriptor names the hooks a table declares (`hooks`,
 * `ColumnDescriptor.transforms`, `auth.hooks`) and never carries them, so the
 * names stay on the descriptor and nothing runs.
 *
 * Fail closed, like `compileSchema`: one {@link SchemaDefinitionError} with
 * every problem — a value that is not a descriptor, two tables with one slug,
 * a key column that is missing or cannot be a key, a relation to a slug not in
 * the set, a view whose descriptor carries no `query` — and nothing is
 * returned.
 *
 * Pure: nothing is registered, nothing is called.
 *
 * @example
 * ```ts
 * const json = JSON.stringify(compileSchema(defs).map(table => table.descriptor));
 * const tables = compileTableDescriptors(JSON.parse(json)); // no defineTable needed
 * ```
 *
 * @group Schema
 */
export function compileTableDescriptors(descriptors: readonly TableDescriptor[]): CompiledTable[] {
    const shapeProblems = descriptors.flatMap((descriptor: unknown, index) => tableDescriptorProblems(descriptor, index));
    if (shapeProblems.length > 0) throw new SchemaDefinitionError(shapeProblems);
    const problems = setProblems(descriptors);
    if (problems.length > 0) throw new SchemaDefinitionError(problems);
    const defs = tableDefsFromDescriptors(descriptors, { standIn: true });
    return descriptors.map((descriptor, index) => ({ descriptor, def: defs[index] }));
}
