import { canonicalSchemaPayload, computeSchemaVersion, LEGACY_SCHEMA_VERSION_PREFIX } from "../src/types/schema_version";
import type { TableDescriptor } from "../src/schema/descriptor";

/**
 * The schema version is computed from table descriptors. It must move exactly
 * when the compiled schema moves, and never because of the order tables were
 * exported in or what a hook's code does.
 */

const table = (slug: string, extra: Partial<TableDescriptor> = {}): TableDescriptor => ({
    name: slug,
    slug,
    table: slug,
    schema: "public",
    kind: "table",
    columns: [
        { key: "id", column: "id", type: { kind: "uuid" }, nullable: false, primaryKey: true },
        { key: "title", column: "title", type: { kind: "text" }, nullable: true }
    ],
    primaryKey: ["id"],
    relations: [],
    rls: { posture: "admin-only", rules: [], defaultPolicies: true },
    ...extra
});

describe("computeSchemaVersion", () => {
    it("is prefixed v2, which a v1 (collection) stamp can never equal", () => {
        const version = computeSchemaVersion([table("posts")]);
        expect(version).toMatch(/^v2:[0-9a-f]{16}$/);
        expect(version.startsWith(LEGACY_SCHEMA_VERSION_PREFIX)).toBe(false);
    });

    it("does not depend on the order the tables come in, or on key order", () => {
        const a = table("authors");
        const b = table("posts");
        expect(computeSchemaVersion([a, b])).toBe(computeSchemaVersion([b, a]));
        const { name, slug, ...rest } = b;
        const reordered: TableDescriptor = { ...rest, slug, name };
        expect(canonicalSchemaPayload([reordered])).toBe(canonicalSchemaPayload([b]));
    });

    it("moves when a column changes", () => {
        const base = table("posts");
        const changed = table("posts", {
            columns: [...base.columns, { key: "views", column: "views", type: { kind: "integer" }, nullable: true }]
        });
        expect(computeSchemaVersion([changed])).not.toBe(computeSchemaVersion([base]));
    });

    it("moves when a hook is added — hooks are presence flags, never code", () => {
        expect(computeSchemaVersion([table("posts", { hooks: { afterRead: true } })]))
            .not.toBe(computeSchemaVersion([table("posts")]));
        expect(canonicalSchemaPayload([table("posts", { hooks: { afterRead: true } })])).toContain("\"afterRead\":true");
    });

    it("moves when the row-level security posture changes", () => {
        const opened = table("posts", {
            rls: { posture: "rules", rules: [{ operation: "select", access: "public" }], defaultPolicies: true }
        });
        expect(computeSchemaVersion([opened])).not.toBe(computeSchemaVersion([table("posts")]));
    });

    it("of no tables is stable", () => {
        expect(computeSchemaVersion([])).toBe(computeSchemaVersion([]));
    });
});

describe("the schema version across the 0.40 rename", () => {
    const users = (spelling: "rebase" | "cora"): TableDescriptor => table("users", {
        schema: spelling,
        rls: {
            posture: "rules",
            rules: [{
                operation: "select",
                pgRoles: [`${spelling}_user`],
                using: `${spelling}.uid() IS NULL OR id = ${spelling}.uid()::uuid OR string_to_array(${spelling}.roles(), ',') && ARRAY['admin']`
            }],
            defaultPolicies: true
        }
    });

    it("is the same whether the framework's names are spelled rebase or cora", () => {
        expect(computeSchemaVersion([table("posts"), users("cora")])).toBe(computeSchemaVersion([table("posts"), users("rebase")]));
    });

    it("still moves when the app's own schema does", () => {
        expect(computeSchemaVersion([table("posts", { schema: "content" }), users("cora")]))
            .not.toBe(computeSchemaVersion([table("posts"), users("cora")]));
    });

    /**
     * Whether a `via` can be written through is this framework's verdict on the
     * tables, not part of them: 1.0 narrowed it, and an unchanged project's
     * bundle, SDK and database must not read as out of date for it.
     */
    it("does not move when only the verdict on a via's writability does", () => {
        const products = (writable: boolean, on: string): TableDescriptor => table("products", {
            relations: [{
                name: "orders", kind: "via", target: "orders", cardinality: "many", writable,
                steps: [
                    { table: "order_items", on: { from: "id", to: on } },
                    { table: "orders", on: { from: "order_id", to: "id" } }
                ]
            }]
        });
        expect(computeSchemaVersion([products(false, "product_id")])).toBe(computeSchemaVersion([products(true, "product_id")]));
        expect(computeSchemaVersion([products(false, "item_id")])).not.toBe(computeSchemaVersion([products(false, "product_id")]));
        // Hashed as a version up to 0.43 hashed it, which is what is stamped.
        expect(canonicalSchemaPayload([products(false, "product_id")])).toContain("\"writable\":true");
    });
});
