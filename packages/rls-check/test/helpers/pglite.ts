/**
 * An in-process PostgreSQL for the unit suite.
 *
 * A check's verdict is a claim about what Postgres does, and these tests ask it.
 * PGlite is loaded from `server-postgres`, which already depends on it: this
 * package's dependency list is `pg` and nothing else, dev dependencies included.
 */
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";

import { introspectWith } from "../../src/introspect";
import type { DbSnapshot } from "../../src/types";

export interface Pglite {
    exec(sql: string): Promise<unknown>;
    query<T>(sql: string, params?: unknown[]): Promise<{ rows: T[]; affectedRows?: number }>;
    close(): Promise<void>;
}

interface PgliteModule {
    PGlite: { create(): Promise<Pglite> };
}

export async function openPglite(): Promise<Pglite> {
    const fromServer = createRequire(new URL("../../../server-postgres/package.json", import.meta.url));
    const loaded: PgliteModule = await import(pathToFileURL(fromServer.resolve("@electric-sql/pglite")).href);
    return loaded.PGlite.create();
}

export async function snapshotOf(db: Pglite): Promise<DbSnapshot> {
    const { snapshot, diagnostics } = await introspectWith(
        async (text, values) => (await db.query<Record<string, unknown>>(text, values)).rows
    );
    if (diagnostics.degraded.length > 0) {
        throw new Error(`the scan could not read: ${JSON.stringify(diagnostics.degraded)}`);
    }
    return snapshot;
}

/** What a request sets before its statements run. */
export interface Caller {
    role: string;
    settings: Record<string, string>;
}

/** Supabase, signed out: the anon key's claims, and no subject. */
export const SUPABASE_ANON: Caller = {
    role: "anon",
    settings: { "request.jwt.claims": JSON.stringify({ role: "anon", iss: "supabase", ref: "abc" }) }
};

export const SUPABASE_USER_ID = "7f3c1f0e-58a2-4a34-9c55-0d4d5a2f0c11";

export const SUPABASE_USER: Caller = {
    role: "authenticated",
    settings: {
        "request.jwt.claims": JSON.stringify({ role: "authenticated", sub: SUPABASE_USER_ID, is_anonymous: false })
    }
};

/** Corabase, signed out: what `authContextSettings` in server-postgres sets. */
export const CORABASE_ANON: Caller = {
    role: "cora_user",
    settings: {
        "app.uid": "anonymous",
        "app.user_id": "anonymous",
        "app.user_roles": "anon",
        "app.is_anonymous": "false",
        "app.jwt": JSON.stringify({ sub: "anonymous", roles: ["anon"], is_anonymous: false })
    }
};

export const CORABASE_USER: Caller = {
    role: "cora_user",
    settings: {
        "app.uid": SUPABASE_USER_ID,
        "app.user_id": SUPABASE_USER_ID,
        "app.user_roles": "member",
        "app.is_anonymous": "false",
        "app.jwt": JSON.stringify({ sub: SUPABASE_USER_ID, roles: ["member"], is_anonymous: false })
    }
};

/** Run `sql` as `caller` in a transaction that is rolled back; the error's message when it fails. */
export async function as<T>(db: Pglite, caller: Caller, sql: string): Promise<{ rows: T[]; affected: number } | { error: string }> {
    await db.exec("BEGIN");
    try {
        for (const [name, value] of Object.entries(caller.settings)) {
            await db.query("SELECT set_config($1, $2, true)", [name, value]);
        }
        await db.exec(`SET LOCAL ROLE ${caller.role}`);
        const { rows, affectedRows } = await db.query<T>(sql);
        return { rows, affected: affectedRows ?? 0 };
    } catch (error) {
        return { error: error instanceof Error ? error.message : String(error) };
    } finally {
        await db.exec("ROLLBACK");
    }
}

/** The roles and `auth` helpers of a Supabase project. */
export const SUPABASE_SQL = `
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE authenticator LOGIN NOINHERIT;
GRANT anon, authenticated TO authenticator;
CREATE SCHEMA auth;
CREATE SCHEMA storage;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
    SELECT coalesce(
        nullif(current_setting('request.jwt.claim.sub', true), ''),
        (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
    )::uuid
$$;
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$
    SELECT coalesce(
        nullif(current_setting('request.jwt.claim.role', true), ''),
        (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role')
    )::text
$$;
CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$
    SELECT coalesce(
        nullif(current_setting('request.jwt.claim', true), ''),
        nullif(current_setting('request.jwt.claims', true), '')
    )::jsonb
$$;
GRANT USAGE ON SCHEMA public, auth TO anon, authenticated;
`;

/** The request role and `cora` helpers a Corabase boot creates, as recorded in `test/e2e/scaffold.sql`. */
export const CORABASE_SQL = `
CREATE ROLE cora_user NOLOGIN;
CREATE SCHEMA cora;
CREATE FUNCTION cora.uid() RETURNS text LANGUAGE sql STABLE PARALLEL SAFE AS $$
    SELECT COALESCE(NULLIF(current_setting('app.uid', true), ''), NULLIF(current_setting('app.user_id', true), ''));
$$;
CREATE FUNCTION cora.roles() RETURNS text LANGUAGE sql STABLE PARALLEL SAFE AS $$
    SELECT COALESCE(NULLIF(current_setting('app.user_roles', true), ''), '');
$$;
CREATE FUNCTION cora.jwt() RETURNS jsonb LANGUAGE sql STABLE PARALLEL SAFE AS $$
    SELECT COALESCE(NULLIF(current_setting('app.jwt', true), ''), '{}')::jsonb;
$$;
CREATE FUNCTION cora.is_anonymous() RETURNS boolean LANGUAGE sql STABLE PARALLEL SAFE AS $$
    SELECT COALESCE(NULLIF(current_setting('app.is_anonymous', true), ''), 'false')::boolean;
$$;
GRANT USAGE ON SCHEMA public, cora TO cora_user;
`;

export type Verb = "SELECT" | "INSERT" | "UPDATE" | "DELETE";
export const VERBS: Verb[] = ["SELECT", "INSERT", "UPDATE", "DELETE"];
export const OTHER_USER = "11111111-2222-4333-8444-555555555555";

const STATEMENT: Record<Verb, string> = {
    SELECT: "SELECT 1 FROM notes",
    INSERT: `INSERT INTO notes (id, user_id) VALUES (2, '${OTHER_USER}')`,
    UPDATE: "UPDATE notes SET body = 'changed'",
    DELETE: "DELETE FROM notes"
};

/** `notes`, holding one row that belongs to {@link OTHER_USER}, under the given policies. */
export const notesSql = (policySql: string, roles: string[], ownerType = "uuid"): string => `
    DROP TABLE IF EXISTS notes;
    CREATE TABLE notes (id int PRIMARY KEY, user_id ${ownerType}, body text, is_public boolean NOT NULL DEFAULT false);
    INSERT INTO notes VALUES (1, '${OTHER_USER}');
    ALTER TABLE notes ENABLE ROW LEVEL SECURITY;
    ${policySql}
    GRANT SELECT, INSERT, UPDATE, DELETE ON notes TO ${roles.join(", ")};`;

/** The commands `caller` gets through on a row of `notes` that belongs to someone else. */
export async function reach(db: Pglite, caller: Caller): Promise<Verb[]> {
    const out: Verb[] = [];
    for (const verb of VERBS) {
        const result = await as(db, caller, STATEMENT[verb]);
        if ("rows" in result && (verb === "SELECT" ? result.rows.length : result.affected) > 0) out.push(verb);
    }
    return out;
}
