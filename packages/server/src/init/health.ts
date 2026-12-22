import { AuthSchemaHealth, DataDriver, HealthCheckResult, RealtimeListenerHealth, RealtimeProvider, isSQLAdmin } from "@corabase/types";
import { sawDatabaseDiskFull } from "../api/errors";
import { describeCauseChain, logger, redactSensitiveText } from "../utils/logger";

/**
 * @param defaultDriver     — probed for basic database reachability.
 * @param authSchemaCheck   — optional; asserts the auth schema is one this
 *   runtime can serve. Reachability alone is not health: a database can answer
 *   `SELECT 1` in a millisecond while the auth tables have been migrated out
 *   from under the running code, so every login returns 500 behind a green
 *   check. Reporting that as healthy is what lets an orchestrator keep routing
 *   traffic to a server that cannot authenticate anyone.
 */
/**
 * How long a realtime LISTEN connection may be down before `/health` says so.
 *
 * A dropped connection is replaced within seconds, and a pod that reports
 * itself degraded over that would shed traffic for nothing. One still down
 * after this is not reconnecting: every external and cross-instance change is
 * being lost while writes through this pod still look live, which is the
 * failure an orchestrator should route around.
 */
export const REALTIME_LISTENER_GRACE_MS = 60_000;

/**
 * How long the database probe may take, in ms: under the readiness probe's own
 * timeout (3 s on the managed runtime), so a slow answer is reported by this
 * check rather than by the probe giving up on the request.
 */
export const DATABASE_PROBE_TIMEOUT_MS = 2_500;

/**
 * How long a healthy auth-schema answer is reused, in ms. The schema changes
 * with a deploy, not between two probes; asking on every probe put a catalogue
 * query in the pool's queue every few seconds, behind whatever made it busy.
 * An unhealthy answer is never reused, so a fixed schema reads healthy at once.
 */
export const AUTH_SCHEMA_RECHECK_MS = 60_000;

/** The notice of a healthy process whose database a newer release has moved: see `probeAuthSchema`. */
export const AUTH_SCHEMA_NEWER = "auth_schema_newer";

/** The notice of a healthy process whose database accepts no writes: a standby after a failover, or one set read-only. */
export const DATABASE_READ_ONLY_NOTICE = "database_read_only";

/** The notice of a healthy process whose database lately refused a write for want of disk space. */
export const DATABASE_DISK_FULL_NOTICE = "database_disk_full";

/**
 * How long after such a refusal the notice stays, in ms. Nothing short of a
 * write shows that a disk is full, so the check repeats what requests met.
 */
const DISK_FULL_NOTICE_MS = 60_000;

/**
 * @param realtimeProviders — optional; each reports the LISTEN connections it
 *   depends on. One down past {@link REALTIME_LISTENER_GRACE_MS} makes the
 *   check unhealthy; one down for less is reported but not failed on.
 */
export function createHealthCheck(
    defaultDriver: DataDriver,
    authSchemaCheck?: () => Promise<AuthSchemaHealth>,
    realtimeProviders: Pick<RealtimeProvider, "health">[] = []
): () => Promise<HealthCheckResult> {
    let authHealthyAt = 0;
    let authHealthy: AuthSchemaHealth | undefined;
    let saidNewer = false;
    const checkAuthSchema = async (): Promise<AuthSchemaHealth | undefined> => {
        if (!authSchemaCheck) return undefined;
        if (authHealthy && Date.now() - authHealthyAt < AUTH_SCHEMA_RECHECK_MS) return authHealthy;
        const answer = await authSchemaCheck();
        if (answer.healthy) { authHealthy = answer; authHealthyAt = Date.now(); } else authHealthy = undefined;
        return answer;
    };
    return async (): Promise<HealthCheckResult> => {
        const start = performance.now();
        try {
            const admin = defaultDriver.admin;
            // Notices, not failures: such a database still serves every read,
            // and taking the pod out of service would end those too.
            const found: string[] = [];
            if (isSQLAdmin(admin) && admin.probe) {
                // on a connection of its own: a busy pool is load, not a database that is down
                const answer = await admin.probe(DATABASE_PROBE_TIMEOUT_MS);
                if (answer?.readOnly) found.push(DATABASE_READ_ONLY_NOTICE);
            } else if (isSQLAdmin(admin)) {
                await admin.executeSql("SELECT 1");
            } else {
                await defaultDriver.fetchCollection({
                    path: "__health_check_nonexistent__",
                    limit: 1
                });
            }

            if (sawDatabaseDiskFull(DISK_FULL_NOTICE_MS)) found.push(DATABASE_DISK_FULL_NOTICE);

            const auth = await checkAuthSchema();
            const latencyMs = Math.round(performance.now() - start);
            if (auth && !auth.healthy) {
                logger.error("Health check failed: auth schema mismatch", {
                    problems: auth.problems,
                    databaseVersion: auth.databaseVersion,
                    runtimeVersion: auth.runtimeVersion
                });
                return {
                    healthy: false,
                    latencyMs,
                    details: { authSchema: auth }
                };
            }

            // A newer release moved the auth schema while this process ran: the
            // old side of a rolling upgrade. It stays in rotation, and says so.
            const newer = auth !== undefined && typeof auth.databaseVersion === "number" &&
                auth.runtimeVersion !== undefined && auth.databaseVersion > auth.runtimeVersion;
            if (newer) found.push(AUTH_SCHEMA_NEWER);
            const notices = found.length > 0 ? { notices: found } : {};
            if (newer && !saidNewer) {
                saidNewer = true;
                logger.warn(
                    `A newer release has moved this database's auth schema to version ${auth.databaseVersion}; this process understands ` +
                    `${auth.runtimeVersion}. It keeps serving, and /health answers 200 with the notice "${AUTH_SCHEMA_NEWER}". ` +
                    "It will not start again on this database: replace it with the newer release.",
                    { databaseVersion: auth.databaseVersion, runtimeVersion: auth.runtimeVersion }
                );
            }

            const listeners: RealtimeListenerHealth[] = realtimeProviders.flatMap((provider) => provider.health?.() ?? []);
            const down = listeners.filter((listener) => !listener.connected);
            if (down.length > 0) {
                const now = Date.now();
                const stuck = down.filter((listener) => now - (listener.downSince ?? now) >= REALTIME_LISTENER_GRACE_MS);
                if (stuck.length > 0) {
                    logger.error("Health check failed: realtime is not receiving changes", { listeners: stuck });
                }
                return {
                    healthy: stuck.length === 0,
                    latencyMs,
                    details: { realtime: { listeners } },
                    ...notices
                };
            }

            return {
                healthy: true,
                latencyMs,
                ...notices
            };
        } catch (error: unknown) {
            const latencyMs = Math.round(performance.now() - start);
            logger.error("Health check failed", {
                error: error instanceof Error ? error : new Error(String(error)),
                latencyMs
            });
            // The innermost cause, not the wrapper. Drizzle wraps every driver
            // failure in `Failed query: …`, which the logger redacts — so a
            // pool that was exhausted reported `Failed query: [redacted]` and
            // nothing about the pool. The cause chain is redacted too.
            const causes = describeCauseChain(error);
            const reason = causes.length > 0
                ? causes[causes.length - 1].replace(/^caused by: /, "")
                : redactSensitiveText(error instanceof Error ? error.message : String(error));
            return {
                healthy: false,
                latencyMs,
                details: {
                    error: reason
                }
            };
        }
    };
}
