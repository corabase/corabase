/**
 * Options a relation was given that its builder does not have.
 *
 * `rel.belongsTo(() => users, { column: "written_by" })` type checks — the
 * options are read as a generic, so TypeScript reports no extra key — and the
 * key was dropped without a word: the relation went to `author_id`, a column
 * the next push added beside the one that holds the links.
 */
import { isTableDef, type CompiledTable, type RelationDef } from "@corabase/types";

const FIELD_RULES = ["access", "private"];
const OPTIONS: Readonly<Record<RelationDef["kind"], readonly string[]>> = {
    belongsTo: ["localKey", "notNull", "unique", "onDelete", "onUpdate", "index", "constraint", ...FIELD_RULES],
    hasOne: ["foreignKey", "sourceKey", ...FIELD_RULES],
    hasMany: ["foreignKey", "sourceKey", "orderBy", ...FIELD_RULES],
    manyToMany: ["through", "sourceKey", "targetKey", "pivot", "onDelete", ...FIELD_RULES],
    via: ["steps", "cardinality", ...FIELD_RULES]
};
const BUILT = new Set(["brand", "kind", "target"]);

/** One line per option no builder has, saying what the relation does without it. */
export function unknownRelationOptionLines(tables: readonly CompiledTable[]): string[] {
    return tables.flatMap(({ def, descriptor }) => !isTableDef(def) ? [] : Object.entries(def.config.relations ?? {}).flatMap(([name, relation]) => {
        const known = OPTIONS[relation.kind];
        const compiled = descriptor.relations.find(each => each.name === name);
        const does = compiled?.kind === "belongsTo" ? ` The relation uses the column "${compiled.localKey}".`
            : compiled?.kind === "hasOne" || compiled?.kind === "hasMany" ? ` The relation uses the column "${compiled.foreignKey}" of ${compiled.target}.`
                : "";
        return Object.keys(relation).filter(key => !BUILT.has(key) && !known.includes(key)).map(key =>
            `${descriptor.slug}.${name}: \`${key}\` is not an option of rel.${relation.kind} and is ignored.${does} Its options: ${known.join(", ")}.`);
    }));
}
