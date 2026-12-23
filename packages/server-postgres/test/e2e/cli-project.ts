/**
 * A project the real CLI runs on, each with a database of its own in the
 * suite's container. For the suites that change a schema step by step.
 */
import fs from "fs";
import os from "os";
import path from "path";
import pg from "pg";
import { fileURLToPath } from "url";
import { execa } from "execa";
import { expect } from "vitest";
import { startPgContainer, stopPgContainer, type PgContainer } from "./pg-setup.js";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const monorepoRoot = path.resolve(pkgRoot, "../..");

export interface CliProject {
    client: pg.Client;
    /** The project's backend directory. */
    dir: string;
    url: string;
    /** Write `backend/schema/index.ts`; the imports are added. */
    schema(source: string): void;
    /** Run a command that must exit 0; answers what it printed. */
    cora(...args: string[]): Promise<string>;
    /** Run a command and answer how it ended. */
    tryCora(...args: string[]): Promise<{ exitCode: number | undefined; output: string }>;
}

export class CliProjects {
    private readonly clients: pg.Client[] = [];

    private constructor(private readonly container: PgContainer, private readonly base: string) {}

    static async start(options?: { image: string }): Promise<CliProjects> {
        return new CliProjects(await startPgContainer(options), fs.mkdtempSync(path.join(os.tmpdir(), "corabase-cli-project-")));
    }

    async stop(): Promise<void> {
        for (const client of this.clients) await client.end().catch(() => undefined);
        await stopPgContainer(this.container.containerName);
        fs.rmSync(this.base, { recursive: true, force: true });
    }

    /**
     * `login`: the CLI connects as this role, which owns the database and may
     * create roles, and is no superuser. `client` stays the superuser.
     */
    async create(name: string, { login }: { login?: string } = {}): Promise<CliProject> {
        const admin = new pg.Client({ connectionString: this.container.connectionString });
        await admin.connect();
        await admin.query(`CREATE DATABASE ${name}`);
        if (login) {
            await admin.query(`CREATE ROLE ${login} LOGIN PASSWORD 'x' CREATEROLE CREATEDB`);
            await admin.query(`ALTER DATABASE ${name} OWNER TO ${login}`);
        }
        await admin.end();
        const owner = new URL(this.container.connectionString.replace("/rebase?", `/${name}?`));
        const client = new pg.Client({ connectionString: owner.href });
        await client.connect();
        this.clients.push(client);
        if (login) {
            owner.username = login;
            owner.password = "x";
        }
        const url = owner.href;

        const dir = path.join(this.base, name, "backend");
        fs.mkdirSync(path.join(dir, "schema"), { recursive: true });
        fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name, type: "module" }));

        const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(npm_|PNPM_|pnpm_|NPM_)/i.test(key)));
        const tryCora = async (...args: string[]) => {
            const { exitCode, all } = await execa(path.join(monorepoRoot, "node_modules", ".bin", "tsx"), [path.join(pkgRoot, "src", "cli.ts"), ...args], {
                cwd: dir, reject: false, stdin: "ignore", all: true,
                env: { ...env, NO_COLOR: "1", FORCE_COLOR: "0", DATABASE_URL: url, TSX_TSCONFIG_PATH: path.join(monorepoRoot, "tsconfig.typecheck.json") }
            });
            return { exitCode, output: all ?? "" };
        };
        return {
            client, dir, url, tryCora,
            schema: source => fs.writeFileSync(
                path.join(dir, "schema", "index.ts"),
                `import { col, defineTable, defineView, rel, sql } from "@corabase/types";\nvoid defineView; void rel; void sql;\n${source}\n`
            ),
            cora: async (...args) => {
                const { exitCode, output } = await tryCora(...args);
                expect(exitCode, output).toBe(0);
                return output;
            }
        };
    }
}
