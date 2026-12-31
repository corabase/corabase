import * as dotenv from "dotenv";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
// `z` comes from the runtime, not from "zod". `loadEnv({ extend })` composes the
// schema below with the framework's, and zod recognises a `.default()` by class
// identity — so a schema built against a second copy is not merged, it is
// rejected field by field. The ejected server then dies at boot on a raw
// ZodError naming SMTP_PORT, SMTP_SECURE and APP_NAME, every one of which has a
// default and none of which the operator set.
//
// This file imported from "zod" between 0.17.3 and 0.19.0, because the version
// an ejected project pinned did not publish `z` and a template may only import
// what its pinned version exports (`pnpm check:templates`). 0.18.0 published it;
// the workaround outlived its reason and became the defect it was written to
// avoid, in every project ejected on 0.18.0, 0.18.1 or 0.19.0.
import { loadEnv, z } from "@corabase/server";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/**
 * Locate the project's `.env` by walking up the directory tree.
 *
 * A fixed relative path can't work in both modes: in dev this file runs from
 * source at `backend/src/env.ts`, but the compiled output lives at
 * `backend/dist/src/env.js` — one directory deeper — so
 * `../../.env` points at a file that doesn't exist in production. Walking up
 * finds the root `.env` from either location.
 */
function findEnvFile(startDir: string): string | undefined {
    let dir = startDir;
    while (true) {
        const candidate = path.join(dir, ".env");
        if (fs.existsSync(candidate)) return candidate;
        const parent = path.dirname(dir);
        if (parent === dir) return undefined;
        dir = parent;
    }
}

// `cora start` sets DOTENV_CONFIG_PATH to the project's .env; honor it first,
// then fall back to searching up from this file. When neither is found (e.g. a
// production host that injects env vars directly), skip dotenv entirely and let
// the real process environment flow through.
const envPath = process.env.DOTENV_CONFIG_PATH || findEnvFile(__dirname);
if (envPath && fs.existsSync(envPath)) {
    dotenv.config({ path: envPath, quiet: true });
}

// Blank is unset: `NAME=` is how a .env declares a variable it does not set.
const blankIsUnset = (value: unknown) => (typeof value === "string" && value.trim() === "" ? undefined : value);
/** `a, b` as `["a", "b"]`; unset is an empty list. */
const split = (value: unknown) => String(value ?? "").split(",").map(part => part.trim()).filter(Boolean);
const text = z.string().optional();
/** Off unless `true`. */
const off = z.enum(["true", "false", ""]).default("false").transform(v => v === "true");
/** On unless `false`. */
const on = z.enum(["true", "false", ""]).default("true").transform(v => v !== "false");

// The settings the managed runtime read for this project, under the same names
// and with the same defaults, so ejecting turns none of them off. `index.ts`
// passes each one on. Delete what you do not use, and add your own.
export const env = loadEnv({
    extend: z.object({
        // Email
        SMTP_HOST: text,
        SMTP_PORT: z.preprocess(blankIsUnset, z.coerce.number().default(587)),
        SMTP_SECURE: off,
        SMTP_USER: text,
        SMTP_PASS: text,
        SMTP_FROM: text,
        SMTP_NAME: text,
        APP_NAME: z.string().default("Corabase"),
        EMAIL_LOGO_URL: text,
        MAGIC_LINK_URL: text,

        // Sign-in
        AUTH_REQUIRE: on,
        AUTH_ALLOW_USER_LOOKUP: off,
        AUTH_MAGIC_LINK: off,
        AUTH_MAGIC_LINK_CREATES_USERS: off,
        AUTH_EMAIL_OTP: off,
        AUTH_REQUIRE_EMAIL_VERIFICATION: off,
        AUTH_REFRESH_TOKEN_REUSE: z.preprocess(blankIsUnset, z.enum(["reject", "revoke-session"]).optional()),
        AUTH_COOKIE_SAME_SITE: z.preprocess(blankIsUnset, z.enum(["Strict", "Lax", "None"]).default("Lax")),
        AUTH_COOKIE_SECURE: on,
        AUTH_DEFAULT_ROLE: text,
        // Sign-in against an existing Supabase project, in place of Corabase's own accounts.
        SUPABASE_URL: z.preprocess(blankIsUnset, z.string().url().optional()),
        SUPABASE_ANON_KEY: text,
        SUPABASE_JWT_SECRET: text,
        SUPABASE_ADMIN_USER_IDS: z.preprocess(split, z.array(z.string())),
        SUPABASE_ADMIN_REQUIRE_MFA: off,
        CAPTCHA_PROVIDER: z.preprocess(blankIsUnset, z.enum(["turnstile", "hcaptcha"]).optional()),
        CAPTCHA_SECRET: text,
        CAPTCHA_ROUTES: z.preprocess(split, z.array(z.enum(["register", "login", "forgotPassword", "magicLink", "emailOtp"]))),

        // Sign-in providers. Google's two are in the base schema.
        GITHUB_CLIENT_ID: text,
        GITHUB_CLIENT_SECRET: text,
        MICROSOFT_CLIENT_ID: text,
        MICROSOFT_CLIENT_SECRET: text,
        LINKEDIN_CLIENT_ID: text,
        LINKEDIN_CLIENT_SECRET: text,
        FACEBOOK_CLIENT_ID: text,
        FACEBOOK_CLIENT_SECRET: text,
        TWITTER_CLIENT_ID: text,
        TWITTER_CLIENT_SECRET: text,
        DISCORD_CLIENT_ID: text,
        DISCORD_CLIENT_SECRET: text,
        GITLAB_CLIENT_ID: text,
        GITLAB_CLIENT_SECRET: text,
        BITBUCKET_CLIENT_ID: text,
        BITBUCKET_CLIENT_SECRET: text,
        SLACK_CLIENT_ID: text,
        SLACK_CLIENT_SECRET: text,
        SPOTIFY_CLIENT_ID: text,
        SPOTIFY_CLIENT_SECRET: text,
        APPLE_CLIENT_ID: text,
        APPLE_BUNDLE_IDS: z.preprocess(split, z.array(z.string())),
        APPLE_TEAM_ID: text,
        APPLE_KEY_ID: text,
        APPLE_PRIVATE_KEY: text,

        // Storage. The buckets themselves are read by `resolveStorageSources`.
        STORAGE_PUBLIC_READ: off,
        STORAGE_ALLOW_ANY_AUTHENTICATED: off,
        STORAGE_RENDITION_CACHE: off,
        STORAGE_DOWNLOAD_TOKEN_TTL: z.preprocess(blankIsUnset, z.coerce.number().int().min(1).max(604800).optional()),

        // The API
        CORABASE_BASE_PATH: z.string().default("/api"),
        CORABASE_PUSH: off,
        CORABASE_HISTORY: on,
        CORABASE_COMPRESSION: on,
        CORABASE_MAX_BODY_SIZE: z.preprocess(blankIsUnset, z.coerce.number().int().nonnegative().optional()),
        CORABASE_ENABLE_SWAGGER: z.enum(["true", "false", ""]).optional().transform(v => (v ? v === "true" : undefined)),
        CORABASE_REQUIRE_FILES_LOADED: off,
        CORABASE_HSTS_INCLUDE_SUBDOMAINS: off,
        CORABASE_SERVE_STATIC: on
    })
});
