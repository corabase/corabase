/**
 * The docs' way to rename a column with migrations is to edit the file `cora db
 * generate` wrote. `cora db migrate` then stops on its checksum, and has to say
 * what gets past that — and that nothing should, once a database ran the file.
 * Runs the real CLI and Atlas, and the command it prints. Requires Docker.
 */
import { afterAll, beforeAll, expect, it } from "vitest";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { execa } from "execa";
import { CliProjects } from "./cli-project.js";

const atlas = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../node_modules/.bin/atlas");
const posts = (column: string): string => `export const posts = defineTable("posts", {
    columns: { id: col.integer().primaryKey(), ${column}: col.text() }, rls: "admin-only"
});`;

let projects: CliProjects;

beforeAll(async () => {
    projects = await CliProjects.start();
}, 120_000);

afterAll(async () => {
    await projects?.stop();
}, 30_000);

it("names the edited migration and the command that records it, and to put back one the database has run", async () => {
    const { client, dir, schema, cora, tryCora } = await projects.create("edited_migration");
    const migrations = path.join(dir, "drizzle", "migrations");
    const newest = (): string => fs.readdirSync(migrations).filter(name => name.endsWith(".sql")).sort().at(-1) ?? "";
    schema(posts("title"));
    await cora("db", "generate", "init");
    await cora("db", "migrate");
    await client.query("INSERT INTO posts (id, title) VALUES (1, 'kept')");

    schema(posts("headline"));
    await cora("db", "generate", "rename");
    const file = path.join(migrations, newest());
    const written = fs.readFileSync(file, "utf8");
    const edited = written.replace(/ALTER TABLE "public"\."posts" DROP COLUMN "title", ADD COLUMN "headline" text NULL;/, "ALTER TABLE \"public\".\"posts\" RENAME COLUMN \"title\" TO \"headline\";");
    expect(edited).not.toBe(written);
    fs.writeFileSync(file, edited);

    const refused = await tryCora("db", "migrate");
    expect(refused.exitCode).toBe(1);
    expect(refused.output).toContain(`drizzle/migrations/${newest()} was changed after it was generated`);
    expect(refused.output).not.toContain("This database has already run it");
    const args = /atlas (migrate hash --dir \S+)/.exec(refused.output.slice(refused.output.indexOf("If you meant to")))?.[1].split(" ") ?? [];
    await execa(atlas, args, { cwd: dir });
    await cora("db", "migrate");
    expect((await client.query("SELECT headline FROM posts")).rows).toEqual([{ headline: "kept" }]);

    fs.appendFileSync(file, "\nDROP TABLE posts;\n");
    const sum = fs.readFileSync(path.join(migrations, "atlas.sum"), "utf8");
    const again = await tryCora("db", "migrate");
    expect(again.exitCode).toBe(1);
    expect(again.output).toContain("This database has already run it");
    expect(again.output).toContain("Put the file back as it was");
    expect(fs.readFileSync(path.join(migrations, "atlas.sum"), "utf8")).toBe(sum);
}, 300_000);
