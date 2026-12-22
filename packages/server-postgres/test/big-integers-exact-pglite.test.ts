/**
 * A `bigint` past what a double holds is served as its exact digits, wherever
 * a row is served, and is taken back as them: in an address, a filter, a body
 * and a cursor. Rounded, the id a client read was its neighbour's, and a
 * delete by it deleted the neighbour.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "@jest/globals";
import { col, defineTable, rel, type AnyTableDef } from "@corabase/types";
import { parseCdcPayload } from "../src/services/cdc/CdcListener";
import { ADMIN, pgliteStand, type PgliteStand } from "./helpers/pglite-tables-stand";

const big = { mode: "number" } as const;
const owners: AnyTableDef = defineTable("owners", {
    columns: { id: col.bigint(big).primaryKey(), name: col.text(), seen: col.bigint(big), many: col.bigint(big).array() },
    relations: { pets: rel.hasMany(() => pets, { foreignKey: "owner_id" }), tags: rel.manyToMany(() => tags) },
    history: true,
    rls: "admin-only"
});
const pets: AnyTableDef = defineTable("pets", {
    columns: { id: col.bigint(big).primaryKey() },
    relations: { owner: rel.belongsTo(() => owners, { localKey: "owner_id" }) },
    rls: "admin-only"
});
const tags: AnyTableDef = defineTable("tags", { columns: { id: col.bigint(big).primaryKey() }, rls: "admin-only" });

const SAFE = 9007199254740991;
const A = "9007199254740992", B = "9007199254740993", C = "9007199254740994", MAX = "9223372036854775807", MIN = "-9223372036854775808";
const IDS = [MIN, SAFE, A, B, C, MAX];

let s: PgliteStand;
beforeAll(async () => { s = await pgliteStand([owners, pets, tags], ""); });
beforeEach(async () => {
    await s.db.exec(`
        TRUNCATE owners, pets, tags CASCADE;
        INSERT INTO owners (id, name, seen, many) SELECT v, 'o', v, ARRAY[1, v, NULL]::bigint[] FROM unnest(ARRAY[${IDS.map(id => `'${id}'`).join()}]::bigint[]) v;
        INSERT INTO pets VALUES (7, ${B}), (${B}, ${B}), (${A}, ${A});
        INSERT INTO tags VALUES (${B}), (${C});`);
    const [{ name }] = await s.rows("SELECT relname AS name FROM pg_class WHERE relkind = 'r' AND relname LIKE '%owners%tags%'");
    await s.db.exec(`INSERT INTO "${String(name)}" (owners_id, tags_id) VALUES (${B}, ${B}), (${B}, ${C})`).catch(async () => {
        await s.db.exec(`INSERT INTO "${String(name)}" VALUES (${B}, ${B}), (${B}, ${C})`);
    });
});
afterAll(() => s.close());

const get = async (path: string) => (await s.rest(ADMIN, path)).body;
const ids = async (path: string) => (await get(path)).data?.map(row => row.id);

describe("a bigint past 2^53", () => {
    it("is served exactly by every read, and as a number while it is safe", async () => {
        expect(await ids("owners?orderBy=id:asc")).toEqual(IDS);
        expect(await get(`owners/${B}`)).toMatchObject({ id: B, seen: B, many: [1, B, null] });
        expect(await get(`owners/${SAFE}`)).toMatchObject({ id: SAFE, seen: SAFE, many: [1, SAFE, null] });
        expect(await get(`owners/${B}?include=pets,tags`)).toMatchObject({
            id: B,
            pets: expect.arrayContaining([{ id: 7, ownerId: B }, { id: B, ownerId: B }]),
            tags: expect.arrayContaining([{ id: B }, { id: C }])
        });
        expect(await get("pets/7?include=owner")).toMatchObject({ ownerId: B, owner: { id: B } });
        expect((await ids(`owners/${B}/pets?orderBy=id:asc`))).toEqual([7, B]);
        expect((await get("owners/aggregate?select=max(seen),min(seen)&groupBy=id&orderBy=id:asc")).data?.map(row => [String(row.id), ...Object.values(row).slice(0, 2)]))
            .toEqual(IDS.map(id => [String(id), id, id]));
        expect(Object.values((await get("owners/aggregate?select=distinct(seen)")).data![0])).toEqual([IDS]);
        expect(await (await s.sdk(ADMIN)).owners.findById(B)).toMatchObject({ id: B, seen: B });
    });

    it("is the row's address: changing and deleting what was read touches no neighbour", async () => {
        const [, , , row] = (await get("owners?orderBy=id:asc")).data!;
        expect((await s.rest(ADMIN, `owners/${String(row.id)}`, "PATCH", { name: "mine" })).body).toMatchObject({ id: B, name: "mine" });
        expect(await s.rows("SELECT id::text FROM owners WHERE name = 'mine'")).toEqual([{ id: B }]);
        await s.db.exec("DELETE FROM pets");
        expect((await s.rest(ADMIN, `owners/${String(row.id)}`, "DELETE")).status).toBe(204);
        expect(await s.rows(`SELECT id::text FROM owners WHERE id IN (${A}, ${B}, ${C}) ORDER BY 1`)).toEqual([{ id: A }, { id: C }]);
    });

    it("is taken back in a body, a filter and a cursor", async () => {
        const created = await s.rest(ADMIN, "owners", "POST", { id: "9007199254740995", seen: B, many: [B] });
        expect(created.body).toMatchObject({ id: "9007199254740995", seen: B, many: [B] });
        expect((await s.rest(ADMIN, `owners/${A}`, "PATCH", { seen: C })).body).toMatchObject({ id: A, seen: C });
        expect(await s.rows(`SELECT seen::text FROM owners WHERE id = ${A}`)).toEqual([{ seen: C }]);
        expect((await s.rest(ADMIN, "owners/bulk", "PATCH", { updates: [{ id: C, data: { seen: B } }] })).body.data).toMatchObject([{ id: C, seen: B }]);

        expect(await ids(`owners?id=eq.${B}`)).toEqual([B]);
        expect(await ids(`owners?id=in.(${A},${C})&orderBy=id:asc`)).toEqual([A, C]);
        expect(await ids(`owners?id=gt.${B}&orderBy=id:asc`)).toEqual([C, "9007199254740995", MAX]);
        expect((await s.rest(ADMIN, "owners/query", "POST", { where: { id: ["==", B] } })).body.data?.map(row => row.id)).toEqual([B]);

        for (const order of ["id:asc", "seen:desc", "name:asc"]) {
            const walked: unknown[] = [];
            for (let after = ""; ;) {
                const page = await get(`owners?orderBy=${order}&limit=2${after}`);
                walked.push(...page.data!.map(row => row.id));
                if (!page.meta?.hasMore || walked.length > 10) break;
                after = `&after=${encodeURIComponent(String(page.meta.nextCursor))}`;
            }
            expect([order, [...walked].sort()]).toEqual([order, [...IDS, "9007199254740995"].sort()]);
        }
    });

    it("reaches a live reader and the history as the same digits", async () => {
        const heard: unknown[] = [];
        const settle = () => new Promise(resolve => setTimeout(resolve, 300));
        const stop = s.driver.listenOne!({ path: "owners", id: B, onUpdate: row => heard.push(row) });
        await settle();
        await s.rest(ADMIN, `owners/${B}`, "PATCH", { name: "live", seen: C });
        await settle();
        stop();
        expect(heard.at(-1)).toMatchObject({ id: B, seen: C, name: "live" });
        const entries = await s.rows(`SELECT entity_id, values FROM cora.entity_history WHERE entity_id = '${B}' ORDER BY updated_at DESC LIMIT 1`);
        expect(entries).toMatchObject([{ entity_id: B, values: { id: B, seen: C } }]);
    });

    it("is read exactly from a change the database announces", () => {
        const at = { schema: "public", table: "owners", op: "UPDATE" };
        const text = (rest: string) => `{"schema":"public","table":"owners","op":"UPDATE",${rest}}`;
        expect(parseCdcPayload(text(`"row":{"id": ${B},"n": 12.5,"t":"a \\" ${B}, ${B}"}`)))
            .toEqual([{ ...at, truncated: false, row: { id: B, n: 12.5, t: `a " ${B}, ${B}` } }]);
        expect(parseCdcPayload(text(`"cols":["id"],"keys":[7,${B},${MIN}]`))?.map(change => change.row.id)).toEqual([7, B, MIN]);
        expect(parseCdcPayload(text(`"cols":["a","b"],"keys":[[${SAFE},${B}]]`))?.map(change => change.row)).toEqual([{ a: SAFE, b: B }]);
    });
});
