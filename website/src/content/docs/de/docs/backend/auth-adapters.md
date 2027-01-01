---
sourceHash: 70b2bc11fe72a351
title: Benutzerdefinierte Auth-Adapter
sidebar_label: Benutzerdefinierte Auth-Adapter
description: Ersetzen Sie die integrierte Authentifizierung von Corabase durch Clerk, Firebase Auth oder Ihren eigenen Identity-Provider, indem Sie den AuthAdapter-Vertrag implementieren.
---

Corabase wird mit einer eigenen Authentifizierung ausgeliefert – [konfigurieren Sie sie hier](/docs/backend/authentication/). Diese Seite behandelt den anderen Fall: einen Identity-Provider, den Sie bereits betreiben oder für den Sie bereits bezahlen.

## Benutzerdefinierte Auth-Adapter

Corabase ermöglicht das vollständige Ersetzen des integrierten Authentifizierungssystems über eine modulare Authentifizierungsarchitektur. Dadurch wird die Authentifizierungsprüfung von der Datenbank und den REST/WebSocket-Schichten entkoppelt, was eine nahtlose Integration mit externen Providern wie **Clerk**, **Auth0**, **Firebase Auth** oder benutzerdefinierten JWT-Identity-Diensten ermöglicht.

### Der AuthAdapter-Vertrag

Sie können die `AuthAdapter`-Schnittstelle direkt implementieren, um die vollständige Kontrolle zu haben. Die Schnittstelle in gekürzter Form (die vollständige Definition mit den optionalen Hooks für Benutzerverwaltung und `transformAuthResponse` ist `AuthAdapter` in `@corabase/types`):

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

### Der Adapter bestimmt den Aufrufer überall

`verifyRequest` ist die einzige Stelle, an der das Backend abfragt, wer eine Anfrage gesendet hat. Die Daten- und Funktions-Routen fragen dies ab, ebenso wie `GET /api/schema/tables`, das OpenAPI-Dokument unter `/api/docs` und jede Admin-Oberfläche unter `/api/admin` (UI-Einstellungen, Live-Schema-Bearbeitung, der Schema-Editor, Cron, Logs, Backups und der Rest). Ein API-Schlüssel (`rk_`) oder ein Plattform-Token (`rpt_`) wird weiterhin von Corabase aufgelöst, bevor der Adapter abgefragt wird. Ein Credential, das der Adapter nicht erkennt, führt zu einem `401`, niemals als „Niemand“ interpretiert; eine Anfrage ohne Credentials gilt als „Niemand“, worauf der Schema-Endpunkt und das Dokument mit `401` antworten (außer bei `schemaTables.public`) und die Admin-Oberflächen immer mit `401` antworten. Die vom Adapter zurückgegebenen Rollen entscheiden darüber, wie der Aufrufer beschrieben wird und ob eine Admin-Oberfläche ihn zulässt (`403`, wenn ihm der entsprechende Scope fehlt). Wenn ein Adapter einen Fehler wirft, gilt dies als Zurückweisung des Aufrufers, niemals als `500`. Siehe [Schema](/docs/backend/endpoints/#schema).

`service` ist reserviert: Eine Anfrage handelt nur dann als `service`, wenn sie den als `serviceKey` übergebenen Schlüssel als `Authorization: Bearer <key>` vorlegt. Corabase erkennt diesen Schlüssel, bevor es Ihren Adapter aufruft, und gibt der Anfrage die Rolle `admin`. Jeder andere Aufrufer, den Ihr Adapter `service` nennt, wird abgewiesen. Ein Adapter darf `anonymous`, `anon` oder `default` antworten, aber kein gespeichertes Konto kann diese IDs haben.

Vor Version 0.31 prüften der Schema-Endpunkt, das Dokument und die Admin-Oberflächen nur das JWT des Frameworks, sodass ein Backend mit eigenem Adapter mit `500` antwortete und dessen Admin-Panel nicht geladen werden konnte.

### Die Payload des authentifizierten Benutzers

Unabhängig vom gewählten externen Authentifizierungsanbieter muss Ihr Adapter erfolgreiche Token-Überprüfungen in ein einheitliches `AuthenticatedUser`-Objekt auflösen. Der Corabase RLS Scope Injector bildet diese Werte innerhalb von Transaktionen direkt auf PostgreSQL-Sitzungsvariablen ab:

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

### Integrierter Supabase-Auth-Adapter (`createSupabaseAuthAdapter`)

Wenn Sie Corabase als Sidecar neben einer bestehenden Supabase-Datenbank betreiben (`cora init --beside-supabase`), liefert Corabase einen eigenen `createSupabaseAuthAdapter` mit, sodass weder `jose` noch handgeschriebene JWT-Middleware erforderlich sind.

Auf der Standard-Bundle-Runtime (`cora dev`, `cora start`, Docker oder Corabase Cloud `--db byodb`) setzen Sie lediglich die Umgebungsvariablen in `.env` – eine zusätzliche Codedatei ist nicht nötig:

```bash
SUPABASE_URL=https://xyzcompany.supabase.co
SUPABASE_ANON_KEY=eyJ...
# Optional — nur erforderlich, wenn Ihr Supabase-Projekt Benutzer-Tokens mit HS256 statt ES256/RS256-JWKS signiert:
SUPABASE_JWT_SECRET=your-supabase-jwt-secret
SUPABASE_ADMIN_USER_IDS=8f14e45f-ceea-467f-9a36-dedd4bea2543,c9f0f895-fb98-4b91-8f6c-2d1a5e7b3c40
```

In einem eigenen Backend mit `initializeCorabaseBackend` instanziieren Sie den Adapter direkt:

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

- **Kein Datenbank-Footprint:** Es werden weder `cora.users`- noch `cora.refresh_tokens`-Tabellen angelegt.
- **`auth.uid()`-Kompatibilität:** Die verifizierte `sub`-UUID bleibt unverändert als `user.uid` erhalten und passt zu Postgres-RLS-Policies mit `auth.uid()`, sobald `identity: "supabase"` in `backend/resources.ts` gesetzt ist.
- **Optionaler GoTrue-Anmelde-Proxy:** Mit `anonKey` (`SUPABASE_ANON_KEY`) werden `/api/auth/login`, `/refresh`, `/logout` und `/me` über Supabase GoTrue bereitgestellt, sodass `<CorabaseShell>` Benutzer mit ihren bestehenden Supabase-Zugangsdaten anmeldet und Refresh-Tokens in einem `HttpOnly`-Cookie speichert. Ohne `anonKey` werden ausschließlich Bearer-Tokens verifiziert.
- **Schutz vor Rechteausweitung:** Akzeptiert werden nur Tokens, deren `role` `authenticated` ist: weder die `anon`- und `service_role`-API-Schlüssel noch ein Benutzer, dem Sie eine andere Datenbankrolle gegeben haben, da jede Anfrage hier als `authenticated` läuft. Rollen werden ausschließlich aus serverseitig kontrollierten `app_metadata` (`roles` / `role`), `adminUserIds`, `defaultRoles` und `resolveRoles` gelesen – niemals aus vom Benutzer beschreibbaren `user_metadata`.
- **Wer nie Administrator wird:** `admin` in `app_metadata` wird ignoriert, weil die App, die es geschrieben hat, den Administrator eines einzelnen Mandanten meinen kann; benennen Sie Administratoren in `adminUserIds` oder ordnen Sie sie in `resolveRoles` zu. `defaultRoles` (`AUTH_DEFAULT_ROLE`) darf `admin` nicht enthalten, da sonst jeder, der sich registrieren kann, diese Rolle hätte. Das Token einer anderen App, die ein Benutzer über Ihr Supabase-Projekt autorisiert hat (OAuth, mit `client_id`), wird abgewiesen. `requireMfaForAdmin: true` (`SUPABASE_ADMIN_REQUIRE_MFA=true`) vergibt `admin` außerdem nur an eine Sitzung, die einen zweiten Faktor bestanden hat.

---

### Schnelle Integration über `createCustomAuthAdapter`

Für Standardszenarien (wie die Validierung von JWTs eines Drittanbieterdienstes) können Sie das Hilfsprogramm `createCustomAuthAdapter` verwenden. Dieses Hilfsprogramm übernimmt Standardwerte für Capabilities und implementiert die WebSocket-Token-Validierung standardmäßig, indem es Ihre `verifyRequest`-Implementierung umschließt.

#### Beispiel: Integration mit Clerk

Um ein Corabase-Backend mit **Clerk** zu verbinden, können Sie Clerk-JWT-Tokens mithilfe des JSON Web Key Set (JWKS) von Clerk verifizieren:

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

#### Beispiel: Integration mit Firebase Auth

So überprüfen Sie Firebase-Auth-Tokens mithilfe der öffentlichen Zertifikate von Firebase:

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

#### Der clientseitige Teil

Der Adapter verifiziert das Token des Anbieters; der Client muss es senden. Übergeben Sie dem Corabase-Client einmalig einen Getter dafür:

```typescript
client.setAuthTokenGetter(() => clerk.session?.getToken() ?? Promise.resolve(null));
```

Bei Firebase Auth lautet der Getter `() => auth.currentUser?.getIdToken() ?? Promise.resolve(null)`. Der Client ruft ihn bei jeder HTTP-Anfrage und jedes Mal ab, wenn sich der Realtime-Socket authentifiziert, sodass Live-Queries unter demselben Benutzer wie REST-Aufrufe ausgeführt werden. Im Admin-Panel legen Sie dies auf dem Client fest, den Sie an `<Corabase client>` übergeben. Siehe [Ihr eigener Auth-Provider](/docs/sdk/your-own-auth-provider/).

---

### Einbinden von Auth-Routen und Panel-Aktionen

Wenn Ihr benutzerdefinierter Auth-Provider das Einbinden von Weiterleitungsendpunkten erfordert (wie OAuth-Callback-Routen oder SAML-Login-Schleifen), implementieren Sie die Methode `createAuthRoutes` in Ihrem Adapter:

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

Wenn Sie CRUD-Operationen für Benutzer direkt im Panel ermöglichen möchten, implementieren Sie den `userManagement`-Helper innerhalb der Adapter-Optionen, der Hooks für `listUsers`, `getUserById`, `createUser`, `updateUser`, `deleteUser`, `getUserRoles` und `setUserRoles` bereitstellt.

## Nächste Schritte

- **[Authentifizierung](/docs/backend/authentication/)** — die Konfiguration des integrierten Providers
- **[Endpunkte und Tokens](/docs/backend/auth-endpoints/)** — die Routen, die ein Adapter bedienen muss
- **[Sicherheitsregeln (RLS)](/docs/collections/security-rules/)** — wofür die vom Adapter zurückgegebenen Claims verwendet werden
