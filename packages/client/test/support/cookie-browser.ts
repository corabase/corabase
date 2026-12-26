/**
 * A browser in cookie mode and the backend behind it.
 *
 * Every tab is a client over one cookie jar and one storage, as in a real
 * browser. The refresh cookie is the jar's: whichever tab signs in last, its
 * session is the one every tab refreshes. Access tokens are JWTs carrying `uid`
 * and `sid`, as the server mints them, and one is good only while its session is.
 */
import { createCorabaseClient, createMemoryStorage, type AuthStorage, type CreateCorabaseClientOptions } from "../../src/index";

const HOUR = 3_600_000;

export function json(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

export function refusal(status: number, code: string): Response {
    return json({ error: { message: code, code } }, status);
}

export function deferred() {
    let resolve!: () => void;
    const promise = new Promise<void>((r) => { resolve = r; });
    return { promise, resolve };
}

/** Let every queued promise continuation run. */
export async function flush() {
    for (let i = 0; i < 50; i++) await new Promise<void>((r) => setImmediate(r));
}

function jwt(claims: Record<string, unknown>): string {
    return `h.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.s`;
}

export function createCookieBrowser() {
    const browser = {
        /** The session the refresh cookie belongs to. */
        jar: null as string | null,
        sessions: new Map<string, { uid: string; live: boolean }>(),
        storage: createMemoryStorage() as AuthStorage,
        /** How `/auth/logout` answers. */
        logout: "ok" as "ok" | "offline" | 503,
        /** Whether anything at all can be reached. */
        online: true,
        /** Whether `/auth/refresh` names the user it answers for. */
        refreshNamesUser: true,
        /** Whether access tokens carry `sid`. */
        tokensNameSession: true,
        accessTtl: HOUR,
        /** Awaited before a request to this path is answered. */
        gates: new Map<string, Promise<void>>(),
        /** Awaited before the answer to a request to this path, already made, arrives with its cookie. */
        late: new Map<string, Promise<void>>(),
        /** Every auth request, in order. */
        auth: [] as string[],
        /** Every other request: what it was, and whose token it carried. */
        data: [] as string[]
    };
    let minted = 0;
    const tokens = new Map<string, string>();

    const mint = (sid: string, namesUser = true): Response => {
        const { uid } = browser.sessions.get(sid)!;
        const accessToken = jwt({ uid, n: ++minted, ...(browser.tokensNameSession ? { sid } : {}) });
        tokens.set(accessToken, sid);
        return json({
            tokens: { accessToken, refreshToken: "", accessTokenExpiresAt: Date.now() + browser.accessTtl },
            ...(namesUser ? { user: { uid, email: `${uid}@x.test` } } : {})
        });
    };
    /** Begin a session, as a sign-in does, without any client of this origin seeing it. */
    const begin = (uid: string): string => {
        const sid = `s${browser.sessions.size + 1}-${uid}`;
        browser.sessions.set(sid, { uid, live: true });
        browser.jar = sid;
        return sid;
    };
    const fetchFn: typeof fetch = async (input, init) => {
        const path = String(input).replace("http://api.test/api", "").split("?")[0];
        const headers = new Headers(init?.headers);
        const token = headers.get("Authorization")?.replace("Bearer ", "") ?? "";
        const sid = tokens.get(token);
        const session = sid === undefined ? undefined : browser.sessions.get(sid);
        const carried = browser.jar;
        if (path.startsWith("/auth/") && path !== "/auth/me") browser.auth.push(path.slice("/auth/".length));
        else browser.data.push(`${init?.method ?? "GET"} ${path} as ${session?.uid ?? "nobody"}`);
        if (!browser.online) throw new TypeError("Failed to fetch");
        await Promise.race([browser.gates.get(path), new Promise((_, reject) => {
            init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
        })]);
        if (path === "/auth/login") {
            const body: { email: string } = JSON.parse(String(init?.body));
            return mint(begin(body.email.split("@")[0]));
        }
        if (path === "/auth/logout") {
            if (browser.logout === "offline") throw new TypeError("Failed to fetch");
            if (browser.logout === 503) return refusal(503, "UNAVAILABLE");
            const ended = carried === null ? undefined : browser.sessions.get(carried);
            if (ended) ended.live = false;
            // The answer clears the cookie, whichever the jar holds by then.
            browser.jar = null;
            return json({ success: true });
        }
        if (path === "/auth/refresh") {
            if (carried === null) {
                const body: { probe?: boolean } = JSON.parse(String(init?.body));
                return body.probe ? new Response(null, { status: 204 }) : refusal(401, "NO_SESSION");
            }
            if (!browser.sessions.get(carried)?.live) return refusal(401, "SESSION_REVOKED");
            const answer = mint(carried, browser.refreshNamesUser);
            await browser.late.get(path);
            browser.jar = carried;
            return answer;
        }
        if (!session?.live) return refusal(401, "SESSION_REVOKED");
        if (path === "/auth/me") return json({ user: { uid: session.uid, email: `${session.uid}@x.test` } });
        if (path === "/storage/upload") return json({ data: { key: "f" } });
        if (path === "/auth/change-password") return json({ success: true, message: "" });
        if (path.startsWith("/data/") && init?.method === "POST") {
            // A bulk write is answered with its rows, a single one with its row.
            const body: { data?: unknown } = JSON.parse(String(init.body));
            return json(Array.isArray(body) ? { data: body } : body);
        }
        if (path.startsWith("/data/")) return json({ data: [], meta: { total: 0, limit: 20, offset: 0, hasMore: false } });
        return json({ id: 1 });
    };

    const tabs: { close: () => void }[] = [];
    return {
        browser,
        begin,
        fetchFn,
        /** A tab, or a reload of one: a new client over the same jar and storage. */
        async load(options: Partial<CreateCorabaseClientOptions> = {}) {
            const tab = this.open(options);
            await tab.auth.isInitialized();
            return tab;
        },
        /** The same, before it knows who is signed in. */
        open(options: Partial<CreateCorabaseClientOptions> = {}) {
            const tab = createCorabaseClient({
                baseUrl: "http://api.test",
                realtime: false,
                fetch: fetchFn,
                ...options,
                auth: { authFlowMode: "cookie", storage: browser.storage, ...options.auth }
            });
            tabs.push(tab);
            return tab;
        },
        close: () => { for (const tab of tabs.splice(0)) tab.close(); }
    };
}
