import { ANONYMOUS_USER_IDS } from "../types/policy";

/**
 * The ids that already name a caller who is not an account: `service` (the
 * service key, `corabase.dataAsAdmin`, crons and jobs), `anonymous` and `anon`
 * (nobody signed in), and `default` (what a custom validator's `true` stands
 * for).
 *
 * The server, an app's hooks and its policies all tell the service key by its
 * uid (`context.user.uid === "service"`), and the uid is all the database has
 * to tell it by. So the name is kept: no account is created under one of these
 * ({@link reservedUserIdProblem}), and no token or session of an account acts
 * under one ({@link isReservedUserId}). A custom auth adapter or validator may
 * still answer any of them but `service`: nothing trusts the others.
 */
const RESERVED_USER_IDS: ReadonlySet<string> = new Set(["service", "default", ...ANONYMOUS_USER_IDS]);

/** How the uids of an API key (`api-key:<id>`) and a platform token (`platform:<sub>`) begin. */
const PRINCIPAL_PREFIXES = ["api-key:", "platform:"] as const;

/**
 * Whether `uid` is one of the names the server uses for a caller who is not an
 * account: `service`, `anonymous`, `anon` or `default`, spelled exactly so.
 * Only the service key itself acts as `service`.
 */
export function isReservedUserId(uid: unknown): boolean {
    return typeof uid === "string" && RESERVED_USER_IDS.has(uid);
}

/**
 * Why no account may be created with this `id`, or `undefined` when one may:
 * it is a name {@link isReservedUserId} knows, in any case, with spaces or
 * invisible characters around or inside it, or in another width; or it reads
 * as the uid of an API key (`api-key:…`) or a platform token (`platform:…`).
 */
export function reservedUserIdProblem(id: unknown): string | undefined {
    if (typeof id !== "string") return undefined;
    const read = id.normalize("NFKC").replace(/[\s\p{C}]/gu, "").toLowerCase();
    return RESERVED_USER_IDS.has(read) || PRINCIPAL_PREFIXES.some(prefix => read.startsWith(prefix))
        ? "is reserved: it names a caller who is not an account"
        : undefined;
}
