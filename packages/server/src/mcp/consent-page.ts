/**
 * The one screen a person sees in the whole OAuth flow.
 *
 * Self-contained HTML with no build step, no framework and no external asset.
 * It is served by the backend, which may be running with no frontend deployed
 * at all — a `runtimeMode: managed` API pod has no bundle to link a stylesheet
 * out of — and a consent screen that renders unstyled or half-loaded is one
 * people click through without reading.
 *
 * What it must get right, in order of how badly it goes wrong:
 *
 *  1. **Name the client, and make clear it is not us.** The single most common
 *     OAuth phishing shape is a consent screen that looks like the provider's
 *     own login and mentions the third party in small print. The client's name
 *     is attacker-controlled — anyone may register — so it is escaped, length-
 *     capped, and always rendered as a quoted, untrusted string.
 *  2. **Say what is being granted in words**, not scope identifiers. `data:read`
 *     means nothing to the person deciding.
 *  3. **Say what is NOT being granted.** The interesting property of this
 *     integration is that the grant cannot exceed the user's own access, and
 *     stating it is what makes the decision an informed one.
 *
 *  4. **Promise only what the system keeps.** This screen briefly said "You can
 *     revoke this at any time" while nothing user-facing could revoke anything.
 *     It says it again now that `DELETE ${basePath}/oauth/grants/:clientId`
 *     exists — and says *where*, because "at any time" with no route to it is
 *     the sentence that makes saying yes feel safe while meaning nothing.
 *  5. **Never post the password anywhere but the existing login endpoint.**
 *     The form below sends credentials to `${basePath}/auth/login` and nowhere
 *     else; this file's own endpoint receives only the resulting session token.
 *  6. **Say where the code goes.** Registration is open by default and the
 *     client name is the registrant's to choose, so "“Claude” wants access"
 *     can be anyone. The redirect host cannot, and the page names it.
 *  7. **Let every account that can sign in consent.** An account with a second
 *     factor finishes here through the existing MFA routes. Someone already
 *     signed in to this app's own frontend in this browser — with Google,
 *     GitHub, an email link or a password — consents as that account (see
 *     `refreshUrl`). An account with only a social sign-in and no session here
 *     is told to sign in to the app first, or how to get a password, rather
 *     than shown an error it cannot act on.
 *  8. **Refuse to be framed.** See {@link consentPageHeaders} — a consent screen
 *     that can be iframed is a consent screen an attacker can have clicked.
 */

import { AUTH_FLOW_HEADER } from "@corabase/types";

export interface ConsentPageParams {
    clientName: string;
    scope: string;
    scopeDescriptions: { scope: string; description: string }[];
    /** The signed authorization request, posted back untouched. */
    requestToken: string;
    /** The existing auth endpoint the sign-in form posts to. */
    loginUrl: string;
    /**
     * The existing MFA routes (`POST /auth/mfa/challenge` and
     * `/auth/mfa/challenge/verify`). An account with a verified factor answers
     * the login with `MFA_REQUIRED` and a pending token; the page opens a
     * challenge with it and posts the code, which is where that account's
     * session is minted. Without this step such an account could never consent.
     */
    mfaChallengeUrl: string;
    mfaVerifyUrl: string;
    /**
     * The existing `GET /auth/mfa/factors`. A session this browser already has
     * may be one that never presented the account's second factor, which the
     * decision refuses; the page asks here, and takes the code first.
     */
    mfaFactorsUrl?: string;
    /**
     * The existing `POST /auth/refresh`, on this same origin. It is how the
     * page finds the account this app's own frontend is signed in with, and
     * offers to consent as it, so that an account which signs in with Google
     * or GitHub consents without a password. The frontend keeps its session in
     * one of two places:
     *
     * - in the HttpOnly refresh cookie, the default. The page asks on load, as
     *   the SDK does on every load (`{ "probe": true }`): the answer names the
     *   account, and carries an access token for it. A sign-out the SDK has yet
     *   to tell the server about (`corabase_signed_out`) is still a sign-out.
     * - in the SDK's `corabase_auth` in `localStorage`. Nothing is sent before
     *   the press; an expired session is then renewed here, and the renewed
     *   pair handed back to the frontend's storage.
     *
     * Either way the grant is made on Allow, never before, and only as the
     * account on the screen: when another one has signed in since, that one is
     * shown and has to be allowed itself.
     */
    refreshUrl?: string;
    /**
     * Where the authorization code goes once the person allows.
     *
     * The client's name is free text anyone may register, so it proves nothing;
     * the redirect URI is the one fact on this screen an attacker cannot make
     * look like someone else's without owning that host. It is shown, as a
     * host, with a plain statement that this server has not verified it.
     */
    redirectUri: string;
    /** Where the decision is posted. */
    decisionUrl: string;
    /** The canonical resource, shown so the user can see which person this is. */
    resource: string;
    /**
     * A per-response nonce for the inline script.
     *
     * The page carries its own behaviour inline — it has no build step and no
     * asset host to load from — so a CSP that forbids inline script would
     * forbid the page. A nonce keeps the policy strict for everything the page
     * did NOT emit, which is the part an injection would need.
     */
    nonce: string;
}

/**
 * The headers a consent screen must carry.
 *
 * `frame-ancestors 'none'` and `X-Frame-Options` are the ones that matter, and
 * they were missing. A consent screen is the single page in an OAuth flow that
 * must not be frameable: an attacker who can iframe it, make it transparent and
 * float a button under the user's cursor gets "Allow" pressed for a client they
 * registered — clickjacking, with the prize being the victim's data. The user
 * sees nothing, because the page they consented on was never visible.
 *
 * The rest follows from what the page is. `no-store`, because the HTML embeds a
 * signed authorization request. `no-referrer`, so the `client_id` and `state`
 * in this URL do not travel to whatever the redirect target loads. `form-action
 * 'self'`, so an injection cannot repoint the form at its own collector.
 */
/**
 * The `form-action` source for where Allow and Deny end up.
 *
 * The page posts to this origin, which answers 302 to the client's
 * `redirect_uri` — and Chrome holds a redirect after a form submission to the
 * submitting page's `form-action` too. With `'self'` alone the decision was
 * made, the code issued, and the browser refused to follow it home: no client
 * on another origin (claude.ai, an IDE on a loopback port) could ever finish
 * connecting. The redirect URI here is the one the client registered, already
 * checked by `/authorize`, so naming exactly its origin widens nothing else.
 * A custom scheme (`cursor://…`) has no origin; its scheme is the source.
 */
export function formActionSource(redirectUri: string): string | undefined {
    try {
        const url = new URL(redirectUri);
        if (url.protocol === "https:" || url.protocol === "http:") return url.origin;
        return /^[a-z][a-z0-9+.-]*:$/i.test(url.protocol) ? url.protocol : undefined;
    } catch {
        return undefined;
    }
}

export function consentPageHeaders(nonce: string, redirectUri?: string): Record<string, string> {
    const redirectSource = redirectUri ? formActionSource(redirectUri) : undefined;
    return {
        "Content-Type": "text/html; charset=utf-8",
        "X-Frame-Options": "DENY",
        "Content-Security-Policy": [
            "default-src 'none'",
            `script-src 'nonce-${nonce}'`,
            "style-src 'unsafe-inline'",
            // The sign-in form posts to this origin's own login endpoint.
            "connect-src 'self'",
            // The decision posts here, then redirects to the client.
            `form-action 'self'${redirectSource ? ` ${redirectSource}` : ""}`,
            "frame-ancestors 'none'",
            "base-uri 'none'"
        ].join("; "),
        "Referrer-Policy": "no-referrer",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff"
    };
}

export function renderConsentPage(params: ConsentPageParams): string {
    const clientName = escapeHtml(params.clientName.slice(0, 120));
    const resource = escapeHtml(params.resource);
    const destination = describeRedirect(params.redirectUri);
    const permissions = params.scopeDescriptions
        .map(s => `<li><strong>${escapeHtml(s.description)}</strong></li>`)
        .join("");

    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>Authorize ${clientName}</title>
<style>
  :root {
    color-scheme: light dark;
    --bg: #f6f7f9; --card: #ffffff; --ink: #16181d; --muted: #5b6472;
    --line: #e3e6ea; --accent: #2f6df6; --danger: #b42318;
  }
  @media (prefers-color-scheme: dark) {
    :root { --bg:#0f1115; --card:#171a21; --ink:#e9ecf1; --muted:#9aa4b2; --line:#262b34; }
  }
  * { box-sizing: border-box; }
  body {
    margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px;
    background: var(--bg); color: var(--ink);
    font: 15px/1.55 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  }
  .card {
    width: 100%; max-width: 460px; background: var(--card);
    border: 1px solid var(--line); border-radius: 14px; padding: 28px;
  }
  h1 { font-size: 19px; margin: 0 0 6px; letter-spacing: -0.01em; }
  .resource { color: var(--muted); font-size: 13px; margin: 0 0 20px; word-break: break-all; }
  ul { margin: 0 0 8px; padding-left: 20px; }
  li { margin: 6px 0; }
  li strong { font-weight: 550; }
  .limits {
    margin: 18px 0 22px; padding: 12px 14px; border-radius: 9px;
    background: color-mix(in srgb, var(--accent) 8%, transparent);
    border: 1px solid color-mix(in srgb, var(--accent) 22%, transparent);
    font-size: 13.5px; color: var(--muted);
  }
  label { display: block; font-size: 13px; color: var(--muted); margin: 12px 0 5px; }
  input[type=text], input[type=password] {
    width: 100%; padding: 9px 11px; border-radius: 8px;
    border: 1px solid var(--line); background: var(--bg); color: var(--ink); font: inherit;
  }
  .row { display: flex; gap: 10px; margin-top: 22px; }
  button {
    flex: 1; padding: 10px 14px; border-radius: 8px; font: inherit; font-weight: 550; cursor: pointer;
    border: 1px solid var(--line); background: transparent; color: var(--ink);
  }
  button.primary { background: var(--accent); border-color: var(--accent); color: #fff; }
  button[disabled] { opacity: .55; cursor: progress; }
  button.link { flex: none; padding: 0; border: 0; color: var(--accent); font-weight: 500; font-size: 13px; }
  .error { color: var(--danger); font-size: 13px; margin-top: 12px; min-height: 1em; }
  .who { font-size: 13px; color: var(--muted); margin-top: 4px; }
  .destination {
    margin: 0 0 18px; padding: 12px 14px; border-radius: 9px; font-size: 13.5px;
    border: 1px solid var(--line); background: var(--bg); word-break: break-all;
  }
  .destination strong { font-size: 15px; color: var(--ink); }
  .destination span { display: block; color: var(--muted); margin-top: 4px; word-break: normal; }
  .note { font-size: 12.5px; color: var(--muted); margin: 14px 0 0; }
  input[inputmode=text] {
    width: 100%; padding: 9px 11px; border-radius: 8px; letter-spacing: .08em;
    border: 1px solid var(--line); background: var(--bg); color: var(--ink); font: inherit;
  }
</style>
</head>
<body>
<main class="card">
  <h1>&ldquo;${clientName}&rdquo; wants access to your account</h1>
  <p class="resource">${resource}</p>

  <p class="destination">
    After you allow, you will be sent back to <strong>${escapeHtml(destination.label)}</strong>
    <span>${escapeHtml(destination.note)}</span>
  </p>

  <p style="margin:0 0 8px">If you allow it, this application will be able to:</p>
  <ul>${permissions}</ul>

  <div class="limits">
    It will act <strong>as you</strong>, and can never see more than you can:
    every row it reads is filtered by the same permissions that apply when you
    use this application yourself. You can disconnect it later, which stops it
    renewing its access.
  </div>

  <form id="consent" method="post" action="${escapeAttr(params.decisionUrl)}">
    <input type="hidden" name="request_token" value="${escapeAttr(params.requestToken)}">
    <input type="hidden" name="session_token" id="session_token" value="">
    <input type="hidden" name="decision" id="decision" value="allow">

    <p class="who" id="checking" role="status" hidden>Checking whether you are signed in&hellip;</p>
    <div id="current" hidden>
      <p class="who">Signed in on this site as <strong id="current_email"></strong>. Allow uses this account.</p>
      <button type="button" class="link" id="other">Use another account</button>
    </div>
    <div id="signin">
      <label for="email">Email</label>
      <input type="text" inputmode="email" autocapitalize="none" spellcheck="false" id="email" name="email" autocomplete="username" required>
      <label for="password">Password</label>
      <input type="password" id="password" name="password" autocomplete="current-password" required>
      <p class="note">Do you use this app with Google, GitHub or an email link? Sign in to it in this
      browser, then reload this page to continue as that account. Or use &ldquo;Forgot password&rdquo; on
      the app's sign-in screen to set a password, and sign in here.</p>
    </div>
    <div id="mfa" hidden>
      <label for="mfa_code">Code from your authenticator app, or a recovery code</label>
      <input type="text" id="mfa_code" name="mfa_code" inputmode="text" autocomplete="one-time-code">
    </div>
    <p class="who" id="who" hidden></p>

    <div class="row">
      <button type="button" id="deny">Deny</button>
      <button type="submit" class="primary" id="allow">Allow</button>
    </div>
    <p class="error" id="error"></p>
  </form>
</main>

<script nonce="${escapeAttr(params.nonce)}">
(function () {
  var form = document.getElementById("consent");
  var email = document.getElementById("email");
  var password = document.getElementById("password");
  var signin = document.getElementById("signin");
  var mfa = document.getElementById("mfa");
  var mfaCode = document.getElementById("mfa_code");
  var sessionToken = document.getElementById("session_token");
  var decision = document.getElementById("decision");
  var error = document.getElementById("error");
  var allow = document.getElementById("allow");
  var current = document.getElementById("current");
  var currentEmail = document.getElementById("current_email");
  var refreshUrl = ${JSON.stringify(params.refreshUrl ?? "")};
  var factorsUrl = ${JSON.stringify(params.mfaFactorsUrl ?? "")};

  // Which press of Allow is being answered. A custom-scheme redirect leaves
  // this page open, and an answer can arrive after the person has changed
  // their mind: one that is no longer the latest must not be submitted.
  var attempt = 0;

  // The account this app's own frontend is signed in with in this browser, as
  // { cookie, key, session }, or null. "session" has the SDK's shape. See
  // refreshUrl for the two places it is kept in.
  var signedIn = null;
  var checking = false;

  function show(found) {
    checking = false;
    signedIn = found;
    if (found) currentEmail.textContent = found.session.user.email;
    document.getElementById("checking").hidden = true;
    current.hidden = !found;
    signin.hidden = !!found;
    email.required = !found;
    password.required = !found;
    allow.disabled = false;
  }

  // Read, never verified: the server does that. Only to compare.
  function claimsOf(token) {
    try {
      return JSON.parse(atob(token.split(".")[1].split("-").join("+").split("_").join("/"))) || {};
    } catch (e) {
      return {};
    }
  }
  function accountOf(found) {
    return claimsOf(found.session.accessToken).uid || found.session.user.uid || found.session.user.email;
  }
  // A guest has no account to consent as, and one without an email could not
  // be named on the screen.
  function usable(session) {
    return !!session && typeof session.accessToken === "string" && !!session.user
      && typeof session.user.email === "string" && !!session.user.email && session.user.isAnonymous !== true;
  }
  function isFresh(session) {
    return typeof session.expiresAt === "number" && session.expiresAt > Date.now() + 30000;
  }
  function stored(key) {
    try {
      return localStorage.getItem(key);
    } catch (e) {
      return null; // no storage here, or none this page may read
    }
  }

  // The SDK's "corabase_auth" ("rebase_auth" from an SDK before the rename).
  // key is the one it was read from, which is the one its frontend reads.
  function storedSession() {
    var key = stored("corabase_auth") ? "corabase_auth" : "rebase_auth";
    try {
      var session = JSON.parse(stored(key) || "null");
      return usable(session) ? { cookie: false, key: key, session: session } : null;
    } catch (e) {
      return null;
    }
  }

  // The SDK's note of a sign-out the server has yet to confirm: the "sid" of
  // the session signed out of, or "unknown". The cookie is still in the
  // browser, and the person is signed out.
  function wasSignedOut(session) {
    var ended = stored("corabase_signed_out");
    if (!ended) return false;
    var sid = claimsOf(session.accessToken).sid;
    return ended === "unknown" || !sid || sid === ended;
  }

  // One refresh at a time across this browser's tabs, under the SDK's own
  // lock, and like the SDK without it when it cannot be had.
  function oneAtATime(work) {
    var locks = typeof navigator !== "undefined" && navigator.locks;
    if (!locks || !locks.request) return work();
    var waiting = new AbortController();
    var timer = setTimeout(function () { waiting.abort(); }, 5000);
    return locks.request("corabase-auth-refresh", { signal: waiting.signal }, function () {
      clearTimeout(timer);
      return work();
    }).catch(function (err) {
      if (err && err.name === "AbortError") return work();
      throw err;
    });
  }

  // The session in the refresh cookie, or null. It rotates the cookie, so the
  // request outlives the page: an answer lost to a quick Deny would leave the
  // browser with a spent one.
  function cookieSession() {
    return oneAtATime(function () {
      return post(refreshUrl, { probe: true }, null, { mode: "same-origin", credentials: "same-origin", keepalive: true });
    }).then(function (r) {
      var tokens = (r.body && r.body.tokens) || {};
      var session = { accessToken: sessionFrom(r), expiresAt: tokens.accessTokenExpiresAt, user: r.body && r.body.user };
      return r.ok && usable(session) && !wasSignedOut(session) ? { cookie: true, session: session } : null;
    }).catch(function () { return null; });
  }

  function start() {
    var found = refreshUrl ? storedSession() : null;
    if (found || !refreshUrl) return show(found);
    checking = true;
    document.getElementById("checking").hidden = false;
    signin.hidden = true;
    email.required = false;
    password.required = false;
    allow.disabled = true;
    // An answer slower than this is not waited for: it must not take the form
    // away from someone typing in it.
    var late = setTimeout(function () { show(null); }, 8000);
    cookieSession().then(function (account) {
      clearTimeout(late);
      if (checking) show(account);
    });
  }

  document.getElementById("other").addEventListener("click", function () {
    attempt++;
    // The code asked for was the other account's.
    mfaToken = null;
    mfa.hidden = true;
    mfaCode.required = false;
    mfaCode.value = "";
    error.textContent = "";
    allow.textContent = "Allow";
    show(null);
    email.focus();
  });

  // What the challenge is opened with: the pending token of a password that
  // was accepted (MFA_REQUIRED), or the session this browser already has.
  var mfaToken = null;
  var factorId = null;
  var challengeId = null;

  document.getElementById("deny").addEventListener("click", function () {
    attempt++;
    sessionToken.value = "";
    decision.value = "deny";
    // The credential fields are required, and a denial must not be blocked by
    // them: refusing is the one answer that should never need a credential.
    email.required = false;
    password.required = false;
    mfaCode.required = false;
    form.submit();
  });

  // The words to show for a failed answer. The canonical envelope is
  // { error: { message, code } }; the flat spellings are what an OAuth-style
  // body or a deployment's transformed auth response may carry instead.
  function messageOf(r, fallback) {
    var b = r.body;
    if (b && b.error && typeof b.error === "object" && typeof b.error.message === "string") return b.error.message;
    if (b && typeof b.error_description === "string") return b.error_description;
    if (b && typeof b.message === "string") return b.message;
    if (b && typeof b.error === "string") return b.error;
    return fallback + (r.status ? " (HTTP " + r.status + ")." : ".");
  }
  function codeOf(r) {
    var b = r.body;
    return (b && b.error && typeof b.error === "object" && b.error.code) || null;
  }
  function failure(message) {
    var err = new Error(message);
    err.shown = true;
    return err;
  }

  // A body that is not JSON (a proxy's HTML error page) is a failure with no
  // message, not a parse error to print.
  function post(url, body, bearer, options) {
    return request("POST", url, body, bearer, options);
  }
  function request(method, url, body, bearer, options) {
    var headers = Object.assign({ "Content-Type": "application/json" }, options && options.headers);
    if (bearer) headers.Authorization = "Bearer " + bearer;
    return fetch(url, Object.assign({}, options, { method: method, headers: headers, body: JSON.stringify(body) }))
      .then(function (res) {
        return res.json().then(
          function (b) { return { ok: res.ok, status: res.status, body: b }; },
          function () { return { ok: res.ok, status: res.status, body: null }; }
        );
      });
  }

  // buildAuthResponse returns { user, tokens: { accessToken } }. The flatter
  // spellings are fallbacks rather than guesses: the response passes through
  // applyTransformHook, so a deployment can legitimately reshape it.
  //
  // No backticks anywhere in this script: it lives inside a template literal,
  // and one would end the string early.
  function sessionFrom(r) {
    var tokens = (r.body && r.body.tokens) || {};
    return tokens.accessToken || (r.body && (r.body.accessToken || r.body.access_token)) || null;
  }

  // form.submit() fires no submit event, so this does not come back to the
  // handler below.
  function finish(token, mine) {
    if (mine !== attempt) return;
    sessionToken.value = token;
    decision.value = "allow";
    form.submit();
  }

  function openChallenge() {
    return post(${JSON.stringify(params.mfaChallengeUrl)}, { factorId: factorId }, mfaToken).then(function (r) {
      if (!r.ok || !r.body || !r.body.challengeId) throw failure(messageOf(r, "Could not start the second step"));
      challengeId = r.body.challengeId;
    });
  }

  function signIn(mine) {
    // The password goes to the EXISTING login endpoint and nowhere else. This
    // page never posts it to the OAuth surface, which sees only the resulting
    // session token.
    return post(${JSON.stringify(params.loginUrl)}, { email: email.value, password: password.value }).then(function (r) {
      var token = sessionFrom(r);
      if (r.ok && token) return finish(token, mine);
      if (mine !== attempt) return;

      var details = r.body && r.body.error && r.body.error.details;
      if (codeOf(r) === "MFA_REQUIRED" && details && details.mfaToken) {
        var factors = details.factors || [];
        var factor = null;
        for (var i = 0; i < factors.length; i++) {
          if (factors[i].factorType === "totp") { factor = factors[i]; break; }
        }
        factor = factor || factors[0];
        if (!factor) throw failure("This account needs a second factor, but has none this screen can use.");
        return askForCode(details.mfaToken, factor.id);
      }
      throw failure(messageOf(r, "Sign-in failed"));
    });
  }

  function askForCode(token, factor) {
    mfaToken = token;
    factorId = factor;
    return openChallenge().then(function () {
      signin.hidden = true;
      email.required = false;
      password.required = false;
      mfa.hidden = false;
      mfaCode.required = true;
      allow.textContent = "Verify and allow";
      mfaCode.focus();
    }, function (err) {
      // Nothing to answer: the next press starts over.
      mfaToken = null;
      throw err;
    });
  }

  // Consent as the account signed in on this site. A session that never
  // presented the account's second factor is asked for it here, as signing in
  // would, since the decision refuses it otherwise.
  function allowSignedIn(mine) {
    return signedInToken(signedIn, mine).then(function (token) {
      if (!factorsUrl || claimsOf(token).aal === "aal2") return finish(token, mine);
      return request("GET", factorsUrl, undefined, token).then(function (r) {
        if (mine !== attempt) return;
        var verified = ((r.ok && r.body && r.body.factors) || []).filter(function (f) { return f.verified; });
        return verified.length ? askForCode(token, verified[0].id) : finish(token, mine);
      });
    });
  }

  var ENDED = "Your session on this site has ended. Sign in below.";
  var CHANGED = "The account signed in on this site has changed. Check it above, then press Allow again.";

  // The access token of the account on the screen, and of no other: whoever is
  // signed in by now is shown first, and allowed by another press.
  function signedInToken(shown, mine) {
    function changedTo(found) {
      if (mine === attempt) show(found);
      return failure(found ? CHANGED : ENDED);
    }
    function sameAccount(found) {
      return !!found && accountOf(found) === accountOf(shown);
    }
    if (shown.cookie) {
      if (wasSignedOut(shown.session)) return Promise.reject(changedTo(null));
      if (isFresh(shown.session)) return Promise.resolve(shown.session.accessToken);
      return cookieSession().then(function (found) {
        if (!sameAccount(found)) throw changedTo(found);
        signedIn = found;
        return found.session.accessToken;
      });
    }

    var found = storedSession();
    if (!sameAccount(found)) return Promise.reject(changedTo(found));
    if (isFresh(found.session)) return Promise.resolve(found.session.accessToken);
    return renewStored(found).then(function (token) {
      if (token) return token;
      // It cannot be renewed. The frontend may since have moved to the cookie.
      return cookieSession().then(function (other) { throw changedTo(other); });
    });
  }

  // Renew a session kept in storage. That rotates the refresh token, so the
  // new pair goes back where the frontend reads it, under the key it was read
  // from (a frontend on the pre-rename SDK reads only "rebase_auth");
  // otherwise its next refresh would spend the old one and sign it out. No
  // other key is touched: it is not this page's to delete. Asked for in the
  // body-token flow: without the header a server reads the refresh cookie
  // first, which may be another account's.
  function renewStored(found) {
    var session = found.session;
    if (!session.refreshToken) return Promise.resolve(null);
    return post(refreshUrl, { refreshToken: session.refreshToken }, null, { headers: { ${JSON.stringify(AUTH_FLOW_HEADER)}: "json" } }).then(function (r) {
      var token = sessionFrom(r);
      var tokens = (r.body && r.body.tokens) || {};
      if (!r.ok || !token) return null;
      var renewed = {
        accessToken: token,
        refreshToken: tokens.refreshToken || session.refreshToken,
        expiresAt: tokens.accessTokenExpiresAt,
        user: session.user
      };
      // Unless someone has signed in there while this was out.
      var now = storedSession();
      if (now && now.key === found.key && now.session.refreshToken === session.refreshToken) {
        try { localStorage.setItem(found.key, JSON.stringify(renewed)); } catch (e) { /* the consent still stands */ }
      }
      return token;
    });
  }

  function verifyCode(mine) {
    var code = String(mfaCode.value || "").trim();
    return post(${JSON.stringify(params.mfaVerifyUrl)}, { challengeId: challengeId, code: code }, mfaToken).then(function (r) {
      var token = sessionFrom(r);
      if (r.ok && token) return finish(token, mine);
      var message = messageOf(r, "Verification failed");
      var errorCode = codeOf(r);
      // A spent or expired challenge cannot take another guess; open a fresh
      // one so the person can simply type the next code.
      if (errorCode === "CHALLENGE_EXHAUSTED" || errorCode === "INVALID_CHALLENGE") {
        return openChallenge().then(function () { throw failure(message + " Enter a new code."); });
      }
      throw failure(message);
    });
  }

  form.addEventListener("submit", function (event) {
    // Every press decides who is consenting afresh: the token of an earlier
    // one may be another account's.
    event.preventDefault();
    if (checking) return;
    var mine = ++attempt;
    sessionToken.value = "";
    error.textContent = "";
    allow.disabled = true;

    (mfaToken ? verifyCode(mine)
      : signedIn ? allowSignedIn(mine)
      : signIn(mine))
      .then(function () { if (mine === attempt) allow.disabled = false; })
      .catch(function (err) {
        if (mine !== attempt) return;
        allow.disabled = false;
        error.textContent = (err && err.shown && err.message) || "Sign-in failed.";
      });
  });

  start();
})();
</script>
</body>
</html>`;
}

/**
 * What to call the redirect target on the consent screen.
 *
 * The host, not the whole URI: a path is the registrant's to dress up
 * ("/claude/official/callback"), the host is what they must own. A loopback
 * redirect is a native client on this person's own machine; a private-use
 * scheme (`com.example.app:/cb`) has no host, so it is shown whole.
 */
export function describeRedirect(redirectUri: string): { label: string; note: string } {
    const unverified = "This server has not verified that this address belongs to the application named above. Allow only if you recognise it.";
    let url: URL;
    try {
        url = new URL(redirectUri);
    } catch {
        return { label: redirectUri.slice(0, 200), note: unverified };
    }
    if (url.protocol === "http:" || url.protocol === "https:") {
        const host = url.host;
        if (url.hostname === "127.0.0.1" || url.hostname === "[::1]" || url.hostname === "::1" || url.hostname === "localhost") {
            return { label: `${host} (this computer)`, note: "An application running on this computer receives the access. It is not verified by this server." };
        }
        return { label: host, note: unverified };
    }
    return { label: redirectUri.slice(0, 200), note: unverified };
}

function escapeHtml(value: string): string {
    return value
        .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/**
 * Escape for an attribute value.
 *
 * Same as {@link escapeHtml} today, kept separate because the two have
 * different jobs and the attribute one must never be relaxed — a client name
 * containing a quote would otherwise close the attribute and open an event
 * handler.
 */
function escapeAttr(value: string): string {
    return escapeHtml(value);
}
