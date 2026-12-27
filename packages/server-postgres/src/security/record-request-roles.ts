import {
    CORABASE_USER_ROLE, detectConnectionPosture, readRecordedRequestRoles, recordRequestRoles, roleHoldsTableGrants, type RawSqlRunner
} from "./rls-enforcement";
import { cliRlsSettings } from "./rls-settings";

/** The schemas `cora db` grants the request roles on. */
const SCHEMAS = ["public", "cora"];

/**
 * Record the declared request roles before a migration writes policies.
 *
 * A policy compiled for `policyTarget: "requestRole"` asks
 * `cora.is_request_role`, which reads this record and knows only `cora_user`
 * without it. `db migrate` recorded them after its files had run, so on a
 * database Supabase shares every `anon` and `authenticated` client was refused
 * its rows in between. A push and a boot record them first.
 *
 * Only on a database nothing has recorded and no default role was granted on:
 * moving one from other roles is `db request-role migrate`, and the step that
 * provisions the roles says so.
 */
export async function recordRequestRolesBeforePolicies(run: RawSqlRunner): Promise<void> {
    const { roles } = cliRlsSettings(undefined);
    if (roles.join(",") === CORABASE_USER_ROLE) return;
    if (!(await detectConnectionPosture(run)).privileged) return;
    if (await readRecordedRequestRoles(run)) return;
    if (await roleHoldsTableGrants(run, SCHEMAS)) return;
    await recordRequestRoles(run, roles);
}
