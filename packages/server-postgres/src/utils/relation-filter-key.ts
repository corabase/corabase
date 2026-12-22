import type { RelationDescriptor } from "@corabase/types";
import type { RuntimeTable } from "../model/runtime-table";

/**
 * Split `applications.status` into the relation and the column it addresses.
 *
 * One dot, and only the first one: a relation name cannot contain a dot, and
 * everything after it is handed to the target as a single column key. A second
 * dot would be a second hop — `talents.applications.job.title` — which is a
 * different feature (it needs a chain of subqueries, and a chain has to decide
 * what "some" means at every level), so it is refused rather than silently read
 * as a column named `job.title` that no table has.
 *
 * Returns `undefined` for a field with no dot, which leaves every existing
 * filter on exactly the path it took before.
 */
export function parseRelationFieldPath(field: string): { relationKey: string; fieldKey: string } | undefined {
    const dot = field.indexOf(".");
    if (dot <= 0 || dot === field.length - 1) return undefined;
    return { relationKey: field.slice(0, dot), fieldKey: field.slice(dot + 1) };
}

/**
 * The relation a filter key goes through to another table, or `undefined` for
 * a key that reads this row alone — an owning relation's own key included.
 */
export function relationOfFilterKey(owner: RuntimeTable, field: string): RelationDescriptor | undefined {
    const relation = owner.relations.get(field);
    if (relation) return relation.kind === "belongsTo" ? undefined : relation;
    const path = parseRelationFieldPath(field);
    return path ? owner.relations.get(path.relationKey) : undefined;
}
