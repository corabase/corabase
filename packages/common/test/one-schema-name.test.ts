import fs from "fs";
import path from "path";

/**
 * Everything Corabase puts in a database is named `cora`: the schema, the
 * roles, the functions and the tables. `corabase` is the name in code and
 * config (the packages, the import, `corabase.json`, `CORABASE_*`), and never
 * a Postgres schema.
 *
 * Unreleased builds between 0.41 and the release after it kept the tables in
 * a second schema called `corabase`, and that was undone. This reads the
 * sources, the scaffolds, the docs and the agent skills, and fails when one of
 * them names that schema again.
 */

const ROOT = path.resolve(__dirname, "../../..");

/** How `corabase` is written when it is meant as a Postgres schema. */
const SCHEMA_SPELLINGS: Array<{ what: string; re: RegExp }> = [
    { what: "pgSchema(\"corabase\")",
re: /pgSchema\(\s*["'`]corabase["'`]\s*\)/ },
    { what: "\"corabase\".\"<table>\"",
re: /\\?"corabase\\?"\.\\?"/ },
    { what: "schema: \"corabase\"",
re: /\bschema:\s*["'`]corabase["'`]/ },
    { what: "SCHEMA corabase",
re: /\bSCHEMA\s+(?:IF\s+NOT\s+EXISTS\s+)?\\?"?corabase\\?"?(?![\w.-])/ },
    { what: "<SQL keyword> corabase.<name>",
re: /\b(?:FROM|JOIN|INTO|UPDATE|TABLE|ON|REFERENCES|EXISTS)\s+corabase\.[a-z_]+(?![\w(.])/ },
    {
        what: "corabase.<framework table>",
        re: /(?<![\w./@-])corabase\.(?:refresh_tokens|user_identities|password_reset_tokens|magic_link_tokens|mfa_factors|mfa_challenges|recovery_codes|api_keys|cron_jobs|cron_logs|ui_preferences|table_meta|storage_policies|schema_meta|metric_samples|oauth_[a-z_]+|mcp_confirmations|entity_history|app_config|user_roles|atlas_schema_revisions|sql_files|channel_[a-z_]+)(?![\w(])/
    },
    { what: "= 'corabase' in a catalogue query",
re: /\b(?:table_schema|schemaname|nspname|schema_name)\s*(?:=|IN\s*\()\s*'corabase'/ },
    { what: "to_regclass('corabase.…')",
re: /to_reg(?:class|namespace)\('corabase[.']/ },
    { what: "--revisions-schema corabase",
re: /--revisions-schema[ ",]+corabase\b/ },
    { what: "the `corabase` schema",
re: /the `corabase` schema/ }
];

/** Where the name is read. */
const SCANNED: Array<{ dir: string; files: RegExp }> = [
    { dir: "packages",
files: /\.(?:tsx?|mjs|cjs|js|sql|json|md|mdx|ya?ml|hbs|txt)$/ },
    { dir: "app",
files: /\.(?:tsx?|sql|json|md)$/ },
    { dir: "examples",
files: /\.(?:tsx?|sql|json|md)$/ },
    { dir: "docs",
files: /\.mdx?$/ },
    { dir: "website/src/content",
files: /\.mdx?$/ },
    { dir: "tooling/corabase-agent-skills",
files: /\.(?:md|json|ts)$/ }
];

/**
 * The two files that have to say the name: the move back out of that schema,
 * and the declaration alias that reads it as `cora`. And their tests.
 */
const EXEMPT = new Set([
    "packages/server-postgres/src/schema/tables-back-to-cora.ts",
    "packages/common/src/schema/derive-names.ts",
    "packages/common/test/one-schema-name.test.ts",
    "packages/common/test/schema/compile-tables.test.ts",
    "packages/server-postgres/test/tables-back-to-cora.test.ts",
    "packages/server-postgres/test/e2e/tables-back-to-cora-e2e.test.ts"
]);
const EXEMPT_DIRS = ["packages/server-postgres/test/e2e/tables-back-to-cora/"];

const SKIPPED_DIRS = new Set(["node_modules", "dist", "dist-bundle", ".astro", ".turbo", "coverage", ".corabase", ".rebase"]);

function walk(dir: string, files: RegExp): string[] {
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = path.join(dir, entry.name);
        if (entry.isSymbolicLink()) return [];
        if (entry.isDirectory()) return SKIPPED_DIRS.has(entry.name) ? [] : walk(full, files);
        return files.test(entry.name) ? [full] : [];
    });
}

describe("`corabase` is never a Postgres schema", () => {
    it("recognises each way the schema would be written", () => {
        // If these stop matching, it is the patterns that broke, and the scan
        // below would pass over anything.
        const written = [
            "export const corabaseSchema = pgSchema(\"corabase\");",
            "ALTER TABLE \"corabase\".\"users\" ENABLE ROW LEVEL SECURITY;",
            "    schema: \"corabase\",",
            "CREATE SCHEMA IF NOT EXISTS corabase;",
            "GRANT USAGE ON SCHEMA \"corabase\" TO cora_user;",
            "SELECT * FROM corabase.users WHERE id = $1",
            "await sql(`DELETE FROM corabase.cron_logs`)",
            "WHERE table_schema = 'corabase'",
            "SELECT to_regclass('corabase.schema_meta')",
            "argv.push(\"--revisions-schema\", \"corabase\");",
            "The framework's tables live in the `corabase` schema."
        ];
        for (const line of written) {
            expect({ line,
matched: SCHEMA_SPELLINGS.some(({ re }) => re.test(line)) }).toEqual({ line,
matched: true });
        }
    });

    it("leaves the name alone where it is the product, the package or the import", () => {
        const fine = [
            "import { corabase } from \"@corabase/server\";",
            "const rows = await corabase.sql`select 1`;",
            "await corabase.users.list();",
            "const users = corabase.users;",
            "\"$schema\": \"https://corabase.dev/schema/corabase.json\"",
            "psql -U corabase -d corabase",
            "CREATE DATABASE corabase OWNER cora_app;",
            "COMMENT ON SCHEMA rebase IS 'corabase:compat — the names Corabase used before 0.40'",
            "SELECT cora.uid() FROM cora.users",
            "helm install corabase infra/charts/corabase"
        ];
        for (const line of fine) {
            expect({ line,
matched: SCHEMA_SPELLINGS.some(({ re }) => re.test(line)) }).toEqual({ line,
matched: false });
        }
    });

    it("is true of the sources, the scaffolds, the docs and the skills", () => {
        const found: string[] = [];
        let read = 0;
        for (const { dir, files } of SCANNED) {
            for (const file of walk(path.join(ROOT, dir), files)) {
                const relative = path.relative(ROOT, file).split(path.sep).join("/");
                if (EXEMPT.has(relative) || EXEMPT_DIRS.some((prefix) => relative.startsWith(prefix))) continue;
                read++;
                const lines = fs.readFileSync(file, "utf8").split("\n");
                lines.forEach((line, index) => {
                    const hit = SCHEMA_SPELLINGS.find(({ re }) => re.test(line));
                    if (hit) found.push(`${relative}:${index + 1}  (${hit.what})  ${line.trim().slice(0, 120)}`);
                });
            }
        }
        // The scan reads the tree it is meant to: a wrong root would find nothing and pass.
        expect(read).toBeGreaterThan(2000);
        expect(found.slice(0, 40)).toEqual([]);
    });
});
