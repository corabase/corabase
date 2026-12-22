import type { BranchSchemaChange } from "@corabase/types";
import { branchDiffHeadline, summarizeBranchSchemaDiff } from "../src/components/Branches/summarizeBranchDiff";
import { isNoisyLogEntry } from "../src/components/LogsExplorer/logEntryView";

describe("Studio intent summaries & noise filtering", () => {
    it("groups branch schema changes into breaking/altered, access/RLS, additive, and mechanical buckets", () => {
        const changes: BranchSchemaChange[] = [
            { object: "column", change: "dropped", schema: "public", table: "posts", name: "legacy" },
            { object: "policy", change: "added", schema: "public", table: "posts", name: "posts_owner" },
            { object: "table", change: "added", schema: "public", table: "invoices" },
            { object: "index", change: "added", schema: "public", table: "invoices", name: "idx_invoices_id" }
        ];

        const guide = summarizeBranchSchemaDiff(changes);
        expect(guide.destructive).toHaveLength(1);
        expect(guide.access).toHaveLength(1);
        expect(guide.additive).toHaveLength(1);
        expect(guide.mechanical).toHaveLength(1);
        expect(guide.meaningfulCount).toBe(3);

        const t = (key: string, vars?: Record<string, number>) => `${key}=${vars?.count}`;
        expect(branchDiffHeadline(guide, t)).toBe(
            "studio_branch_diff_headline_breaking=1 · studio_branch_diff_headline_access=1 · studio_branch_diff_headline_additive=1 · studio_branch_diff_headline_mechanical=1"
        );
    });

    it("filters 2xx healthcheck/polling log entries while preserving errors and API traffic", () => {
        expect(isNoisyLogEntry({ level: "info", metadata: { method: "GET", path: "/api/health", status: 200 } })).toBe(true);
        expect(isNoisyLogEntry({ level: "info", metadata: { method: "GET", path: "/favicon.ico", status: 200 } })).toBe(true);
        expect(isNoisyLogEntry({ level: "error", metadata: { method: "GET", path: "/api/health", status: 500 } })).toBe(false);
        expect(isNoisyLogEntry({ level: "info", metadata: { method: "POST", path: "/api/data/posts", status: 201 } })).toBe(false);
    });
});
