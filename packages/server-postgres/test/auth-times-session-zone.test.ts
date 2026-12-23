/**
 * Auth's times are right whatever zone the database session is in.
 *
 * Postgres writes a `timestamptz` in the session's zone (`2026-12-22
 * 20:00:00+01`), and a server's session is not always in UTC: Homebrew and
 * Postgres.app take the machine's zone, and `ALTER DATABASE … SET timezone` or
 * a role setting changes it anywhere. The refresh token's times were read as if
 * the offset were not there. East of UTC an expired session still refreshed, a
 * superseded token was still taken, and each rotation moved the session's start
 * later by the offset until it outran "sign out everywhere". West of UTC a
 * superseded token was refused inside its window, and a session begun after a
 * password reset was ended at its second refresh.
 *
 * Asked of the real auth routes on a real Postgres (PGlite, spoken to as
 * node-postgres speaks), for each zone, and for both kinds of column: the
 * `timestamptz` the framework creates, and a `timestamp` without time zone,
 * which a table Corabase did not create may have and which holds UTC.
 */
import { describe, expect, it, beforeAll, beforeEach, afterAll } from "@jest/globals";
import { createHash, randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { Hono } from "hono";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { eq, sql } from "drizzle-orm";
import { boolean, jsonb, pgSchema, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { pgliteNodePg } from "./helpers/spg-b-pglite-node-pg";
import { createAuthRoutes } from "../../server/src/auth/routes";
import { createAuthLimiters } from "../../server/src/auth/rate-limiter";
import { configureJwt } from "../../server/src/auth/jwt";
import { errorHandler } from "../../server/src/api/errors";
import type { HonoEnv } from "../../server/src/api/types";
import { ensureAuthTablesExist } from "../src/auth/ensure-tables";
import { instantOf, isAhead, isPast, readInstant } from "../src/auth/instants";
import { PostgresAuthRepository } from "../src/auth/services";
import { createAuthSchema } from "../src/schema/auth-schema";
import { asCorabasePgTable } from "../src/types";

const ZONES = ["UTC", "Europe/Madrid", "America/New_York", "Asia/Kolkata"];
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

/** A project's own users table as the registry builds it: times as text. */
const ownUsers = (withTimezone: boolean) => pgSchema("cora").table("users", {
    id: uuid("id").primaryKey().defaultRandom(),
    email: text("email").notNull(),
    passwordHash: text("password_hash"),
    displayName: text("display_name"),
    photoUrl: text("photo_url"),
    emailVerified: boolean("email_verified").notNull(),
    emailVerificationToken: text("email_verification_token"),
    emailVerificationSentAt: timestamp("email_verification_sent_at", { withTimezone,
mode: "string" }),
    isAnonymous: boolean("is_anonymous").notNull(),
    roles: text("roles").array().notNull(),
    metadata: jsonb("metadata").notNull(),
    tokensValidAfter: timestamp("tokens_valid_after", { withTimezone,
mode: "string" }),
    createdAt: timestamp("created_at", { withTimezone,
mode: "string" }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone,
mode: "string" }).notNull()
});

/** Every time column of every auth table made a `timestamp`, as a table from elsewhere may have it. */
async function dropZones(pglite: PGlite): Promise<void> {
    const { rows } = await pglite.query<{ statement: string }>(`
        SELECT format('ALTER TABLE cora.%I ALTER COLUMN %I TYPE timestamp USING %I AT TIME ZONE ''UTC''', c.relname, a.attname, a.attname) AS statement
          FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
         WHERE c.relnamespace = 'cora'::regnamespace AND c.relkind = 'r' AND a.attnum > 0
           AND a.atttypid = 'timestamptz'::regtype`);
    for (const { statement } of rows) await pglite.exec(statement);
}

interface Answer {
    status: number;
    code?: string;
    token: string;
}

describe.each([
    { columns: "timestamptz columns",
zoned: true,
users: "auth's own users table" },
    { columns: "timestamptz columns",
zoned: true,
users: "the project's users table" },
    { columns: "timestamp columns",
zoned: false,
users: "auth's own users table" },
    { columns: "timestamp columns",
zoned: false,
users: "the project's users table" }
])("auth's times, on $columns and $users", ({ zoned, users }) => {
    let pglite: PGlite;
    let db: NodePgDatabase;
    let repo: PostgresAuthRepository;
    let app: Hono<HonoEnv>;

    beforeAll(async () => {
        configureJwt({ secret: "auth-times-session-zone-secret-0123456789abcdef",
accessExpiresIn: "1h",
refreshExpiresIn: "30d" });
        pglite = new PGlite();
        await pglite.waitReady;
        db = pgliteNodePg(pglite);
        // As a project keyed by uuid has it, so its own drizzle table is true of it.
        await pglite.exec("CREATE SCHEMA cora; CREATE TABLE cora.users (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), email text NOT NULL UNIQUE)");
        await ensureAuthTablesExist(db);
        if (!zoned) await dropZones(pglite);
        const schema = createAuthSchema("cora");
        repo = new PostgresAuthRepository(db, {
            users: asCorabasePgTable(users === "the project's users table" ? ownUsers(zoned) : schema.users),
            refreshTokens: asCorabasePgTable(schema.refreshTokens),
            passwordResetTokens: asCorabasePgTable(schema.passwordResetTokens),
            userIdentities: asCorabasePgTable(schema.userIdentities),
            magicLinkTokens: asCorabasePgTable(schema.magicLinkTokens)
        });
    }, 60_000);

    afterAll(async () => {
        await pglite.close();
    });

    describe.each(ZONES)("with the session in %s", (zone) => {
        let uid: string;

        beforeEach(async () => {
            await pglite.exec(`SET TIME ZONE '${zone}'`);
            app = new Hono<HonoEnv>();
            app.onError(errorHandler);
            app.route("/auth", createAuthRoutes({ authRepo: repo,
limiters: createAuthLimiters() }));
            uid = (await repo.createUser({ email: `${randomUUID()}@corp.test` })).id;
        });

        /** The instant a column holds, asked of the database: a `timestamp` holds UTC. */
        const stored = async (table: string, column: string, where: string): Promise<number> => {
            const { rows } = await pglite.query<{ ms: string }>(
                `SELECT (EXTRACT(EPOCH FROM ${column}) * 1000)::text AS ms FROM cora.${table} WHERE ${where}`);
            return Number(rows[0].ms);
        };

        const post = async (path: string, body: unknown): Promise<Answer> => {
            const res = await app.request(path, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(body)
            });
            const json = await res.json() as { tokens?: { refreshToken: string }; error?: { code: string } };
            return { status: res.status,
code: json.error?.code,
token: json.tokens?.refreshToken ?? "" };
        };
        const refresh = (refreshToken: string) => post("/auth/refresh", { refreshToken });

        /** A session of `uid` that began at `startedAt`, and its first refresh token. */
        const session = async (startedAt: Date, expiresAt = new Date(Date.now() + 24 * HOUR)): Promise<string> => {
            const token = randomUUID();
            await repo.createRefreshToken(uid, sha256(token), expiresAt, "ua", "ip", { id: randomUUID(),
startedAt });
            return token;
        };
        const rotate = async (token: string, times: number): Promise<string> => {
            let held = token;
            for (let i = 0; i < times; i++) {
                const next = await refresh(held);
                expect(next).toMatchObject({ status: 200 });
                held = next.token;
            }
            return held;
        };

        it("reads a refresh token's times back as they were written", async () => {
            const at = new Date(Date.now() - 3 * HOUR);
            const expiresAt = new Date(Date.now() + 24 * HOUR);
            const token = await session(at, expiresAt);
            await repo.markRefreshTokenRotated(sha256(token));

            const found = await repo.findRefreshTokenByHash(sha256(token));
            expect(found?.expiresAt).toEqual(expiresAt);
            expect(found?.sessionStartedAt).toEqual(at);
            expect(Math.abs(Date.now() - (found?.rotatedAt?.getTime() ?? 0))).toBeLessThan(MINUTE);
            expect((await repo.listRefreshTokensForUser(uid)).map(row => row.sessionStartedAt)).toEqual([at]);
        });

        it("tells a time that has passed from one ahead in SQL, twenty minutes either way", async () => {
            const { refreshTokens } = createAuthSchema("cora");
            for (const minutes of [-20, 20]) {
                const at = new Date(Date.now() + minutes * MINUTE);
                const hash = sha256(await session(new Date(), at));
                const [row] = await db.select({
                    past: sql<boolean>`${isPast(refreshTokens.expiresAt)}`,
                    ahead: sql<boolean>`${isAhead(refreshTokens.expiresAt)}`,
                    instant: sql<string>`${instantOf(refreshTokens.expiresAt)}::text`,
                    text: sql<string>`${refreshTokens.expiresAt}::text`
                }).from(refreshTokens).where(eq(refreshTokens.tokenHash, hash));
                expect({ past: row.past, ahead: row.ahead }).toEqual({ past: minutes < 0, ahead: minutes > 0 });
                expect([readInstant(row.instant), readInstant(row.text)]).toEqual([at, at]);
            }
        });

        it("refuses an expired session and takes one with twenty minutes left", async () => {
            expect(await refresh(await session(new Date(), new Date(Date.now() - 20 * MINUTE)))).toMatchObject({ status: 401,
code: "TOKEN_EXPIRED" });
            expect(await refresh(await session(new Date(), new Date(Date.now() + 20 * MINUTE)))).toMatchObject({ status: 200 });
        });

        it("takes a superseded token inside its window, and not a minute later", async () => {
            const token = await session(new Date());
            const next = await rotate(token, 1);
            expect(await refresh(token)).toMatchObject({ status: 200 });

            await pglite.exec(`UPDATE cora.refresh_tokens SET rotated_at = rotated_at - interval '1 minute' WHERE uid = '${uid}'`);
            expect(await refresh(token)).toMatchObject({ status: 401,
code: "TOKEN_ALREADY_USED" });
            expect(await refresh(next)).toMatchObject({ status: 200 });
        });

        it("carries the session's start across rotations unmoved, so sign-out-everywhere ends it", async () => {
            const startedAt = new Date(Date.now() - 10 * MINUTE);
            const held = await rotate(await session(startedAt), 4);
            expect(await stored("refresh_tokens", "session_started_at", `token_hash = '${sha256(held)}'`)).toBe(startedAt.getTime());

            await repo.setTokensValidAfter(uid, new Date());
            expect(await refresh(held)).toMatchObject({ status: 401,
code: "SESSION_REVOKED" });
        });

        it("dates a sign-out and a session by the database's now", async () => {
            const long = new Date(0);
            await repo.setTokensValidAfter(uid, long, true);
            await repo.createRefreshToken(uid, `${uid}-now`, new Date(Date.now() + HOUR), "", "", { id: randomUUID(), startedAt: long, startsNow: true });
            const [row] = await repo.listRefreshTokensForUser(uid);
            for (const at of [await repo.getTokensValidAfter(uid), row.sessionStartedAt]) {
                expect(Math.abs(Date.now() - (at?.getTime() ?? 0))).toBeLessThan(MINUTE);
            }
        });

        it("keeps a session that began after the sign-out", async () => {
            const at = new Date(Date.now() - 10 * MINUTE);
            await repo.setTokensValidAfter(uid, at);
            expect(await repo.getTokensValidAfter(uid)).toEqual(at);
            expect(await repo.getAccountAccessState(uid)).toMatchObject({ tokensValidAfter: at,
email: (await repo.getUserById(uid))?.email });

            await rotate(await session(new Date()), 4);
        });

        it("prunes the rows superseded before the mark, and only those", async () => {
            const sessionId = randomUUID();
            for (const [hash, minutes] of [["old", 20], ["new", 5]] as const) {
                await repo.createRefreshToken(uid, `${uid}-${hash}`, new Date(Date.now() + 20 * MINUTE), "", "", { id: sessionId,
startedAt: new Date() });
                await repo.markRefreshTokenRotated(`${uid}-${hash}`);
                await pglite.exec(`UPDATE cora.refresh_tokens SET rotated_at = rotated_at - interval '${minutes} minutes' WHERE token_hash = '${uid}-${hash}'`);
            }
            await repo.pruneRefreshTokens(uid, sessionId, new Date(Date.now() - 10 * MINUTE));
            expect((await repo.listRefreshTokensForUser(uid)).map(row => row.tokenHash)).toEqual([`${uid}-new`]);
        });

        // An invitation is a reset link with a longer life, and an email code is kept as a magic link.
        it("takes a reset link and a magic link until they expire", async () => {
            for (const [minutes, live] of [[-20, false], [20, true]] as const) {
                const expiresAt = new Date(Date.now() + minutes * MINUTE);
                const hash = `${uid}${minutes}`;
                await repo.createPasswordResetToken(uid, hash, expiresAt);
                await repo.createMagicLinkToken(uid, hash, expiresAt);

                expect(await repo.findValidPasswordResetToken(hash)).toEqual(live ? { uid,
expiresAt } : null);
                expect(await repo.findValidMagicLinkToken(hash)).toEqual(live ? { uid,
expiresAt } : null);
                expect(await repo.markPasswordResetTokenUsed(hash)).toBe(live);
                expect(await repo.markMagicLinkTokenUsed(hash)).toBe(live);
                expect(await repo.markPasswordResetTokenUsed(hash)).toBe(false);
            }
        });

        it("takes an MFA challenge for its five minutes", async () => {
            const factor = await repo.createMfaFactor(uid, "totp", "sealed");
            const challenge = await repo.createMfaChallenge(factor.id);
            const left = await stored("mfa_challenges", "expires_at", `id = '${challenge.id}'`) - Date.now();
            expect(left).toBeGreaterThan(4 * MINUTE);
            expect(left).toBeLessThanOrEqual(5 * MINUTE);
            expect(await repo.getMfaChallengeById(challenge.id)).not.toBeNull();

            await pglite.exec(`UPDATE cora.mfa_challenges SET expires_at = expires_at - interval '6 minutes' WHERE id = '${challenge.id}'`);
            expect(await repo.getMfaChallengeById(challenge.id)).toBeNull();
        });

        it("spends a recovery code once", async () => {
            await repo.createRecoveryCodes(uid, ["one", "two"]);
            expect(await repo.useRecoveryCode(uid, "one")).toBe(true);
            expect(await repo.useRecoveryCode(uid, "one")).toBe(false);
            expect(await repo.getUnusedRecoveryCodeCount(uid)).toBe(1);
        });

        it("sweeps what has expired and nothing else", async () => {
            const counts = async () => (await pglite.query<Record<string, number>>(`
                SELECT (SELECT count(*)::int FROM cora.refresh_tokens WHERE uid = '${uid}') AS sessions,
                       (SELECT count(*)::int FROM cora.password_reset_tokens WHERE uid = '${uid}') AS resets,
                       (SELECT count(*)::int FROM cora.magic_link_tokens WHERE uid = '${uid}') AS links,
                       (SELECT count(*)::int FROM cora.mfa_challenges c JOIN cora.mfa_factors f ON f.id = c.factor_id WHERE f.uid = '${uid}') AS challenges`)).rows[0];
            const make = async (expiresAt: Date) => {
                await session(new Date(), expiresAt);
                await repo.createPasswordResetToken(uid, randomUUID(), expiresAt);
                await repo.createMagicLinkToken(uid, randomUUID(), expiresAt);
            };
            await make(new Date(Date.now() + 20 * MINUTE));
            const challenge = await repo.createMfaChallenge((await repo.createMfaFactor(uid, "totp", "sealed")).id);
            await repo.deleteExpiredTokens();
            expect(await counts()).toEqual({ sessions: 1,
resets: 1,
links: 1,
challenges: 1 });

            await pglite.exec("DELETE FROM cora.refresh_tokens");
            await make(new Date(Date.now() - 20 * MINUTE));
            await pglite.exec(`UPDATE cora.mfa_challenges SET expires_at = expires_at - interval '6 minutes' WHERE id = '${challenge.id}'`);
            await repo.deleteExpiredTokens();
            expect(await counts()).toEqual({ sessions: 0,
resets: 0,
links: 0,
challenges: 0 });
        });

        it("takes a verification link for its day", async () => {
            for (const [minutes, status] of [[24 * 60 - 20, 200], [24 * 60 + 20, 400]] as const) {
                const token = randomUUID();
                await repo.setVerificationToken(uid, sha256(token));
                await pglite.exec(`UPDATE cora.users SET email_verification_sent_at = email_verification_sent_at - interval '${minutes} minutes' WHERE id = '${uid}'`);
                expect((await app.request(`/auth/verify-email?token=${token}`)).status).toBe(status);
            }
        });

        it("takes an address change for its day", async () => {
            for (const [minutes, status] of [[24 * 60 + 20, 400], [24 * 60 - 20, 200]] as const) {
                const token = randomUUID();
                await repo.setPendingEmailChange(uid, { email: `${token}@corp.test`,
tokenHash: sha256(token) });
                await pglite.exec(`UPDATE cora.users SET email_change_sent_at = email_change_sent_at - interval '${minutes} minutes' WHERE id = '${uid}'`);
                const sentAt = (await repo.getPendingEmailChange(uid))?.sentAt.getTime() ?? 0;
                expect(Math.abs(Date.now() - minutes * MINUTE - sentAt)).toBeLessThan(MINUTE);
                expect((await post("/auth/confirm-email-change", { token })).status).toBe(status);
            }
        });

        it("lists a guest as last seen when it was", async () => {
            const seenBefore = async (minutes: number) => (await repo.listGuests({ lastSeenBefore: new Date(Date.now() - minutes * MINUTE),
limit: 1000 }))
                .guests.find(guest => guest.id === id);
            const createdAt = new Date(Date.now() - 20 * MINUTE);
            const { id } = await repo.createUser({ email: `${randomUUID()}@corp.test`,
isAnonymous: true,
createdAt });
            expect(await seenBefore(30)).toBeUndefined();
            expect(await seenBefore(10)).toEqual({ id,
createdAt,
lastSeenAt: createdAt });

            const refreshedAt = new Date(Date.now() - 5 * MINUTE);
            await repo.createRefreshToken(id, id, new Date(Date.now() + HOUR), "", "", { id: randomUUID(),
startedAt: createdAt });
            await pglite.exec(`UPDATE cora.refresh_tokens SET created_at = '${refreshedAt.toISOString()}' WHERE token_hash = '${id}'`);
            expect(await seenBefore(10)).toBeUndefined();
            expect(await seenBefore(1)).toEqual({ id,
createdAt,
lastSeenAt: refreshedAt });
        });

        it("says when an account was created and last changed, through every door that reads one", async () => {
            const createdAt = new Date("2024-05-02T08:30:00.000Z");
            const email = `${randomUUID()}@corp.test`;
            const { id } = await repo.createUser({ email,
createdAt });
            const changed: (() => Promise<unknown>)[] = [
                () => repo.updateUser(id, { displayName: "One" }),
                () => repo.setUserRoles(id, ["editor"]),
                () => repo.assignDefaultRole(id, "viewer"),
                () => repo.mergeUserMetadata(id, { seen: true }),
                () => repo.setUserDisabled(id, true),
                () => repo.setPendingEmailChange(id, null),
                () => repo.updatePassword(id, null)
            ];
            for (const change of changed) {
                await pglite.exec(`UPDATE cora.users SET updated_at = '2024-06-01T00:00:00Z' WHERE id = '${id}'`);
                await change();
                const read = [
                    await repo.getUserById(id),
                    await repo.getUserByEmail(email),
                    (await repo.listUsersPaginated({ search: email })).users[0]
                ];
                for (const user of read) {
                    expect(user?.createdAt).toEqual(createdAt);
                    expect(Math.abs(Date.now() - (user?.updatedAt.getTime() ?? 0))).toBeLessThan(MINUTE);
                }
            }
        });
    });
});
