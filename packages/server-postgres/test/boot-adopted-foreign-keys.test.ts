/**
 * The boot adds the foreign keys a schema states and the database lacks. It
 * looked for them by name, so a database whose keys have names of their own
 * (`fk_rails_1a2b`) got a second one beside each, checked and cascading twice.
 */
import { PGlite } from "@electric-sql/pglite";
import { planTableSchemaEnsure, readExistingSchema } from "../src/schema/ensure-tables";
import { introspectAndPlan, queryable } from "./helpers/adopted-database";

it("adds no foreign key beside the one an adopted database has under another name", async () => {
    const db = new PGlite();
    await db.exec(`
        CREATE TABLE teams (id int PRIMARY KEY);
        CREATE TABLE people (id int PRIMARY KEY, team_id int, boss_id int, CONSTRAINT fk_rails_1a2b FOREIGN KEY (team_id) REFERENCES teams (id));`);
    const { compiled } = await introspectAndPlan(db);
    const constraints = async () => planTableSchemaEnsure(compiled, await readExistingSchema(queryable(db), ["public"])).actions.filter(action => action.kind === "add-constraint").map(action => action.target);
    expect(await constraints()).toEqual([]);
    await db.exec("ALTER TABLE people DROP CONSTRAINT fk_rails_1a2b");
    expect(await constraints()).toEqual(["public.people.people_team_id_fkey"]);
    await db.close();
});
