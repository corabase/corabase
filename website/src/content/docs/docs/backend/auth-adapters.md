---
title: Custom auth adapters
sidebar_label: Custom auth adapters
description: Replace Corabase's built-in authentication with Clerk, Firebase Auth or your own identity provider by implementing the AuthAdapter contract.
---

Corabase ships its own authentication — [configure it here](/docs/backend/authentication/). This page is the other case: an identity provider you already run, or already pay for.

## Custom Auth Adapters

Corabase allows complete replacement of the built-in authentication system via a pluggable authentication architecture. This decouples authentication verification from the database and REST/WebSocket layers, enabling seamless integration with external providers such as **Clerk**, **Auth0**, **Firebase Auth**, or custom JWT identity services.

### The AuthAdapter Contract

You can implement the `AuthAdapter` interface directly for complete control. The interface, abridged (the full definition, with the optional user-administration and `transformAuthResponse` hooks, is `AuthAdapter` in `@corabase/types`):

```typescript
import { Hono } from "hono";
import type { HonoEnv } from "@corabase/server";
import { AuthenticatedUser, AuthAdapterCapabilities, UserManagementAdapter, UserCreationPrepareResult, UserCreationFinalizeResult } from "@corabase/types";

export interface AuthAdapter {
  /** Unique identifier for this auth adapter (e.g., "clerk", "custom") */
  readonly id: string;

  /**
   * Verifies an incoming HTTP request and returns the authenticated user payload.
   * Called by Hono authentication middleware on every REST endpoint.
   */
  verifyRequest(request: Request): Promise<AuthenticatedUser | null>;

  /**
   * Verifies a raw token string (e.g. for WebSocket connection handshake phase 1).
   * If omitted, a synthetic request is automatically constructed.
   */
  verifyToken?(token: string): Promise<AuthenticatedUser | null>;

  /**
   * The identity an account would carry right now, with no credential.
   * Without it, a request that impersonates another user is refused.
   */
  resolveUser?(uid: string): Promise<AuthenticatedUser | null>;

  /** Optional user management operations (CRUD) for the panel */
  userManagement?: UserManagementAdapter;

  /** Optional: Mount adapter-specific custom public routes (e.g. callback paths) */
  createAuthRoutes?(): Hono<any, any, any> | undefined;

  /** Optional: Mount adapter-specific admin-only routes */
  createAdminRoutes?(): Hono<any, any, any> | undefined;

  /** Advertise supported capabilities (to customize what the panel shows) */
  getCapabilities(): AuthAdapterCapabilities | Promise<AuthAdapterCapabilities>;

  /** Lifecycle hooks called during backend start and graceful shutdown */
  initialize?(): Promise<void>;
  destroy?(): Promise<void>;

  /** Custom user lifecycle hooks (e.g., hash passwords before users-table writes) */
  prepareUserCreation?(
    values: Record<string, unknown>,
    collectionAuth?: unknown
  ): Promise<UserCreationPrepareResult>;

  finalizeUserCreation?(
    entity: { id: string; values: Record<string, unknown> },
    clearPassword?: string
  ): Promise<UserCreationFinalizeResult>;

  /** Static service key to bypass checks for server-to-server calls */
  serviceKey?: string;
}
```

### The adapter decides the caller everywhere

`verifyRequest` is the one place the backend asks who sent a request. The data
and functions routes ask it, and so do `GET /api/schema/tables`, the OpenAPI
document at `/api/docs` and every admin surface under `/api/admin` (UI
preferences, live schema editing, the schema editor, cron, logs, backups and
the rest). An API key (`rk_`) or a platform token (`rpt_`) is still resolved by
Corabase before the adapter is asked. A credential the adapter does not
recognise is a `401`, never read as nobody; a request with no credential is
nobody, which the schema endpoint and the document answer `401` (unless
`schemaTables.public`) and the admin surfaces always answer `401`. The roles
the adapter returns decide what the caller is described and whether an admin
surface admits them (`403` when they lack its scope). An adapter that throws is
the caller's refusal, never a `500`. See [Schema](/docs/backend/endpoints/#schema).

`service` is reserved: a request acts as it only by presenting the key passed as
`serviceKey`, as `Authorization: Bearer <key>`. Corabase recognises that key before it calls
your adapter and gives the request the `admin` role. Any other caller your adapter names
`service` is refused. An adapter may answer `anonymous`, `anon` or `default`, but no stored
account can have those ids.

Before 0.31 the schema endpoint, the document and the admin surfaces checked
only the framework's JWT, so a backend with its own adapter answered them `500`
and its admin panel did not load.

### The Authenticated User Payload

Regardless of the external authentication provider chosen, your adapter must resolve successful token verifications to a uniform `AuthenticatedUser` object. The Corabase RLS Scope Injector maps these values directly to PostgreSQL session variables inside transactions:

```typescript
export interface AuthenticatedUser {
  uid: string;                    // Maps to pg local 'app.uid' -> cora.uid()
  email: string;                  // User email address
  displayName?: string | null;    // Optional display name
  photoUrl?: string | null;        // Optional avatar URL
  roles: string[];                // Maps to pg local 'app.user_roles' -> cora.roles()
  isAdmin: boolean;               // Informational: authorization reads `roles` (give the `admin` role)
  isAnonymous?: boolean;          // A guest session. Maps to 'app.is_anonymous' -> cora.is_anonymous()
  rawToken?: string;              // The original token string (for downstream forwarding)
  claims?: Record<string, any>;   // Custom claims/metadata (available in cora.jwt())
  scopes?: string[];              // Narrower than the user's roles (set for an API key)
}
```

---

### Built-in Supabase Auth Adapter (`createSupabaseAuthAdapter`)

When running Corabase as a sidecar beside an existing Supabase database (`cora init --beside-supabase`), Corabase ships a first-party `createSupabaseAuthAdapter` so you do not need `jose` or hand-rolled JWT middleware.

On the stock bundle runtime (`cora dev`, `cora start`, Docker, or Corabase Cloud `--db byodb`), set the environment variables in `.env` and no code file is needed:

```bash
SUPABASE_URL=https://xyzcompany.supabase.co
SUPABASE_ANON_KEY=eyJ...
# Optional — only needed if your Supabase project signs user tokens with HS256 instead of ES256/RS256 JWKS:
SUPABASE_JWT_SECRET=your-supabase-jwt-secret
SUPABASE_ADMIN_USER_IDS=8f14e45f-ceea-467f-9a36-dedd4bea2543,c9f0f895-fb98-4b91-8f6c-2d1a5e7b3c40
```

In a custom backend calling `initializeCorabaseBackend`, instantiate the adapter directly:

```typescript
import { createSupabaseAuthAdapter } from "@corabase/server";

const supabaseAuth = createSupabaseAuthAdapter({
    supabaseUrl: process.env.SUPABASE_URL!,
    anonKey: process.env.SUPABASE_ANON_KEY,
    jwtSecret: process.env.SUPABASE_JWT_SECRET,
    adminUserIds: ["8f14e45f-ceea-467f-9a36-dedd4bea2543"],
    defaultRoles: ["staff"],
    serviceKey: process.env.CORABASE_SERVICE_KEY
});
```

- **Zero database footprint:** No `cora.users` or `cora.refresh_tokens` tables are created.
- **`auth.uid()` compatibility:** The verified `sub` UUID is preserved verbatim as `user.uid`, matching Postgres RLS policies written against `auth.uid()` when paired with `identity: "supabase"` in `backend/resources.ts`.
- **Optional GoTrue sign-in proxy:** Providing `anonKey` (`SUPABASE_ANON_KEY`) mounts `/api/auth/login`, `/refresh`, `/logout`, and `/me` backed by Supabase GoTrue so `<CorabaseShell>` signs users in with their existing Supabase credentials and stores refresh tokens in an `HttpOnly` cookie. Omit `anonKey` to verify Bearer tokens only.
- **Privilege-escalation safety:** Only tokens whose `role` is `authenticated` are accepted: not the `anon` and `service_role` API keys, and not a user you gave another database role, since every request here runs as `authenticated`. Roles are read only from server-controlled `app_metadata` (`roles` / `role`), `adminUserIds`, `defaultRoles`, and `resolveRoles` — never from user-writable `user_metadata`.
- **Who is never an administrator:** `admin` in `app_metadata` is ignored, because the app that wrote it may mean the admin of one tenant; name administrators in `adminUserIds`, or map them in `resolveRoles`. `defaultRoles` (`AUTH_DEFAULT_ROLE`) cannot include `admin`, since anybody who can sign up would hold it, and the token of another app a user has authorized through your Supabase project (OAuth, with a `client_id`) is refused. `requireMfaForAdmin: true` (`SUPABASE_ADMIN_REQUIRE_MFA=true`) also gives `admin` only to a session that has passed a second factor.

---

### Quick Integration via `createCustomAuthAdapter`

For standard scenarios (such as validating JWTs from a third-party service), you can use the `createCustomAuthAdapter` utility. This utility handles capabilities defaults and implements WebSocket token validation out-of-the-box by wrapping your `verifyRequest` implementation.

#### Example: Integrating with Clerk

To connect a Corabase backend with **Clerk**, you can verify Clerk JWT tokens using Clerk's JSON Web Key Set (JWKS):

```typescript no-verify
import { initializeCorabaseBackend } from "@corabase/server";
import { createCustomAuthAdapter } from "@corabase/server";
import { createRemoteJWKSet, jwtVerify } from "jose";

// Clerk JWKS URL
const CLERK_JWKS_URL = "https://clerk.your-domain.com/.well-known/jwks.json";
const JWKS = createRemoteJWKSet(new URL(CLERK_JWKS_URL));

const clerkAuthAdapter = createCustomAuthAdapter({
    serviceKey: process.env.CORABASE_SERVICE_KEY,
    verifyRequest: async (request) => {
        const authHeader = request.headers.get("Authorization");
        const token = authHeader?.replace("Bearer ", "");
        if (!token) return null;

        try {
            // Verify Clerk JWT token against JWKS
            const { payload } = await jwtVerify(token, JWKS);
            
            const metadata = payload.metadata as Record<string, unknown> | undefined;
            const roles = Array.isArray(metadata?.roles) ? metadata.roles as string[] : [];
            
            return {
                uid: payload.sub!,
                email: (payload as Record<string, unknown>).email as string || "",
                displayName: (payload as Record<string, unknown>).name as string || null,
                roles: roles,
                isAdmin: roles.includes("admin"),
                claims: payload as Record<string, unknown>
            };
        } catch (error) {
            console.error("Clerk token verification failed:", error);
            return null; // Fail-closed
        }
    },
    capabilities: {
        hasBuiltInAuthRoutes: false, // Login is managed by Clerk UI
        emailPasswordLogin: false,
        registrationEnabled: false,
        passwordReset: false,
        profileUpdate: false,
        sessionManagement: false
    }
});

const backend = await initializeCorabaseBackend({
    auth: clerkAuthAdapter,
    // ...
});
```

#### Example: Integrating with Firebase Auth

To verify Firebase Auth tokens using Firebase's public certificates:

```typescript no-verify
import { initializeCorabaseBackend } from "@corabase/server";
import { createCustomAuthAdapter } from "@corabase/server";
import { createRemoteJWKSet, jwtVerify } from "jose";

const FIREBASE_JWKS_URL = "https://www.googleapis.com/robot/v1/metadata/jwk/securetoken@system.gserviceaccount.com";
const JWKS = createRemoteJWKSet(new URL(FIREBASE_JWKS_URL));
const FIREBASE_PROJECT_ID = "my-firebase-project-id";

const firebaseAuthAdapter = createCustomAuthAdapter({
    serviceKey: process.env.CORABASE_SERVICE_KEY,
    verifyRequest: async (request) => {
        const authHeader = request.headers.get("Authorization");
        const token = authHeader?.replace("Bearer ", "");
        if (!token) return null;

        try {
            const { payload } = await jwtVerify(token, JWKS, {
                issuer: `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`,
                audience: FIREBASE_PROJECT_ID
            });

            const roles = Array.isArray((payload as Record<string, unknown>).roles) ? (payload as Record<string, unknown>).roles as string[] : [];

            return {
                uid: payload.sub!,
                email: (payload as Record<string, unknown>).email as string || "",
                displayName: (payload as Record<string, unknown>).name as string || null,
                photoUrl: (payload as Record<string, unknown>).picture as string || null,
                roles: roles,
                isAdmin: roles.includes("admin"),
                claims: payload as Record<string, unknown>
            };
        } catch (error) {
            console.error("Firebase token verification failed:", error);
            return null;
        }
    }
});

const backend = await initializeCorabaseBackend({
    auth: firebaseAuthAdapter,
    // ...
});
```

#### The client half

The adapter verifies the provider's token; the client has to send it. Give the
Corabase client a getter for it, once:

```typescript
client.setAuthTokenGetter(() => clerk.session?.getToken() ?? Promise.resolve(null));
```

With Firebase Auth the getter is
`() => auth.currentUser?.getIdToken() ?? Promise.resolve(null)`. The client
asks it for every HTTP request and every time the realtime socket
authenticates, so live queries run as the same user as REST calls. In the
admin panel, set it on the client you pass to `<Corabase client>`. See
[Your Own Auth Provider](/docs/sdk/your-own-auth-provider/).

---

### Mounting Auth Routes and Panel Actions

If your custom auth provider requires mounting redirect endpoints (like OAuth callback routes or SAML login loops), implement the `createAuthRoutes` method on your adapter:

```typescript
const myOauthAdapter: AuthAdapter = {
    id: "custom-oauth",
    verifyRequest: async (req) => ({
        // validate the token, then return the caller
        uid: "…",
        email: "user@example.com",
        roles: [],
        isAdmin: false
    }),
    getCapabilities: () => ({
        hasBuiltInAuthRoutes: true,
        emailPasswordLogin: false,
        registrationEnabled: false,
        passwordReset: false,
        adminPasswordReset: false,
        sessionManagement: false,
        profileUpdate: false,
        emailVerification: false,
        magicLink: false,
        anonymousLogin: false,
        enabledProviders: []
    }),
    createAuthRoutes: () => {
        const app = new Hono<HonoEnv>();
        
        // Mounted automatically under /api/auth/callback
        app.get("/callback", async (c) => {
            const code = c.req.query("code");
            // Exchange code for provider tokens and set cookies/redirect
            return c.redirect("/dashboard");
        });
        
        return app;
    }
};
```

If you wish to allow user CRUD operations directly inside the panel, implement the `userManagement` helper within the adapter options, which provides hooks for `listUsers`, `getUserById`, `createUser`, `updateUser`, `deleteUser`, `getUserRoles` and `setUserRoles`.

## Next Steps

- **[Authentication](/docs/backend/authentication/)** — the built-in provider's configuration
- **[Endpoints and tokens](/docs/backend/auth-endpoints/)** — the routes an adapter has to satisfy
- **[Security Rules (RLS)](/docs/collections/security-rules/)** — what the claims an adapter returns are used for
