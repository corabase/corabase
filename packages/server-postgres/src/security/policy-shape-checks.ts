import type { declaredRlsPolicyShape } from "@corabase/types";
import type { ConnectionPosture, RawSqlRunner } from "./rls-enforcement";
import type { RlsSettings } from "./rls-settings";

/**
 * Refuse settings that change the policy SQL and are given only in the driver's
 * code. `cora db generate` and the boot's own policy compiler read the
 * declaration and the environment, never that code: the two would compile
 * different policies and correct each other forever, and an `identity:
 * "supabase"` set there left every policy written as if no Supabase client
 * reached the database.
 *
 * A function-valued identity is let through: it only adds session settings.
 */
export function assertPolicyShapeDeclared(
    rls: Pick<RlsSettings, "policyTarget" | "adminPolicies" | "defaultPolicies" | "identity">,
    declared: ReturnType<typeof declaredRlsPolicyShape>
): void {
    if (rls.policyTarget === declared.policyTarget && rls.defaultPolicies === declared.defaultPolicies
        && rls.adminPolicies === declared.adminPolicies
        && (rls.identity === "function" || rls.identity === declared.identity)) return;
    const identity = rls.identity === "function" ? declared.identity : rls.identity;
    throw new Error(
        "rls.policyTarget, rls.adminPolicies, rls.defaultPolicies and rls.identity shape the policy SQL that `cora db generate` " +
        "writes, and the CLI cannot see the driver's code. Declare them on the database instead — " +
        `database({ rls: { policyTarget: "${rls.policyTarget}", adminPolicies: "${rls.adminPolicies}", ` +
        `defaultPolicies: ${rls.defaultPolicies}, identity: "${identity}" } }) — ` +
        "or set CORABASE_RLS_POLICY_TARGET / CORABASE_RLS_ADMIN_POLICIES / CORABASE_RLS_DEFAULT_POLICIES / CORABASE_RLS_IDENTITY."
    );
}

/**
 * Beside Supabase the policies take a session for the server only when it has
 * switched to no role, which is what tells it from a Supabase client. A login
 * with a default role (`ALTER ROLE … SET role`, or `options=-c role=…`) has
 * always switched: sign-up and sign-in would find an empty accounts table.
 * Refused at boot, by name, unless that role is not held to the policies.
 */
export async function assertServerRunsAsItsLogin(
    run: RawSqlRunner,
    posture: Pick<ConnectionPosture, "superuser" | "bypassRLS" | "ownsTables">
): Promise<void> {
    if (posture.superuser || posture.bypassRLS || posture.ownsTables) return;
    const [row] = await run("SELECT current_setting('role', true) AS role, session_user AS login");
    const role = row?.role;
    if (typeof role !== "string" || role === "" || role === "none") return;
    throw new Error(
        `The server's login "${String(row.login)}" switches to the role "${role}" as it connects. With rls.identity "supabase" ` +
        "that is how the policies recognise a Supabase client, so the server would be refused its own tables, sign-in included. " +
        `Remove the default role (ALTER ROLE "${String(row.login)}" RESET role, or the \`role\` option in DATABASE_URL), ` +
        "or connect as the login that owns the tables."
    );
}
