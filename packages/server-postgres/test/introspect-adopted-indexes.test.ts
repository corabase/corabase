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

it("every index of an adopted table is in the tables written or named as left behind", async () => {
    const { generation, compiled } = await adopt(`
        CREATE TABLE team (id int PRIMARY KEY);
        CREATE TABLE member (id int PRIMARY KEY, email text, handle text, slug text, seat int, active boolean, deleted_at timestamptz,
            team_id int REFERENCES team (id));
        CREATE UNIQUE INDEX m_email_live ON member (email) WHERE deleted_at IS NULL;
        CREATE UNIQUE INDEX m_seat_live ON member (team_id, seat) WHERE active;
        CREATE UNIQUE INDEX m_one_live ON member (team_id) WHERE active;
        CREATE UNIQUE INDEX m_handle_lower ON member (lower(handle));
        CREATE UNIQUE INDEX m_slug ON member (slug);
        CREATE UNIQUE INDEX m_team_seat ON member (team_id, seat);
        CREATE INDEX m_team ON member (team_id);
        CREATE INDEX m_team_live ON member (team_id) WHERE active;
        CREATE INDEX m_active ON member (active, seat);`);
    const said = new Set(generation.leftBehind.filter(item => item.kind === "index" || item.kind === "unique").map(item => item.name));
    const member = compiled.find(table => table.descriptor.table === "member")?.descriptor;
    for (const index of member?.indexes ?? []) said.add((index.reason ?? "").replace("carried over from ", ""));
    // Stated by the column (`.unique()`) and by the relation, which indexes its own column.
    expect(member?.columns.filter(column => column.unique).map(column => column.column)).toEqual(["slug"]);
    said.add("m_slug").add("m_team");

    const { rows } = await db.query<{ name: string }>(
        "SELECT indexrelid::regclass::text AS name FROM pg_index WHERE indrelid = 'member'::regclass AND NOT indisprimary ORDER BY 1");
    expect(rows.map(row => row.name).filter(name => !said.has(name))).toEqual([]);
    expect(generation.leftBehind.find(item => item.name === "m_email_live")?.sql).toContain("WHERE (deleted_at IS NULL)");
});
