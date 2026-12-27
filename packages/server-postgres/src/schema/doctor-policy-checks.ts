/**
 * The RLS half of `cora doctor`, and the exit code `--policies` gates CI on.
 *
 * Lives beside `doctor-cli.ts` rather than inside it because that file runs
 * `main()` on import: a gate whose failure modes cannot be unit-tested is how
 * this one shipped reporting success for work it never did.
 */
import path from "path";
import chalk from "chalk";
import { connectTimeoutMs } from "../cli-helpers";
import { loadTables } from "./load-tables";
import { CORABASE_USER_ROLE } from "@corabase/common";
import { CORABASE_ADMIN_REQUEST_ROLE, CORABASE_ADMIN_ROLE, type CompiledTable } from "@corabase/types";
import { comparePolicyDefinitions } from "./push-policy-plan";
import { pinSearchPath, setValueFormatsOnPool } from "../connection";
import { checkPolicyDrift, formatPolicyDrift, hasDrift, resolveAdminPolicies, type PolicyDrift, type PolicyRef, type Queryable } from "../security/policy-drift";
import { readRecordedRequestRoles, validatePolicyPgRoles, warnOnAnonymousGrants } from "../security/rls-enforcement";
import { cliRlsSettings } from "../security/rls-settings";

/**
 * What the RLS checks concluded.
 *
 * `unchecked` exists because "we could not look" and "we looked and it is fine"
 * used to be reported identically: a schema path that did not resolve made
 * the loader return `[]` (it warns, it does not throw), `checkPolicyDrift`
 * early-returned an empty diff, and the gate printed
 * `✓ RLS policies match your collections` having compared zero policies against
 * zero tables. Any exception at all — a table file that throws on
 * import, a `pg_policies` read the CI role is not granted, a connection reset —
 * did the same thing through a `warn`, and exited 0.
 */
export type PolicyCheckStatus = "ok" | "problems" | "unchecked";

/**
 * The exit code for `cora doctor --policies`.
 *
 * A gate that could not run has not passed. Only a completed, clean check
 * exits 0 — anything else, including "we never opened a connection", is a
 * failure, or the flag certifies a database nobody looked at.
 */
export function exitCodeForPolicyGate(status: PolicyCheckStatus): 0 | 1 {
    return status === "ok" ? 0 : 1;
}

/**
 * How long the comparison waits for a table's lock: every request that comes
 * for the table meanwhile waits behind it, and a check is not worth that.
 */
const COMPARE_LOCK_TIMEOUT_MS = 200;

/**
 * Add to `drift` the policies that are there by name, roles and command and
 * whose expression is not the one their rule makes, by the comparison `cora db
 * push` plans with.
 *
 * @returns the ones it could not compare.
 */
export async function addDefinitionDrift(
    client: Queryable,
    tables: readonly CompiledTable[],
    drift: PolicyDrift,
    options: { searchPath?: string; adminRoleAvailable: boolean }
): Promise<PolicyRef[]> {
    const except = new Set(drift.diverged.map(({ expected: p }) => `${p.schema}.${p.table}.${p.name}`));
    const uncomparable: PolicyRef[] = [];
    for (const { policy, differs } of await comparePolicyDefinitions(client, tables, { ...options, except, lockTimeoutMs: COMPARE_LOCK_TIMEOUT_MS })) {
        if (!differs) uncomparable.push(policy);
        else {
            drift.diverged.push({
                expected: policy,
                actual: policy,
                differences: [differs.why, `its rule makes: ${differs.declared}`, `database has: ${differs.stored}`]
            });
        }
    }
    return uncomparable;
}

/**
 * The other roles that pass a server-or-admin policy, as `role → tables`.
 *
 * Where the database has no live admin switch those policies are `TO public`,
 * and true for a session that sets no Corabase identity. That is the server;
 * it is also any other role with a grant on the table, a Supabase client's
 * `authenticated` among them. The policies are the declared ones, so comparing
 * them finds nothing.
 */
export async function rolesPastAdminPolicies(client: Queryable, tables: readonly CompiledTable[]): Promise<Map<string, string[]>> {
    const names = tables.map(({ descriptor: d }) => `${d.schema ?? "public"}.${d.table}`);
    const { rows } = await client.query<{ role: string; name: string }>(
        `SELECT DISTINCT r.rolname AS role, n.nspname || '.' || c.relname AS name
           FROM pg_class c
           JOIN pg_namespace n ON n.oid = c.relnamespace
           JOIN pg_policy p ON p.polrelid = c.oid AND p.polpermissive AND p.polroles = '{0}'
                AND pg_get_expr(p.polqual, p.polrelid) ~ '(^|[^.])(cora\\.)?uid\\(\\)( AS uid\\))? IS NULL'
          CROSS JOIN LATERAL aclexplode(c.relacl) a
           JOIN pg_roles r ON r.oid = a.grantee
          WHERE n.nspname || '.' || c.relname = ANY($1::text[])
            AND a.privilege_type IN ('SELECT', 'INSERT', 'UPDATE', 'DELETE')
            AND NOT r.rolsuper AND NOT r.rolbypassrls AND NOT pg_has_role(r.oid, c.relowner, 'USAGE')
            AND r.rolname <> ALL($2::text[]) AND r.rolname <> current_user
            -- Beside Supabase the policy also asks that no role was switched to: only a login that inherits the grant passes it.
            AND (pg_get_expr(p.polqual, p.polrelid) !~ 'current_setting' OR EXISTS (
                SELECT 1 FROM pg_roles l WHERE l.rolcanlogin AND NOT l.rolsuper AND NOT l.rolbypassrls AND l.rolname <> current_user
                   AND pg_has_role(l.oid, r.oid, 'USAGE') AND NOT pg_has_role(l.oid, c.relowner, 'USAGE')))
          ORDER BY 1, 2`,
        [names, [CORABASE_USER_ROLE, CORABASE_ADMIN_ROLE, CORABASE_ADMIN_REQUEST_ROLE]]
    );
    const byRole = new Map<string, string[]>();
    for (const { role, name } of rows) byRole.set(role, [...byRole.get(role) ?? [], name]);
    return byRole;
}

/**
 * Policies actually deployed vs the ones the tables describe, plus policy
 * roles this server could never satisfy.
 *
 * Never reports `ok` for work it did not do — see {@link PolicyCheckStatus}.
 */
export async function runPolicyChecks(schemaDir: string, databaseUrl?: string): Promise<PolicyCheckStatus> {
    if (!databaseUrl) {
        console.error(chalk.yellow("  ⚠ No DATABASE_URL — RLS policies were NOT checked"));
        return "unchecked";
    }

    const resolvedPath = path.resolve(process.cwd(), schemaDir);
    let problems = false;
    const { Pool } = await import("pg");
    const pool = new Pool({ connectionString: databaseUrl, connectionTimeoutMillis: connectTimeoutMs(databaseUrl) });
    pool.on("error", () => undefined);
    // A date in a policy is read as the boot that stamped it read it.
    setValueFormatsOnPool(pool);
    try {
        const tables = await loadTables(resolvedPath);
        const descriptors = tables.map(table => table.descriptor);

        // Zero tables is not "no drift", it is nothing to compare. The loader
        // returns `[]` for a directory that does not exist, so the commonest
        // way to get here is the right directory from the wrong cwd — which
        // used to render as a green tick.
        if (descriptors.length === 0) {
            console.error(chalk.red(`  ✗ No tables found in ${resolvedPath}`));
            console.error(chalk.gray("    RLS policies were NOT checked. Pass --schema-dir=<dir> if your tables live elsewhere than backend/schema."));
            return "unchecked";
        }

        const runSql = async (text: string) => (await pool.query(text)).rows as Record<string, unknown>[];

        // Prove the connection before anything is ticked.
        //
        // `validatePolicyPgRoles` returns without a query when no table
        // names a `pgRoles` — which is most projects — so it "passed" against a
        // database that was never reached, and the tick printed above an
        // ECONNREFUSED that only surfaced two checks later. Ten lines up, this
        // file says that reporting success for work it never did is the reason
        // it exists. This is the same shape, one function along.
        try {
            await runSql("SELECT 1");
        } catch (err) {
            console.error(chalk.gray("  ⏭ Policy roles: not checked"));
            console.error(chalk.red("  ✗ Could not check RLS policies:"), err instanceof Error ? err.message : String(err));
            return "unchecked";
        }

        // A policy naming a role the server never runs as filters every row, so
        // the table reads as empty. Report it without booting a server.
        try {
            const { roles } = cliRlsSettings(await readRecordedRequestRoles(runSql));
            await validatePolicyPgRoles(runSql, descriptors, roles);
            console.log(chalk.green("  ✓ Policy roles are usable by this server"));
        } catch (err) {
            problems = true;
            console.log("");
            console.error(chalk.red(err instanceof Error ? err.message : String(err)));
        }

        // A rule that reads as a lockdown but is true for every caller compiles
        // to a grant. Report it without booting a server.
        warnOnAnonymousGrants(descriptors);

        // Where a boot on this database writes the server-or-admin policies:
        // `TO public` where its admin switch is not live, and that is no drift.
        const adminRoleAvailable = await resolveAdminPolicies(pool, "detect");
        const drift = await checkPolicyDrift(pool, tables, { adminRoleAvailable });
        // One connection: trying a rule takes a transaction, which is rolled back.
        const client = await pool.connect();
        let uncomparable: PolicyRef[];
        try {
            uncomparable = await addDefinitionDrift(client, tables, drift, {
                searchPath: pinSearchPath(databaseUrl) === databaseUrl ? undefined : "public",
                adminRoleAvailable
            });
        } finally {
            client.release();
        }
        console.log("");
        if (hasDrift(drift)) {
            problems = true;
            console.log(chalk.yellow("  RLS policies: database does not match your tables"));
            console.log(formatPolicyDrift(drift));
        } else if (uncomparable.length === 0) {
            console.log(chalk.green(`  ✓ RLS policies match your tables (${descriptors.length} table(s) checked)`));
        } else {
            console.log(chalk.green(`  ✓ RLS policies match your tables by name, roles and command (${descriptors.length} table(s) checked)`));
        }
        const past = await rolesPastAdminPolicies(pool, tables);
        if (past.size > 0) {
            console.log(chalk.yellow("  ⚠ These roles reach every row of the tables named when they connect past Corabase:"));
            for (const [role, names] of past) console.log(chalk.yellow(`    • ${role}: ${names.slice(0, 5).join(", ")}${names.length > 5 ? `, and ${names.length - 5} more` : ""}`));
            console.log(chalk.gray("    The server's own policies apply to every role here. Set rls.policyTarget to \"requestRole\", or revoke what they do not need."));
            console.log(chalk.gray("    `cora doctor --database` says more."));
        }
        if (uncomparable.length > 0) {
            console.log(chalk.yellow(`  ⚠ Cannot compare what ${uncomparable.length} ${uncomparable.length === 1 ? "policy says" : "policies say"} with the rules:`));
            for (const p of uncomparable) console.log(chalk.yellow(`    • ${p.schema}.${p.table} → "${p.name}"`));
            console.log(chalk.gray("    No stamp of Corabase's vouches for them as they are, and their rules could not be tried here: that takes the"));
            console.log(chalk.gray("    table's owner and a moment's lock on it. `cora db push --dry-run` tries again."));
        }
    } catch (err) {
        // Fail closed. This catch covers every query and every table import
        // above, so returning the pre-catch verdict made the documented CI gate
        // green on exactly the runs it exists to catch.
        console.error(chalk.red("  ✗ Could not check RLS policies:"), err instanceof Error ? err.message : String(err));
        return "unchecked";
    } finally {
        await pool.end();
    }
    return problems ? "problems" : "ok";
}
