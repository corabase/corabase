# One `requireAuth` and one `requireAdmin`: a proposal (WP5, decision 9)

Not built. This needs Francesco's yes before any code changes. The behaviour described below is pinned by `packages/server/test/guard-pairs-pinned.test.ts`.

## What each one does today

**Root (`@corabase/server`, `src/auth/middleware.ts`).** `requireAuth` moves on if a user is already on the context, for example one set by `queryTokenAuth` or an API-key pre-auth. Otherwise it reads the `Authorization: Bearer` header and verifies the JWT with the request's backend (`services.jwt`), falling back to the process default. A missing or bad token gets 401 and a valid one sets `user`. It does not check the service key, API keys, revocation or live roles: `createRequireAuth({ serviceKey, resolveRoles, revocationRepo })` adds those, and the admin gate uses it. `requireAdmin` verifies nothing. It reads `user`, answers 401 when there is none (even with a valid token), and answers 403 when the user lacks the `admin` role.

**`/functions` (`src/functions/guards.ts`).** There is no crypto, so the entry point stays edge-portable. Both guards read the identity the functions router's auth middleware already resolved. If a user is present they pass (`requireAdmin` also checks the role). If the identity was resolved as anonymous (`driver` set, no `user`) they answer 401. If nothing resolved it they answer `500 AUTH_MIDDLEWARE_MISSING`, whatever token was sent.

**Where they agree, and where they don't.** Inside the functions router they give the same answer for every request: the router's middleware has already accepted or refused the token. On a plain mount they split. The root verifies the token; the `/functions` guard refuses with a 500. That is why the `/functions` guard can never stand in under the root name: every route the server mounts would lose token verification.

## The proposed single design

There would be one implementation of each guard, in `/functions`, and the root would re-export it. The guard still does no crypto. When nothing has resolved the identity, it asks a **verifier the host provides** instead of giving up:

1. A user is already on the context: pass (`requireAdmin` checks the role).
2. The identity was resolved as anonymous: 401.
3. Nothing resolved it, but a verifier is reachable: run it. The verifier is the same middleware the host uses today on that route (JWT by the request's backend; on admin surfaces also the service key, revocation and live roles). No header or a bad token gets 401. A valid token sets `user` and the guard continues at step 1. The verifier is found first on `c.get("services")`, which every route the server mounts already carries (`provideServices`). Failing that, it is found on a per-process slot (`Symbol.for`, like the `corabase` singleton) that `initializeCorabaseBackend`, `setDefaultBackend` and `configureJwt` fill.
4. No verifier anywhere: `500 AUTH_MIDDLEWARE_MISSING`.

Every route the server mounts keeps verifying tokens, because it always reaches step 3 with its own backend's verifier. The verifier lives in Node-only host code, so `/functions` stays portable: on an edge host with no verifier installed, step 4 is today's answer.

## What changes for callers

- On routes the server mounts and inside functions: nothing. The pinned "with the functions router" rows are unchanged.
- A function app mounted directly on your own Node server, in a process that has a backend or `configureJwt`: today 500, then a verified token. This is more permissive, but it is real verification.
- Root `requireAdmin` alone, without `requireAuth` in front: today 401 even for a valid admin token; then it verifies and admits. `requireAuth, requireAdmin` keeps working as written.
- A plain mount with no backend and no `configureJwt`: root `requireAuth` goes from a JWT-not-configured failure to `500 AUTH_MIDDLEWARE_MISSING`.
- The 401 message strings converge on one wording; the codes (`UNAUTHORIZED`, `FORBIDDEN`) stay.

## Risks

- **A hidden per-process verifier.** The process slot is global state. Two backends in one process must each verify with their own keys, so `services` must always win over the slot, and a test should prove a token from backend A is refused on backend B's routes.
- **Bundle copies.** The root bundle and the `/functions` bundle are separate builds, so the slot has to be keyed with `Symbol.for`, or one copy would see no verifier and answer 500.
- **The wrong verifier strength.** Today the admin gate re-reads roles and revocation, while plain `requireAuth` trusts the token's claims. The verifier must be the route's own, never a weaker default, or a demoted admin keeps access until the token expires.
- **Behaviour on the frozen root.** The plain-mount rows of the pinned test change for `requireAdmin` and for an unconfigured process. Each needs a changelog line under Changed.
- **Portability gate.** The guard may only call the verifier through a type it imports as a type. `check:portable-core` and `portability.test.ts` must stay green.
