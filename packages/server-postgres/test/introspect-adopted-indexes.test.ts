/**
 * The indexes of a hand-written database, introspected: the ones `indexes` can
 * state, and the ones that stay in the database and are named.
 */
import { PGlite } from "@electric-sql/pglite";
import { introspectAndPlan } from "./helpers/adopted-database";

let db: PGlite;
beforeEach(async () => {
    db = new PGlite();
    await db.waitReady;
});
afterEach(async () => {
    await db.close();
});

const adopt = async (sql: string) => {
    await db.exec(sql);
    return introspectAndPlan(db);
};

it("an index that is not compared the default way is left where it is, with its SQL", async () => {
    const { generation, compiled } = await adopt(`
        CREATE TABLE d (id int PRIMARY KEY, name text, meta jsonb, at timestamptz, code text COLLATE "C");
        CREATE INDEX d_name_prefix ON d (name text_pattern_ops);
        CREATE INDEX d_meta_path ON d USING gin (meta jsonb_path_ops);
        CREATE INDEX d_name_c ON d (name COLLATE "C");
        CREATE INDEX d_at_nulls ON d (at DESC NULLS LAST);
        CREATE INDEX d_plain ON d (name, at DESC);
        CREATE INDEX d_code ON d (code);
        CREATE INDEX d_meta ON d USING gin (meta);`);
    const reasons = compiled.flatMap(table => (table.descriptor.indexes ?? []).map(index => index.reason));
    expect(reasons.sort()).toEqual(["carried over from d_code", "carried over from d_meta", "carried over from d_plain"]);
    expect(generation.leftBehind.filter(item => item.kind === "index").map(item => item.name).sort())
        .toEqual(["d_at_nulls", "d_meta_path", "d_name_c", "d_name_prefix"]);
});
