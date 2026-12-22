import type { BranchSchemaChange } from "@corabase/types";

export interface BranchDiffGuide {
    /** Destructive or potentially breaking changes (drops, column/constraint alterations). */
    destructive: BranchSchemaChange[];
    /** Access control & RLS changes (policies, RLS toggles). */
    access: BranchSchemaChange[];
    /** Safe additive changes (new tables, columns, enums, views, functions). */
    additive: BranchSchemaChange[];
    /** Mechanical index/trigger changes separated to reduce reviewer fatigue. */
    mechanical: BranchSchemaChange[];
    /** Total meaningful (non-mechanical) schema changes. */
    meaningfulCount: number;
}

const MECHANICAL_OBJECTS: ReadonlySet<BranchSchemaChange["object"]> = new Set(["index", "trigger"]);

/**
 * Group raw `BranchSchemaChange` entries into a human-readable intent guide
 * (Linear "Guides" pattern): reviewers approve the risk & access impact first,
 * then drill into individual SQL diffs.
 */
export function summarizeBranchSchemaDiff(changes: readonly BranchSchemaChange[]): BranchDiffGuide {
    const destructive: BranchSchemaChange[] = [];
    const access: BranchSchemaChange[] = [];
    const additive: BranchSchemaChange[] = [];
    const mechanical: BranchSchemaChange[] = [];

    for (const change of changes) {
        if (change.object === "policy" || change.object === "rls") {
            access.push(change);
            continue;
        }
        if (MECHANICAL_OBJECTS.has(change.object) && change.change !== "dropped") {
            mechanical.push(change);
            continue;
        }
        if (change.change === "dropped" || change.change === "altered") {
            destructive.push(change);
            continue;
        }
        additive.push(change);
    }

    const meaningfulCount = destructive.length + access.length + additive.length;

    return {
        destructive,
        access,
        additive,
        mechanical,
        meaningfulCount
    };
}

export function formatSchemaTarget(change: BranchSchemaChange): string {
    return `${change.schema}.${change.table}${change.name ? `.${change.name}` : ""}`;
}

/** The guide in one line: how much of each kind there is. */
export function branchDiffHeadline(guide: BranchDiffGuide, t: (key: string, vars?: Record<string, number>) => string): string {
    const parts = [
        [guide.destructive, "studio_branch_diff_headline_breaking"] as const,
        [guide.access, "studio_branch_diff_headline_access"] as const,
        [guide.additive, "studio_branch_diff_headline_additive"] as const,
        [guide.mechanical, "studio_branch_diff_headline_mechanical"] as const
    ].filter(([changes]) => changes.length > 0)
        .map(([changes, key]) => t(key, { count: changes.length }));
    return parts.length > 0 ? parts.join(" · ") : t("studio_branch_diff_headline_none");
}
