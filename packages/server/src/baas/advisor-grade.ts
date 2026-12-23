import { policyTableFromDescriptor, tableEffectiveRules } from "@corabase/common";
import type { SecurityRule, TableDescriptor } from "@corabase/types";
import type { AdvisorSeverity, RlsFinding, RlsSnapshot } from "./db-insights-routes";

/**
 * What a finding of `@corabase/rls-check` means on this server.
 *
 * The checker reads a database and nothing else: `USING (true)` for everyone
 * is critical to it, because it cannot know who gets to ask. The server can.
 * It knows whether a request without a token is refused, what each table
 * declares and which columns stay off the wire, so it says what a policy
 * really gives away here. It re-grades only what the project declared and the
 * database matches: a write, a policy nobody declared and a role that comes in
 * by another door keep the checker's grade.
 */
export interface GradingContext {
    /** The tables served from the database the finding is about. */
    served: readonly TableDescriptor[];
    /** Whether the API refuses a request without a token (`auth.requireAuth`). */
    authRequired: boolean;
}

/** What the advisor shows in place of the checker's own words. */
export interface Regrade {
    severity: AdvisorSeverity;
    title: string;
    detail: string;
    /** The checker's statement is not advice here. */
    withoutRemediation?: boolean;
}

const OPEN_READ_CHECKS: ReadonlySet<string> = new Set(["policy-always-true", "policy-authenticated-tautology"]);
/** An ungated grant. Anything lower is already a question or a latent one. */
const isAlarm = (severity: AdvisorSeverity) => severity === "critical" || severity === "high";
const isPublicRole = (role: string) => role.toLowerCase() === "public";

/** The finding as it is on this server, or null to keep it as the checker wrote it. */
export function regradeFinding(snapshot: RlsSnapshot, finding: RlsFinding, context: GradingContext): Regrade | null {
    if (OPEN_READ_CHECKS.has(finding.id)) return regradeOpenRead(snapshot, finding, context);
    if (finding.id === "rls-enabled-not-forced") return regradeExemptOwner(snapshot, finding);
    return null;
}

/** Whether a table's rules leave every row of it readable to every caller: nothing narrows the grant, nor gates it. */
export function grantsUnfilteredReads(table: TableDescriptor): boolean {
    const rules = tableEffectiveRules(policyTableFromDescriptor(table));
    return rules.some(rule => readsEveryRow(rule, ["public"]))
        && !rules.some(rule => rule.mode === "restrictive" && appliesToReads(rule));
}

function appliesToReads(rule: SecurityRule): boolean {
    const operations = rule.operations?.length ? rule.operations : [rule.operation ?? "all"];
    return operations.includes("select") || operations.includes("all");
}

function readsEveryRow(rule: SecurityRule, audiences: readonly string[]): boolean {
    if (rule.mode === "restrictive" || rule.roles?.length || rule.pgRoles?.length) return false;
    if (!("access" in rule) || rule.access === undefined || !audiences.includes(rule.access)) return false;
    if ("condition" in rule && rule.condition !== undefined) return false;
    return appliesToReads(rule);
}

function regradeOpenRead(snapshot: RlsSnapshot, finding: RlsFinding, { served, authRequired }: GradingContext): Regrade | null {
    const { schema, table: name, policy: policyName } = finding.target;
    if (!isAlarm(finding.severity)) return null;

    const policy = snapshot.policies?.find(candidate =>
        candidate.schema === schema && candidate.table === name && candidate.name === policyName);
    if (policy?.command !== "SELECT") return null;

    // On Supabase `anon` reaches the same table through another API, which
    // this server's token gate does not stand in front of.
    const requestRoles = snapshot.requestRoles ?? [];
    if (!snapshot.exposedRoles?.every(role => isPublicRole(role) || requestRoles.includes(role))) return null;

    const table = served.find(candidate => candidate.schema === schema && candidate.table === name);
    // The auth table holds every account's address: open to its members is the
    // finding, whoever declared it.
    if (!table || table.auth) return null;

    // A policy wider than what the table declares did not come from the code.
    const audiences = finding.id === "policy-always-true" ? ["public"] : ["public", "authenticated", "registered"];
    if (!tableEffectiveRules(policyTableFromDescriptor(table)).some(rule => readsEveryRow(rule, audiences))) return null;

    const anonymous = !authRequired && finding.id === "policy-always-true";
    const heldBack = table.columns.filter(column => column.private || column.access?.read).map(column => column.column);
    const where = table.rls.inherited
        ? "It comes from `defaultRls`, which a table with `rls: \"inherit\"` takes"
        : "It is the read rule in the table's `rls`";
    return {
        severity: anonymous ? (heldBack.length > 0 ? "high" : "medium") : (heldBack.length > 0 ? "medium" : "low"),
        title: anonymous
            ? `Anyone can read every row of ${schema}.${name}, signed in or not`
            : `Every signed-in user can read every row of ${schema}.${name}`,
        detail: [
            `The policy "${policyName}" lets every request that reaches the table read all of it.`,
            anonymous
                ? "This server answers requests without a token (AUTH_REQUIRE=false), so that is everyone."
                : "A request without a token is refused by the API, so that is every account, including one that has just registered.",
            heldBack.length > 0
                ? `The API leaves out ${heldBack.map(column => `\`${column}\``).join(", ")}, but the policy does not: server code that reads as the caller sees every row's.`
                : "",
            `${where}: right for shared content such as tags, wrong for rows that belong to someone. To narrow it, give the table a rule with \`ownerField\`, \`roles\` or a \`condition\`.`
        ].filter(Boolean).join(" ")
    };
}

/**
 * The owner is exempt from its own policies. That is by design where the owner
 * is the role this server connects with: every request switches to a role that
 * is held to them, and the server does not start when it cannot.
 */
function regradeExemptOwner(snapshot: RlsSnapshot, finding: RlsFinding): Regrade | null {
    const { schema, table } = finding.target;
    if (finding.severity === "critical" || !snapshot.requestRoles?.length) return null;
    const owner = snapshot.relations?.find(relation => relation.schema === schema && relation.name === table)?.owner;
    if (owner === undefined || owner !== snapshot.currentRole) return null;

    // Someone else who logs in with the owner's rights is not this server.
    const others = snapshot.roles?.some(role => role.name !== owner && role.canLogin && !role.superuser && role.memberOf.includes(owner));
    if (others) return null;
    return {
        severity: "info",
        title: `${schema}.${table}: the server's own connection is not held to the policies`,
        detail: `The server connects as ${owner}, which owns the table, and Postgres exempts an owner from its policies. ` +
            `Requests are held to them: each one runs as ${snapshot.requestRoles.join(" or ")}, not as ${owner}. ` +
            `Keep ${owner}'s connection string to the server and to migrations: whoever connects with it reads and writes every row.`,
        withoutRemediation: true
    };
}
