/**
 * What the server answers, held against `contracts/surfaces/responses.txt`:
 * the keys and JSON types of every public route family's bodies, errors
 * included, and of the socket's reply frames.
 *
 * `contracts/surfaces/http.txt` pins that a route exists. This pins what a
 * deployed client reads off it: a key that goes, or changes type, fails here.
 *
 * The whole scenario runs twice, against two fresh servers: once as an SDK from
 * before 0.43 and once as one from 0.43, which is how
 * `packages/server/src/api/wire-shapes.ts` tells who reads which shape. A shape
 * gated tomorrow is therefore recorded for both without anyone listing it here.
 *
 *     pnpm write:surfaces:recorded     # record a change on purpose
 */
import { createECDH, randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it, jest } from "@jest/globals";
import { WebSocket } from "ws";
import { generateTotp, base32Decode } from "../../server/src/auth/mfa";
import { adapterToBootstrapper, type InitializedDataSource } from "../../server/src/boot/driver";
import { createPostgresAdapter } from "../src/PostgresAdapter";
import { SOCKET_OPT_IN_PARAM, SOCKET_OPT_INS } from "../src/socket-opt-ins";
import { holdSurface, textAt, valueAt, type Observation } from "./helpers/record-surface";
import { pgliteNodePg } from "./helpers/spg-b-pglite-node-pg";
import { PASSWORD, surfaceStand, type SurfaceStand } from "./helpers/surface-stand";

/** What the booted server connects to: `boot.ts` opens a pool by connection string, and PGlite has none. */
let bootSources: InitializedDataSource[] = [];
jest.mock("../../server/src/boot/driver", () => ({
    ...jest.requireActual<typeof import("../../server/src/boot/driver")>("../../server/src/boot/driver"),
    initializeDataSources: async () => bootSources
}));

/** An SDK of each side of `NEW_WIRE_SHAPES_SINCE`, as it names itself. */
const CALLERS = [["below 0.43", "js/0.42.0"], ["0.43 and later", "js/0.43.0"]] as const;

const seen: Observation[] = [];
/** Requests answered with another status than the scenario names. */
const unexpected: string[] = [];

/** The section of a request that only sets the scene: its route is recorded elsewhere, so it is not. */
const STEP = "";

interface Ask {
    token?: string;
    json?: unknown;
    form?: Record<string, string | Blob>;
    headers?: Record<string, string>;
    opaque?: string[];
    maps?: string[];
}

/**
 * One caller's client: sends a request, records its body's shape under
 * `subject` (`METHOD route (case) status`) and answers the body. The status
 * is part of the subject and has to be the one the server gives, so a route
 * that starts refusing says so instead of recording an error as its success.
 */
function recorder(stand: Pick<SurfaceStand, "app">, caller: string, sdk: string) {
    let requests = 0;
    return async (section: string, subject: string, url: string, ask: Ask = {}): Promise<unknown> => {
        const [, method, status] = /^(\S+) .* (\d{3})$/.exec(subject) ?? [];
        if (!method) throw new Error(`"${subject}" is not "METHOD route status"`);
        const body = ask.json !== undefined ? JSON.stringify(ask.json) : ask.form ? formOf(ask.form) : undefined;
        requests += 1;
        const response = await stand.app.request(url, {
            method,
            headers: {
                "x-corabase-client": sdk,
                // The refresh token in the body, for a client with no cookie jar.
                "x-corabase-auth-flow": "json",
                // An address of its own per request: the auth routes are rate limited per address.
                "x-forwarded-for": `10.0.${Math.floor(requests / 250)}.${(requests % 250) + 1}`,
                ...(ask.token ? { Authorization: `Bearer ${ask.token}` } : {}),
                ...(ask.json !== undefined ? { "Content-Type": "application/json" } : {}),
                ...ask.headers
            },
            ...(body === undefined ? {} : { body })
        });
        const text = await response.text();
        const type = (response.headers.get("content-type") ?? "").split(";")[0];
        if (response.status !== Number(status)) {
            unexpected.push(`[${caller}] ${subject}: the server answered ${response.status} ${text.slice(0, 300)}`);
            return type === "application/json" ? JSON.parse(text) : undefined;
        }
        if (section === STEP) return JSON.parse(text);
        if (type !== "application/json") {
            seen.push({ section, subject, caller, media: text === "" ? "empty" : type });
            return undefined;
        }
        const answer: unknown = JSON.parse(text);
        seen.push({ section, subject, caller, body: answer, opaque: ask.opaque, maps: ask.maps });
        return answer;
    };
}

function formOf(fields: Record<string, string | Blob>): FormData {
    const form = new FormData();
    for (const [name, value] of Object.entries(fields)) form.append(name, value);
    return form;
}

/**
 * The last link or code an email to `to` carried. Some routes answer before
 * the email leaves, so that the time taken says nothing about the address.
 */
async function mailed(stand: SurfaceStand, to: string, pattern: RegExp): Promise<string> {
    for (let attempt = 0; attempt < 100; attempt++) {
        for (const mail of stand.emails.list()) {
            const found = mail.to === to ? pattern.exec(`${mail.text ?? ""}\n${mail.html ?? ""}`)?.[1] : undefined;
            if (found) return decodeURIComponent(found);
        }
        await new Promise(resolve => setTimeout(resolve, 20));
    }
    throw new Error(`no email to ${to} matches ${pattern}: ${JSON.stringify(stand.emails.list().map(mail => [mail.to, mail.subject]))}`);
}

const TOKEN_IN_LINK = /[?&]token=([^&"\s<]+)/;

async function authRoutes(stand: SurfaceStand, ask: ReturnType<typeof recorder>): Promise<{ admin: string; member: string; memberUid: string }> {
    const auth = (subject: string, url: string, options?: Ask) => ask("auth", subject, `/api/auth/${url}`, options);
    await auth("GET /api/auth/config 200", "config");

    const owner = await auth("POST /api/auth/register 201", "register", { json: { email: "owner@example.com", password: PASSWORD, displayName: "Owner" } });
    const admin = textAt(owner, "tokens.accessToken");
    await auth("POST /api/auth/register (invalid body) 400", "register", { json: { email: "nope" } });
    await auth("POST /api/auth/register (weak password) 400", "register", { json: { email: "weak@example.com", password: "short" } });
    await auth("POST /api/auth/register (address taken) 409", "register", { json: { email: "owner@example.com", password: PASSWORD } });

    await ask(STEP, "POST /api/auth/register 201", "/api/auth/register", { json: { email: "member@example.com", password: PASSWORD, displayName: "Member" } });
    const signedIn = await auth("POST /api/auth/login 200", "login", { json: { email: "member@example.com", password: PASSWORD } });
    const member = textAt(signedIn, "tokens.accessToken");
    await auth("POST /api/auth/login (wrong password) 401", "login", { json: { email: "member@example.com", password: "Wrong1234!" } });
    await auth("GET /api/auth/me 200", "me", { token: member });
    await auth("GET /api/auth/me (signed out) 401", "me");
    await auth("GET /api/auth/me (bad token) 401", "me", { token: "not-a-token" });
    await auth("PATCH /api/auth/me 200", "me", { token: member, json: { displayName: "Member Two", photoURL: "https://example.com/p.png" } });
    await auth("GET /api/auth/sessions 200", "sessions", { token: member });
    await auth("POST /api/auth/find-user 200", "find-user", { token: member, json: { email: "owner@example.com" } });
    await auth("GET /api/auth/scopes 200", "scopes", { token: admin });

    const refreshed = await auth("POST /api/auth/refresh 200", "refresh", { json: { refreshToken: textAt(signedIn, "tokens.refreshToken") } });
    await auth("POST /api/auth/refresh (no session) 401", "refresh", { json: {} });

    await auth("POST /api/auth/send-verification 200", "send-verification", { token: member });
    const verify = await mailed(stand, "member@example.com", TOKEN_IN_LINK);
    await auth("POST /api/auth/verify-email (proof required) 409", "verify-email", { json: { token: verify } });
    // Proving the address ends every session it had, and answers a new one.
    const proven = await auth("POST /api/auth/verify-email 200", "verify-email", { json: { token: verify, password: PASSWORD } });
    await auth("POST /api/auth/verify-email (used token) 400", "verify-email", { json: { token: verify } });
    await auth("POST /api/auth/forgot-password 200", "forgot-password", { json: { email: "member@example.com" } });
    await auth("POST /api/auth/change-password 200", "change-password", { token: textAt(proven, "tokens.accessToken"), json: { oldPassword: PASSWORD, newPassword: `${PASSWORD}2` } });

    await auth("POST /api/auth/magic-link 200", "magic-link", { json: { email: "member@example.com" } });
    await auth("POST /api/auth/magic-link/verify 200", "magic-link/verify", { json: { token: await mailed(stand, "member@example.com", TOKEN_IN_LINK) } });
    await auth("POST /api/auth/otp 200", "otp", { json: { email: "member@example.com" } });
    await auth("POST /api/auth/otp/verify 200", "otp/verify", { json: { email: "member@example.com", code: await mailed(stand, "member@example.com", /\b(\d{6})\b/) } });

    const guest = await auth("POST /api/auth/anonymous 201", "anonymous");
    await auth("POST /api/auth/anonymous/link 200", "anonymous/link", { token: textAt(guest, "tokens.accessToken"), json: { email: "guest@example.com", password: PASSWORD } });

    const waiting = await ask(STEP, "POST /api/auth/device 200", "/api/auth/device", { json: {} });
    await auth("POST /api/auth/device/token (pending) 400", "device/token", { json: { deviceCode: textAt(waiting, "deviceCode") } });
    const denied = await ask(STEP, "POST /api/auth/device 200", "/api/auth/device", { json: {} });
    await auth("POST /api/auth/device/deny 200", "device/deny", { token: admin, json: { userCode: textAt(denied, "userCode") } });
    const device = await auth("POST /api/auth/device 200", "device", { json: { clientName: "A terminal" } });
    const userCode = textAt(device, "userCode");
    await auth("GET /api/auth/device/:userCode 200", `device/${userCode}`, { token: admin });
    await auth("POST /api/auth/device/approve 200", "device/approve", { token: admin, json: { userCode } });
    await auth("POST /api/auth/device/token 200", "device/token", { json: { deviceCode: textAt(device, "deviceCode") } });

    const key = await auth("POST /api/auth/keys 201", "keys", { token: admin, json: { name: "mine", scopes: ["data:read"] } });
    await auth("GET /api/auth/keys 200", "keys", { token: admin });
    await auth("DELETE /api/auth/keys/:id 200", `keys/${textAt(key, "key.id")}`, { token: admin });

    // A second factor, on an account of its own.
    await ask(STEP, "POST /api/auth/register 201", "/api/auth/register", { json: { email: "mfa@example.com", password: PASSWORD } });
    const first = await ask(STEP, "POST /api/auth/login 200", "/api/auth/login", { json: { email: "mfa@example.com", password: PASSWORD } });
    const factorToken = textAt(first, "tokens.accessToken");
    const enrolled = await auth("POST /api/auth/mfa/enroll 201", "mfa/enroll", { token: factorToken, json: { friendlyName: "Phone", password: PASSWORD } });
    const factorId = textAt(enrolled, "factor.id");
    await auth("POST /api/auth/mfa/verify 200", "mfa/verify", { token: factorToken, json: { factorId, code: generateTotp(base32Decode(textAt(enrolled, "totp.secret"))) } });
    await auth("GET /api/auth/mfa/factors 200", "mfa/factors", { token: factorToken });
    const asked = await auth("POST /api/auth/login (second factor asked) 401", "login", { json: { email: "mfa@example.com", password: PASSWORD } });
    const challenge = await auth("POST /api/auth/mfa/challenge 200", "mfa/challenge", { token: textAt(asked, "error.details.mfaToken"), json: { factorId } });
    const recovery = valueAt(enrolled, "recoveryCodes.0");
    const second = await auth("POST /api/auth/mfa/challenge/verify 200", "mfa/challenge/verify", { token: textAt(asked, "error.details.mfaToken"), json: { challengeId: textAt(challenge, "challengeId"), code: recovery } });
    await auth("POST /api/auth/mfa/recovery-codes 200", "mfa/recovery-codes", { token: textAt(second, "tokens.accessToken"), json: {} });
    await auth("DELETE /api/auth/mfa/unenroll 200", "mfa/unenroll", { token: textAt(second, "tokens.accessToken"), json: { factorId } });

    await auth("POST /api/auth/logout 200", "logout", { json: { refreshToken: textAt(refreshed, "tokens.refreshToken") } });
    await ask(STEP, "POST /api/auth/forgot-password 200", "/api/auth/forgot-password", { json: { email: "guest@example.com" } });
    await auth("POST /api/auth/reset-password 200", "reset-password", { json: { token: await mailed(stand, "guest@example.com", TOKEN_IN_LINK), password: `${PASSWORD}3` } });
    const guestAgain = await ask(STEP, "POST /api/auth/login 200", "/api/auth/login", { json: { email: "guest@example.com", password: `${PASSWORD}3` } });
    const guestToken = textAt(guestAgain, "tokens.accessToken");
    await auth("POST /api/auth/change-email 200", "change-email", { token: guestToken, json: { newEmail: "moved@example.com", password: `${PASSWORD}3` } });
    await auth("POST /api/auth/confirm-email-change 200", "confirm-email-change", { json: { token: await mailed(stand, "moved@example.com", TOKEN_IN_LINK) } });
    const moved = await ask(STEP, "POST /api/auth/login 200", "/api/auth/login", { json: { email: "moved@example.com", password: `${PASSWORD}3` } });
    const session = await ask(STEP, "GET /api/auth/sessions 200", "/api/auth/sessions", { token: textAt(moved, "tokens.accessToken") });
    await auth("DELETE /api/auth/sessions/:id 200", `sessions/${textAt(session, "sessions.0.id")}`, { token: textAt(moved, "tokens.accessToken") });
    const last = await ask(STEP, "POST /api/auth/login 200", "/api/auth/login", { json: { email: "moved@example.com", password: `${PASSWORD}3` } });
    await auth("DELETE /api/auth/sessions 200", "sessions", { token: textAt(last, "tokens.accessToken") });
    const again = await ask(STEP, "POST /api/auth/login 200", "/api/auth/login", { json: { email: "member@example.com", password: `${PASSWORD}2` } });
    return { admin, member: textAt(again, "tokens.accessToken"), memberUid: textAt(again, "user.uid") };
}

async function dataRoutes(ask: ReturnType<typeof recorder>, token: string, member: string): Promise<void> {
    const data = (subject: string, url: string, options: Ask = {}) => ask("data", subject, `/api/data/${url}`, { token, ...options });
    await data("GET /api/data/:slug 200", "books");
    await data("GET /api/data/:slug (paged) 200", "books?limit=1&orderBy=id:asc");
    await data("GET /api/data/:slug (include) 200", "books?include=author");
    await data("GET /api/data/:slug (include many) 200", "authors?include=books&limit=1&orderBy=id:asc");
    await data("GET /api/data/:slug (fields) 200", "books?fields=id,title");
    await data("GET /api/data/:slug (unknown column) 400", "books?nope=eq.1");
    await data("GET /api/data/:slug (unknown table) 404", "nothing");
    await data("GET /api/data/:slug (signed out) 401", "books", { token: undefined });
    await data("GET /api/data/:slug (stale schema) 400", "books?nope=eq.1", { headers: { "x-corabase-schema": "v2:older" } });
    await data("POST /api/data/:slug/query 200", "books/query", { json: { limit: 1 } });
    await data("GET /api/data/:slug/count 200", "books/count");
    await data("POST /api/data/:slug/count 200", "books/count", { json: {} });
    await data("GET /api/data/:slug/aggregate 200", "books/aggregate?select=count(),sum(pages),avg(rating)&groupBy=genre");
    await data("GET /api/data/:slug/:id 200", "books/1");
    await data("GET /api/data/:slug/:id 404", "books/999");
    await data("POST /api/data/:slug 201", "books", { json: { id: 10, title: "New", author_id: 2, genre: "science" } });
    await data("POST /api/data/:slug (invalid value) 400", "books", { json: { id: 11, title: null } });
    await data("POST /api/data/:slug (unknown field) 400", "books", { json: { id: 11, title: "x", nope: 1 } });
    await data("POST /api/data/:slug (duplicate) 409", "books", { json: { id: 12, title: "New" } });
    await data("POST /api/data/:slug (policy refuses) 403", "ledgers", { token: member, json: { id: 5, note: "x" } });
    await data("PATCH /api/data/:slug/:id 200", "books/10", { json: { pages: 12 } });
    await data("PUT /api/data/:slug/:id 200", "books/10", { json: { pages: 14 } });
    await data("PATCH /api/data/:slug/:id 404", "books/999", { json: { pages: 12 } });
    await data("PATCH /api/data/:slug/:id (If-Match) 412", "books/10", { json: { pages: 13 }, headers: { "If-Match": "\"stale\"" } });
    const history = await data("GET /api/data/:slug/:id/history 200", "books/10/history", { opaque: ["data[].values", "data[].previous_values"] });
    await data("POST /api/data/:slug/:id/history/:historyId/revert 200", `books/10/history/${textAt(history, "data.0.id")}/revert`, { json: {} });
    await data("POST /api/data/:slug/bulk 200", "books/bulk", { json: { rows: [{ id: 20, title: "B1" }, { id: 21, title: "B2" }] } });
    await data("PATCH /api/data/:slug/bulk 200", "books/bulk", { json: { updates: [{ id: 20, data: { pages: 1 } }] } });
    await data("POST /api/data/:slug/bulk/delete 200", "books/bulk/delete", { json: { ids: [20, 21] } });
    await data("POST /api/data/_batch 200", "_batch", { json: { operations: [
        { op: "create", table: "authors", values: { id: 9, name: "Cy" }, ref: "author" },
        { op: "update", table: "books", id: 10, values: { author_id: { $ref: "author.id" } } },
        { op: "delete", table: "books", id: 3 }
    ] } });
    await data("POST /api/data/_batch (unknown table) 400", "_batch", { json: { operations: [{ op: "create", table: "nothing", values: {} }] } });
    await data("GET /api/data/:parent/:id/:child 200", "authors/1/books");
    await data("DELETE /api/data/:slug/:id 204", "books/10");
    await data("DELETE /api/data/:slug/:id 404", "books/999");
}

async function functionRoutes(ask: ReturnType<typeof recorder>, token: string): Promise<void> {
    const fn = (subject: string, url: string, options: Ask = {}) => ask("functions and RPC", subject, `/api/${url}`, { token, ...options });
    await fn("GET /api/functions 200", "functions");
    await fn("GET /api/functions/:name (unknown) 404", "functions/nothing");
    await fn("GET /api/functions/:name (throws ApiError) 400", "functions/greet/refused");
    await fn("GET /api/functions/:name (throws) 500", "functions/greet/broken");
    await fn("POST /api/rpc/:name (scalar) 200", "rpc/book_total", { json: {} });
    await fn("POST /api/rpc/:name (rows) 200", "rpc/books_named", { json: { prefix: "Book" } });
    await fn("POST /api/rpc/:name (invalid arguments) 400", "rpc/books_named", { json: { nope: 1 } });
    await fn("POST /api/rpc/:name (raised) 400", "rpc/refuse", { json: { reason: "no" } });
    await fn("POST /api/rpc/:name (unknown) 404", "rpc/nothing", { json: {} });
}

async function storageRoutes(ask: ReturnType<typeof recorder>, token: string, caller: string): Promise<void> {
    const storage = (subject: string, url: string, options: Ask = {}) => ask("storage", subject, `/api/storage/${url}`, { token, ...options });
    const file = () => new Blob(["hello"], { type: "text/plain" });
    await storage("GET /api/storage/sources 200", "sources");
    await storage("POST /api/storage/upload 201", "upload", { form: { file: file(), key: "notes/a.txt" } });
    await storage("POST /api/storage/upload (a second file) 201", "upload", { form: { file: file(), key: "notes/b.txt" } });
    await storage("POST /api/storage/upload (no file) 400", "upload", { form: { key: "notes/c.txt" } });
    await storage("POST /api/storage/folder 201", "folder", { json: { path: "notes/sub" } });
    await storage("GET /api/storage/list 200", "list?prefix=notes/");
    await storage("GET /api/storage/list (paged) 200", "list?prefix=notes/&maxResults=1");
    const metadata = await storage("GET /api/storage/metadata/* 200", "metadata/notes/a.txt");
    await storage("GET /api/storage/metadata/* (no such object) 404", "metadata/notes/none.txt");
    await storage("GET /api/storage/metadata/* (no object named) 404", "metadata/");
    await storage("POST /api/storage/metadata 200", "metadata", { json: { keys: ["notes/a.txt", "notes/none.txt"] } });
    await storage("GET /api/storage/file/* 200", `file/notes/a.txt?token=${encodeURIComponent(textAt(metadata, "data.token"))}`, { token: undefined });
    await storage("GET /api/storage/file/* (an access token) 401", "file/notes/a.txt");
    await storage("GET /api/storage/file/* (signed out) 401", "file/notes/a.txt", { token: undefined });
    await storage("DELETE /api/storage/file/* 200", "file/notes/a.txt");
    await storage("GET /api/storage/file/* (no such file) 404", `file/notes/a.txt?token=${encodeURIComponent(textAt(metadata, "data.token"))}`, { token: undefined });
    await storage(`DELETE /api/storage/file/* (no file named) ${caller === CALLERS[0][0] ? 200 : 400}`, "file/");
}

async function metaRoutes(ask: ReturnType<typeof recorder>, token: string): Promise<void> {
    await ask("meta", "GET /api/meta/schema-version 200", "/api/meta/schema-version");
    await ask("meta", "GET /api/meta/contract 200", "/api/meta/contract", { token, maps: ["tables[].auth.roles", "tables[].columns[].json.fields"] });
    await ask("meta", "GET /api/docs 200", "/api/docs", { token, opaque: ["paths", "components"] });
    await ask("meta", "GET /api/schema/tables 200", "/api/schema/tables", { token, maps: ["[].auth.roles", "[].columns[].json.fields"] });
    await ask("meta", "GET /api/schema/tables/:slug 200", "/api/schema/tables/books", { token, maps: ["columns[].json.fields"] });
    await ask("meta", "GET /.well-known/oauth-authorization-server 200", "/.well-known/oauth-authorization-server");
    await ask("meta", "GET /.well-known/oauth-protected-resource 200", "/.well-known/oauth-protected-resource");
    await ask("meta", "GET /.well-known/jwks.json 200", "/.well-known/jwks.json");
    await ask("meta", "GET /api/nothing 404", "/api/nothing", { token });
    await ask("push", "GET /api/push/key 200", "/api/push/key", { token });
    const endpoint = "https://fcm.googleapis.com/fcm/send/surface";
    const p256dh = createECDH("prime256v1").generateKeys("base64url");
    await ask("push", "POST /api/push/subscriptions 200", "/api/push/subscriptions", { token, json: { subscription: { endpoint, keys: { p256dh, auth: randomBytes(16).toString("base64url") } } } });
    await ask("push", "DELETE /api/push/subscriptions 200", "/api/push/subscriptions", { token, json: { endpoint } });
}

async function adminRoutes(ask: ReturnType<typeof recorder>, token: string, member: string, memberUid: string): Promise<void> {
    const admin = (subject: string, url: string, options: Ask = {}) => ask("admin", subject, `/api/admin/${url}`, { token, ...options });
    await admin("GET /api/admin/users 200", "users");
    await admin("GET /api/admin/users (not an admin) 403", "users", { token: member });
    await admin("GET /api/admin/users/:uid 200", `users/${memberUid}`);
    await admin("GET /api/admin/users/:uid 404", "users/00000000-0000-0000-0000-000000000000");
    const made = await admin("POST /api/admin/users 201", "users", { json: { email: "made@example.com", displayName: "Made", roles: ["support"] } });
    await admin("PUT /api/admin/users/:uid 200", `users/${textAt(made, "user.uid")}`, { json: { displayName: "Made Two" } });
    await admin("POST /api/admin/users/:uid/reset-password 200", `users/${textAt(made, "user.uid")}/reset-password`, { json: {} });
    await admin("DELETE /api/admin/users/:uid 200", `users/${textAt(made, "user.uid")}`);
    await admin("GET /api/admin/roles 200", "roles");
    await admin("POST /api/admin/roles 201", "roles", { json: { name: "reviewer", scopes: ["logs:read"] } });
    const key = await admin("POST /api/admin/api-keys 201", "api-keys", { json: { name: "ci", scopes: ["data:read"], rate_limit: 10, expires_at: "2099-01-01T00:00:00Z" } });
    const id = textAt(key, "key.id");
    await admin("GET /api/admin/api-keys 200", "api-keys");
    await admin("GET /api/admin/api-keys/:id 200", `api-keys/${id}`);
    await admin("PUT /api/admin/api-keys/:id 200", `api-keys/${id}`, { json: { name: "ci two" } });
    await admin("DELETE /api/admin/api-keys/:id 200", `api-keys/${id}`);
    await admin("GET /api/admin/api-keys/:id 404", "api-keys/00000000-0000-0000-0000-000000000000");
    await admin("GET /api/admin/cron 200", "cron");
    await admin("POST /api/admin/cron/:id/trigger 200", "cron/tidy/trigger", { opaque: ["log.result"] });
    await admin("GET /api/admin/cron/:id/logs 200", "cron/tidy/logs", { opaque: ["logs[].result"] });
}

type Frame = Record<string, unknown>;

/**
 * One caller's socket. `ask` sends a frame and records its answer; `next`
 * records the next frame of a type the server pushes. Frames of other types
 * that arrive meanwhile wait for the `next` that names them.
 */
async function socket(origin: string, caller: string, optIns: string[] = []) {
    const ws = new WebSocket(`${origin.replace("http", "ws")}/${optIns.length ? `?${SOCKET_OPT_IN_PARAM}=${optIns.join(",")}` : ""}`);
    const arrived: Frame[] = [];
    let wake = () => {};
    ws.on("message", data => { arrived.push(JSON.parse(String(data))); wake(); });
    await new Promise<void>((resolve, reject) => { ws.once("open", () => resolve()); ws.once("error", reject); });
    const take = async (subject: string, wanted: (frame: Frame) => boolean, shape: { opaque?: string[]; maps?: string[] }) => {
        const deadline = Date.now() + 5_000;
        let at = arrived.findIndex(wanted);
        while (at < 0) {
            if (Date.now() > deadline) throw new Error(`[${caller}] ${subject}: no such frame arrived, only ${JSON.stringify(arrived)}`);
            await new Promise<void>(resolve => { wake = resolve; setTimeout(resolve, 250); });
            at = arrived.findIndex(wanted);
        }
        const [frame] = arrived.splice(at, 1);
        seen.push({ section: "socket", subject: `${subject} -> ${String(frame.type)}`, caller, body: frame, ...shape });
    };
    let requests = 0;
    const send = (type: string, payload: Frame): string => {
        const requestId = `r${++requests}`;
        ws.send(JSON.stringify({ type, payload, requestId }));
        return requestId;
    };
    return {
        send,
        ask: async (type: string, payload: Frame, label = "") => {
            const requestId = send(type, payload);
            await take(`${type}${label ? ` (${label})` : ""}`, frame => frame.requestId === requestId
                || (payload.subscriptionId !== undefined && frame.subscriptionId === payload.subscriptionId), {});
        },
        next: (subject: string, type: string, maps: string[] = []) => take(subject, frame => frame.type === type, { maps }),
        close: () => ws.terminate()
    };
}

async function socketFrames(origin: string, caller: string, sdk: string, token: string): Promise<void> {
    const [refused, ws, other] = [await socket(origin, caller), await socket(origin, caller), await socket(origin, caller, [...SOCKET_OPT_INS])];
    try {
        await refused.ask("FETCH_COLLECTION", { path: "books" }, "signed out");
        await refused.ask("AUTHENTICATE", { token: "not-a-token", client: sdk }, "bad token");

        await ws.ask("AUTHENTICATE", { token, client: sdk });
        // This one opted in on its URL to everything a socket can, and is told so.
        await other.next("a socket that opted in", "hello");
        await other.ask("AUTHENTICATE", { token, client: sdk }, "a socket that opted in");
        await ws.ask("FETCH_COLLECTION", { path: "books", limit: 1 });
        await ws.ask("FETCH_COLLECTION", { path: "nothing" }, "unknown table");
        await ws.ask("FETCH_ONE", { path: "books", id: 1 });
        await ws.ask("COUNT", { path: "books" });
        await ws.ask("CHECK_UNIQUE_FIELD", { path: "books", name: "title", value: "Unheard of" });
        await ws.ask("SAVE", { path: "authors", id: 30, values: { id: 30, name: "Dee" }, status: "new" });
        await ws.ask("SAVE", { path: "authors", id: 30, values: { id: 30, name: null }, status: "existing" }, "invalid value");
        await ws.ask("NOT_A_FRAME", {}, "unknown type");

        await ws.ask("subscribe_collection", { path: "authors", limit: 10, subscriptionId: "list" });
        await ws.ask("subscribe_one", { path: "authors", id: 30, subscriptionId: "one" });
        await ws.ask("subscribe_collection", { path: "nothing", subscriptionId: "none" }, "unknown table");
        other.send("DELETE", { row: { path: "authors", id: 30 } });
        await other.next("DELETE", "DELETE_SUCCESS");
        await ws.next("a watched list changes", "collection_update");
        await ws.next("a watched row goes", "single_update");

        // Joining is not answered; a frame that needs it is, naming the channel.
        ws.send("broadcast", { channel: "room", event: "hi", payload: {} });
        await ws.next("broadcast (not joined)", "error");
        for (const channel of ["room", "kept"]) {
            ws.send("join_channel", { channel });
            other.send("join_channel", { channel });
        }
        other.send("presence_track", { channel: "room", state: { typing: true } });
        await ws.next("presence_track", "presence_diff", ["joins", "leaves"]);
        ws.send("presence_state", { channel: "room" });
        await ws.next("presence_state", "presence_state", ["presences"]);
        other.send("broadcast", { channel: "room", event: "hi", payload: { text: "hello" } });
        await ws.next("broadcast", "broadcast");
        other.send("broadcast", { channel: "kept", event: "hi", payload: { text: "hello" } });
        await ws.next("broadcast (a retained channel)", "broadcast");
        await other.next("broadcast (a retained channel, to its sender)", "broadcast_ack");
        ws.send("channel_history", { channel: "room" });
        await ws.next("channel_history (not retained)", "channel_history");
        ws.send("channel_history", { channel: "kept" });
        await ws.next("channel_history", "channel_history");
    } finally {
        for (const each of [refused, ws, other]) each.close();
    }
}

/**
 * `/health` and `/livez`, which the runtime's boot mounts beside the backend:
 * recorded from a boot of its own, up and with its database gone.
 */
async function healthRoutes(caller: string, sdk: string): Promise<void> {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "corabase-surface-boot-"));
    const env = { ...process.env };
    Object.assign(process.env, {
        NODE_ENV: "test",
        DATABASE_URL: "postgresql://surface@127.0.0.1:1/surface",
        JWT_SECRET: "surface-stand-jwt-secret-that-is-long-enough",
        LOG_LEVEL: "error"
    });
    const db = new PGlite();
    const connection = pgliteNodePg(db);
    const adapter = createPostgresAdapter({ connection, rls: { grants: "managed" } });
    bootSources = [{ key: "(default)", engine: "postgres", driverPackage: "@corabase/server-postgres", bootstrapper: adapterToBootstrapper(adapter, "(default)", true), connection: { db: connection } }];
    const { bootFromBundle } = await import("../../server/src/boot/boot");
    const runtime = await bootFromBundle({ zeroCode: true, bundleDir: directory, listen: false, handleSignals: false });
    try {
        const ask = recorder({ app: runtime.app }, caller, sdk);
        await ask("health", "GET /health 200", "/health");
        await ask("health", "GET /api/health 200", "/api/health");
        await ask("health", "GET /livez 200", "/livez");
        await db.close();
        await ask("health", "GET /health (database gone) 503", "/health");
    } finally {
        await runtime.shutdown();
        fs.rmSync(directory, { recursive: true, force: true });
        for (const name of Object.keys(process.env)) if (!(name in env)) delete process.env[name];
        Object.assign(process.env, env);
    }
}

describe("response shapes", () => {
    it("are what contracts/surfaces/responses.txt records", async () => {
        for (const [caller, sdk] of CALLERS) {
            const stand = await surfaceStand();
            try {
                const ask = recorder(stand, caller, sdk);
                const { admin, member, memberUid } = await authRoutes(stand, ask);
                await dataRoutes(ask, admin, member);
                await functionRoutes(ask, admin);
                await storageRoutes(ask, admin, caller);
                await metaRoutes(ask, admin);
                await adminRoutes(ask, admin, member, memberUid);
                await socketFrames(await stand.listen(), caller, sdk, admin);
            } finally {
                await stand.close();
            }
            await healthRoutes(caller, sdk);
        }
        expect(unexpected).toEqual([]);
        holdSurface("responses", seen);
    }, 180_000);
});
