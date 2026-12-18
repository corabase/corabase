import { normalizeToRowRelation } from "../src/util/normalize_entity_relation";
import { RowRelation } from "../src/types/entity_values";

// ─────────────────────────────────────────────────────────────
// normalizeToRowRelation
// ─────────────────────────────────────────────────────────────
describe("normalizeToRowRelation", () => {
    it("returns the same instance if already a RowRelation", () => {
        const rel = new RowRelation("123", "users");
        const result = normalizeToRowRelation(rel);
        expect(result).toBe(rel);
    });

    it("coerces a plain object with __type === 'relation'", () => {
        const obj = { __type: "relation",
id: "abc",
path: "posts" };
        const result = normalizeToRowRelation(obj);
        expect(result).toBeInstanceOf(RowRelation);
        expect(result!.id).toBe("abc");
        expect(result!.path).toBe("posts");
    });

    it("coerces a plain object with isEntityRelation() method", () => {
        const obj = {
            id: 42,
            path: "products",
            isEntityRelation: () => true
        };
        const result = normalizeToRowRelation(obj);
        expect(result).toBeInstanceOf(RowRelation);
        expect(result!.id).toBe(42);
        expect(result!.path).toBe("products");
    });

    it("returns null for a plain object without relation markers", () => {
        const obj = { id: "x",
path: "users" };
        expect(normalizeToRowRelation(obj)).toBeNull();
    });

    it("returns null for null", () => {
        expect(normalizeToRowRelation(null)).toBeNull();
    });

    it("returns null for undefined", () => {
        expect(normalizeToRowRelation(undefined)).toBeNull();
    });

    it("returns null for primitives", () => {
        expect(normalizeToRowRelation("string")).toBeNull();
        expect(normalizeToRowRelation(42)).toBeNull();
        expect(normalizeToRowRelation(true)).toBeNull();
    });

    it("returns null for arrays", () => {
        expect(normalizeToRowRelation([1, 2, 3])).toBeNull();
    });

    it("returns null when isEntityRelation() returns false", () => {
        const obj = {
            id: "abc",
            path: "posts",
            isEntityRelation: () => false
        };
        expect(normalizeToRowRelation(obj)).toBeNull();
    });

    // A relation column is a foreign key, and the REST layer returns it as the
    // scalar it is. Without a target path there is nothing to resolve it
    // against, so it stays a type error; with one, it is a relation not yet
    // fetched. See `getRelationTargetPath`.
    describe("with a declared target path", () => {
        it("coerces a bare string id", () => {
            const result = normalizeToRowRelation("91093fb9", "relation", "companies");
            expect(result).toBeInstanceOf(RowRelation);
            expect(result!.id).toBe("91093fb9");
            expect(result!.path).toBe("companies");
            expect(result!.data).toBeUndefined();
        });

        it("coerces a bare number id", () => {
            const result = normalizeToRowRelation(42, "relation", "companies");
            expect(result!.id).toBe(42);
            expect(result!.path).toBe("companies");
        });

        it("still returns null for an empty string, which is an unset key", () => {
            expect(normalizeToRowRelation("", "relation", "companies")).toBeNull();
        });

        it("prefers an already-hydrated object over the declared target", () => {
            const obj = { __type: "relation",
id: "abc",
path: "posts" };
            const result = normalizeToRowRelation(obj, "relation", "companies");
            expect(result!.path).toBe("posts");
        });

        it("leaves a scalar unresolved when no target is declared", () => {
            expect(normalizeToRowRelation("91093fb9", "relation")).toBeNull();
        });
    });

    it("includes data from the source object", () => {
        const data = { id: "ent-1",
path: "users",
values: { name: "Alice" } };
        const obj = { __type: "relation",
id: "ent-1",
path: "users",
data };
        const result = normalizeToRowRelation(obj);
        expect(result).toBeInstanceOf(RowRelation);
        expect(result!.data).toBe(data);
    });
});
