/**
 * The server the recorded surfaces are read from: a real boot, with every
 * optional subsystem that answers a public route switched on, over an
 * in-process Postgres (PGlite) and a small fixed schema.
 *
 * Three baselines come from it, so the three agree on what "the server" is:
 *
 *   - `contracts/surfaces/responses.txt`   (`surface-responses.test.ts`)
 *   - `contracts/surfaces/cora-tables.txt` (`surface-cora-tables.test.ts`)
 *   - `contracts/surfaces/cli-json.txt`    (`packages/cli/src/surface-json.test.ts`)
 *
 * It imports neither jest nor vitest: the first two run under one and the third
 * under the other.
 */
import { generateKeyPairSync } from "node:crypto";
import fs from "node:fs";
import type { Server } from "node:http";
import os from "node:os";
import path from "node:path";
import { createAdaptorServer } from "@hono/node-server";
import { PGlite } from "@electric-sql/pglite";
import { Hono } from "hono";
import { col, defineAuthTable, defineRpc, defineTable, json, rel, type AnyTableDef, type DataDriver } from "@corabase/types";
import { ApiError, clearActiveDevEmailSink, createDevEmailSink, initializeCorabaseBackend, registerDevEmailSink, type CorabaseAuthConfig, type CorabaseBackendConfig, type DevEmailSink } from "@corabase/server";

import type { HonoEnv } from "../../../server/src/api/types";
import { createPostgresAdapter } from "../../src/PostgresAdapter";
import { pgliteNodePg } from "./spg-b-pglite-node-pg";

export const SERVICE_KEY = "surface-stand-service-key-that-is-long-enough";
export const PASSWORD = "StrongPassword123!";

const everyone = [{ operations: ["select", "insert", "update", "delete"], access: "public" }] as const;

const people = defineAuthTable("people", {
    columns: {
        id: col.uuid().primaryKey().defaultRandom(),
        email: col.text().notNull()
    },
    rls: [{ operation: "select", roles: ["admin"] }, { operation: "select", using: "id = cora.uid()::uuid" }],
    auth: {
        personalKeys: true,
        roles: { support: { name: "Support", description: "Answers tickets.", scopes: ["users:read"] } }
    }
});

const authors = defineTable("authors", {
    columns: { id: col.integer().primaryKey(), name: col.text().notNull() },
    relations: { books: rel.hasMany(() => books, { foreignKey: "author_id" }) },
    rls: [...everyone]
});

/** One column per wire type a row can carry. */
const books = defineTable("books", {
    columns: {
        id: col.integer().primaryKey(),
        author_id: col.integer(),
        title: col.text().notNull().unique(),
        genre: col.enum(["fiction", "science"]),
        pages: col.integer(),
        copies: col.bigint({ mode: "number" }),
        price: col.numeric({ precision: 10, scale: 2 }),
        rating: col.doublePrecision(),
        available: col.boolean().notNull().default(true),
        published_on: col.date(),
        opens_at: col.time(),
        created_at: col.timestamp({ withTimezone: true }).defaultNow(),
        labels: col.text().array(),
        details: col.jsonb(json.object({ isbn: json.string() }))
    },
    relations: { author: rel.belongsTo(() => authors, { localKey: "author_id" }) },
    history: true,
    rls: [...everyone]
});

/** A table no caller without the admin role may read or write. */
const ledgers = defineTable("ledgers", {
    columns: { id: col.integer().primaryKey(), note: col.text() },
    rls: "admin-only"
});

export const TABLES: AnyTableDef[] = [people, authors, books, ledgers];

const SEED = `
    INSERT INTO authors (id, name) VALUES (1, 'Ada'), (2, 'Bo');
    INSERT INTO books (id, author_id, title, genre, pages, copies, price, rating, published_on, opens_at, labels, details)
    SELECT n, 1, 'Book ' || n, 'fiction', n * 100, n, n + 0.5, n + 0.25, '2024-01-02', '08:30:00', ARRAY['a'], '{"isbn":"x"}'
    FROM generate_series(1, 3) n;
    INSERT INTO ledgers (id, note) VALUES (1, 'closed');
    CREATE FUNCTION public.book_total() RETURNS bigint LANGUAGE sql STABLE AS $$ SELECT count(*) FROM public.books $$;
    CREATE FUNCTION public.books_named(prefix text) RETURNS SETOF public.books LANGUAGE sql STABLE
        AS $$ SELECT * FROM public.books WHERE title LIKE prefix || '%' $$;
    CREATE FUNCTION public.refuse(reason text) RETURNS void LANGUAGE plpgsql
        AS $$ BEGIN RAISE EXCEPTION '%', reason USING HINT = 'ask someone'; END $$;
`;

/** The environment the optional surfaces are switched on by, put back on close. */
const ENV: Record<string, string | undefined> = {
    NODE_ENV: "test",
    CORABASE_MCP_ENABLED: "true",
    CORABASE_PUBLIC_URL: "https://surface.example",
    CORABASE_RATE_LIMIT_STORE: "sql",
    CORABASE_TRUSTED_PROXY_HOPS: "1"
};

export interface SurfaceStand {
    app: Hono<HonoEnv>;
    db: PGlite;
    server: Server;
    driver: DataDriver;
    /** The development mailbox: every email the server sent, the newest first. */
    emails: DevEmailSink;
    /** Starts listening on a free port, and answers the origin. */
    listen(): Promise<string>;
    close(): Promise<void>;
}

/**
 * @param options.ownUsers `false` declares no users table, so Corabase keeps its own, `cora.users`.
 * @param options.env Environment on top of {@link ENV}, for a surface no recorded baseline needs.
 * @param options.auth Auth options on top of the stand's own, for the same.
 * @param options.config Backend options on top of the stand's own, for the same.
 */
export async function surfaceStand({ ownUsers = true, env = {}, auth = {}, config = {} }: {
    ownUsers?: boolean;
    env?: Record<string, string>;
    auth?: Partial<CorabaseAuthConfig>;
    config?: Partial<Omit<CorabaseBackendConfig, "auth">>;
} = {}): Promise<SurfaceStand> {
    const environment = { ...ENV, ...env };
    const before = Object.fromEntries(Object.keys(environment).map(name => [name, process.env[name]]));
    const apply = (values: Record<string, string | undefined>) => {
        for (const [name, value] of Object.entries(values)) {
            if (value === undefined) delete process.env[name];
            else process.env[name] = value;
        }
    };
    apply(environment);
    const files = fs.mkdtempSync(path.join(os.tmpdir(), "corabase-surface-"));
    const db = new PGlite();
    await db.waitReady;
    const emails = registerDevEmailSink(createDevEmailSink());
    const app = new Hono<HonoEnv>();
    const server = createAdaptorServer({ fetch: app.fetch });
    if (!("closeAllConnections" in server)) throw new Error("surface stand: expected an HTTP/1 server");

    const greet = new Hono<HonoEnv>();
    greet.post("/", c => c.json({ greeting: "hello" }));
    greet.get("/refused", () => { throw ApiError.badRequest("No.", "GREETING_REFUSED"); });
    greet.get("/broken", () => { throw new Error("broken on purpose"); });

    const backend = await initializeCorabaseBackend({
        app,
        server,
        tables: ownUsers ? TABLES : TABLES.filter(table => table !== people),
        database: createPostgresAdapter({ connection: pgliteNodePg(db), rls: { grants: "managed" }, realtime: { channels: [{ match: "kept", limit: 10 }] } }),
        auth: {
            allowRegistration: true,
            allowAnonymous: true,
            allowUserLookup: true,
            magicLink: true,
            emailOtp: true,
            jwtSecret: "surface-stand-jwt-secret-that-is-long-enough",
            signingKeys: [{ kid: "surface", privateKey: generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }).toString() }],
            serviceKey: SERVICE_KEY,
            deviceLogin: { verificationUrl: "https://surface.example/device" },
            email: {
                from: "Surface <surface@example.com>",
                sendEmail: emails.sendEmail,
                resetPasswordUrl: "https://surface.example/reset",
                verifyEmailUrl: "https://surface.example/verify",
                magicLinkUrl: "https://surface.example/magic"
            },
            ...auth
        },
        storage: { type: "local", basePath: files },
        storageAuthorize: () => true,
        history: true,
        functions: { greet },
        rpc: [
            defineRpc("book_total", { access: "public" }),
            defineRpc("books_named", { access: "public", args: { prefix: json.string().required() } }),
            defineRpc("refuse", { access: "public", args: { reason: json.string().required() } })
        ],
        crons: { tidy: { schedule: "0 3 * * *", name: "Tidy", description: "Tidies.", handler: async () => ({ tidied: 1 }) } },
        jobs: { enabled: true, tasks: {} },
        push: true,
        schemaVersion: "v2:surface",
        runtimeVersion: "0.0.0-surface",
        enableSwagger: true,
        logging: { level: "error" },
        ...config
    });
    await db.exec(SEED);

    return {
        app, db, server, emails, driver: backend.driver,
        listen: () => new Promise((resolve, reject) => {
            server.once("error", reject);
            server.listen(0, "127.0.0.1", () => {
                const address = server.address();
                if (address === null || typeof address === "string") reject(new Error("surface stand: no port"));
                else resolve(`http://127.0.0.1:${address.port}`);
            });
        }),
        close: async () => {
            await backend.shutdown(1_000);
            if (server.listening) await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
            clearActiveDevEmailSink();
            await db.close();
            fs.rmSync(files, { recursive: true, force: true });
            apply(before);
        }
    };
}
