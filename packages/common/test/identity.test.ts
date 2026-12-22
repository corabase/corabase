/**
 * The address is derived on one side of the wire and parsed on the other, so
 * these two functions must invert each other exactly. A mismatch does not throw
 * — it addresses the wrong row.
 */
import { describe, expect, it } from "@jest/globals";
import {
    buildCompositeId,
    parseIdValues,
    COMPOSITE_ID_SEPARATOR,
    PrimaryKeyInfo
} from "../src/util/identity";
import { isAddressableId } from "../src/runtime/addressable-id";

const numericId: PrimaryKeyInfo[] = [{ fieldName: "id",
type: "number" }];
const stringSku: PrimaryKeyInfo[] = [{ fieldName: "sku",
type: "string" }];
const uuidKey: PrimaryKeyInfo[] = [{ fieldName: "id",
type: "string",
isUUID: true }];
const composite: PrimaryKeyInfo[] = [
    { fieldName: "tenant_id",
type: "number" },
    { fieldName: "user_id",
type: "number" }
];

describe("buildCompositeId", () => {

    it("derives a single key as a string", () => {
        expect(buildCompositeId({ id: 42,
name: "x" }, numericId)).toBe("42");
    });

    it("derives a composite key in primary-key order", () => {
        expect(buildCompositeId({ tenant_id: 1,
user_id: 2 }, composite)).toBe("1:::2");
    });

    it("returns empty string when the collection declares no keys", () => {
        expect(buildCompositeId({ id: 1 }, [])).toBe("");
    });

    it("does not invent a value for a missing key column", () => {
        expect(buildCompositeId({ name: "x" }, numericId)).toBe("");
    });

    it("writes a day key as YYYY-MM-DD, from the wire's string or the admin's Date", () => {
        const dayKey: PrimaryKeyInfo[] = [
            { fieldName: "day", type: "string", isUUID: false, isDay: true },
            { fieldName: "sid", type: "string", isUUID: false }
        ];
        expect(buildCompositeId({ day: "2026-11-09", sid: "a" }, dayKey)).toBe("2026-11-09:::a");
        expect(buildCompositeId({ day: new Date("2026-11-09"), sid: "a" }, dayKey)).toBe("2026-11-09:::a");
        expect(parseIdValues("2026-11-09:::a", dayKey)).toEqual({ day: "2026-11-09", sid: "a" });
    });
});

/**
 * Every key has one address and every address one key. A part that holds the
 * separator, or ends in a colon that runs into it, used to share its address
 * with another row's.
 */
describe("composite parts that hold colons", () => {
    const keysOf = (count: number): PrimaryKeyInfo[] =>
        Array.from({ length: count }, (_, i) => ({ fieldName: `k${i}`, type: "string" }));
    const rowOf = (parts: string[]) => Object.fromEntries(parts.map((part, i) => [`k${i}`, part]));

    const PARTS = ["", "a", ":", "::", ":::", "::::", "a:", ":a", "a:b", "a:::", ":::a", "a:::b", "~", "~0", "~1", "~01", "a~1:", "%3A"];
    const pairs = PARTS.flatMap(a => PARTS.map(b => [a, b]));
    const triples = pairs.flatMap(pair => PARTS.map(c => [...pair, c]));

    it.each([[2, pairs], [3, triples]])("gives every key of %s parts an address of its own, and reads it back", (count, keys) => {
        const seen = new Map<string, string[]>();
        for (const parts of keys) {
            const address = buildCompositeId(rowOf(parts), keysOf(count));
            expect([address, seen.get(address)]).toEqual([address, undefined]);
            seen.set(address, parts);
            expect(parseIdValues(address, keysOf(count))).toEqual(rowOf(parts));
            expect(isAddressableId(address, keysOf(count))).toBe(true);
        }
    });

    it("leaves every address that already named its own row as it was", () => {
        for (const parts of [...pairs, ...triples]) {
            const plain = parts.join(COMPOSITE_ID_SEPARATOR);
            const reads = plain.split(COMPOSITE_ID_SEPARATOR);
            const address = buildCompositeId(rowOf(parts), keysOf(parts.length));
            if (JSON.stringify(reads) === JSON.stringify(parts)) expect(address).toBe(plain);
            else expect(address.split(COMPOSITE_ID_SEPARATOR)).toHaveLength(parts.length + 1);
        }
        expect(buildCompositeId(rowOf(["a", ":b"]), keysOf(2))).toBe("a::::b");
        expect(buildCompositeId(rowOf(["a:", "b"]), keysOf(2))).toBe(":::a~1:::b");
    });

    it.each([":::a:::b", ":::a~:::b", ":::a~2:::b", "a:::b:::c", "::::a:::b", ":::a~1:::b:::c"])("reads no key in %s", address => {
        expect(() => parseIdValues(address, keysOf(2))).toThrow("Composite ID parts mismatch");
        expect(isAddressableId(address, keysOf(2))).toBe(false);
    });
});

describe("parseIdValues", () => {

    it("restores a numeric key to a number, not a string", () => {
        // The driver puts this straight into a WHERE clause; a string here
        // either fails to match or forces a cast Postgres cannot index.
        expect(parseIdValues("42", numericId)).toEqual({ id: 42 });
        expect(parseIdValues(42, numericId)).toEqual({ id: 42 });
    });

    it("keeps a string key a string", () => {
        expect(parseIdValues("ABC-1", stringSku)).toEqual({ sku: "ABC-1" });
    });

    it("keeps a UUID a string even though it is not a number", () => {
        const uuid = "3f2504e0-4f89-11d3-9a0c-0305e82c3301";
        expect(parseIdValues(uuid, uuidKey)).toEqual({ id: uuid });
    });

    it("splits a composite address back into typed columns", () => {
        expect(parseIdValues("1:::2", composite)).toEqual({ tenant_id: 1,
user_id: 2 });
    });

    it("throws rather than address the wrong row on a malformed numeric id", () => {
        expect(() => parseIdValues("not-a-number", numericId)).toThrow(/Invalid numeric ID/);
    });

    it("throws on an id that only starts with a number, rather than address that number's row", () => {
        expect(() => parseIdValues("12abc", numericId)).toThrow(/Invalid numeric ID/);
        expect(() => parseIdValues("12.9", numericId)).toThrow(/Invalid numeric ID/);
        expect(() => parseIdValues("1e3", numericId)).toThrow(/Invalid numeric ID/);
        expect(() => parseIdValues("1:::2x", composite)).toThrow(/Invalid numeric ID component/);
        expect(parseIdValues("-7", numericId)).toEqual({ id: -7 });
    });

    it("keeps an integer a double cannot hold exactly as its digits", () => {
        // As a number, 9007199254740993 rounds to …992: another row.
        expect(parseIdValues("9007199254740993", numericId)).toEqual({ id: "9007199254740993" });
        expect(parseIdValues("9007199254740993:::1", composite))
            .toEqual({ tenant_id: "9007199254740993", user_id: 1 });
        expect(parseIdValues("9007199254740991", numericId)).toEqual({ id: 9007199254740991 });
    });

    it("passes a non-UUID through rather than judge a config's claim", () => {
        // `isUUID` here comes from `isId: "uuid"`, which is a declaration about
        // a key and not the column's type. Callers that want to refuse the
        // query ask `isAddressableId` (runtime/addressable-id) with column-derived key info.
        expect(parseIdValues("new", uuidKey)).toEqual({ id: "new" });
    });

    it("throws when a composite address has the wrong number of parts", () => {
        expect(() => parseIdValues("1", composite)).toThrow(/Composite ID parts mismatch/);
        expect(() => parseIdValues("1:::2:::3", composite)).toThrow(/Composite ID parts mismatch/);
    });

    it("returns nothing when the collection declares no keys", () => {
        expect(parseIdValues("1", [])).toEqual({});
    });
});

describe("round trip", () => {

    it("build → parse recovers the key columns", () => {
        const row = { tenant_id: 7,
user_id: 9,
name: "ignored" };
        expect(parseIdValues(buildCompositeId(row, composite), composite))
            .toEqual({ tenant_id: 7,
user_id: 9 });
    });

    it("survives a string key that contains the separator", () => {
        const twoStrings: PrimaryKeyInfo[] = [
            { fieldName: "a",
type: "string" },
            { fieldName: "b",
type: "string" }
        ];
        const built = buildCompositeId({ a: `x${COMPOSITE_ID_SEPARATOR}y`,
b: "z" }, twoStrings);
        expect(parseIdValues(built, twoStrings)).toEqual({ a: `x${COMPOSITE_ID_SEPARATOR}y`,
b: "z" });
    });

    it("a single string key containing the separator survives", () => {
        const value = `x${COMPOSITE_ID_SEPARATOR}y`;
        expect(parseIdValues(buildCompositeId({ sku: value }, stringSku), stringSku))
            .toEqual({ sku: value });
    });
});
