import type { Check, DbPolicy, DbSnapshot, Finding, Severity } from "../types";

import { flaggedClauses, scopeToOwnerFix, type Clause } from "./owner-scope";
import { isOpenToAll, restrictsRole } from "./callers";
import {
    COMMAND_PRIVILEGES,
    DML,
    finding,
    hasSchemaUsage,
    isPublicRole,
    isCorabaseManagedPolicy,
    listAnd,
    managedPolicyFix,
    policiesFor,
    policyReachedBy,
    policyTargetsExposedRole,
    qi,
    qrel,
    relationAt,
    rolesUsableBy,
    rowsPhrase
} from "./util";

const ID = "policy-always-true";

/**
 * A PERMISSIVE policy whose expression is a constant truth, targeted at a role
 * an untrusted caller reaches.
 *
 * Matching is structural rather than textual — see `isUnconditionalTrue`.
 * `USING (true)` is flagged; `USING (is_public = true)` is not, and a
 * substring-matching version of this check would flag both.
 *
 * The one thing that legitimately rescues `USING (true)` is a RESTRICTIVE
 * policy on the same command that applies to the same callers, because
 * RESTRICTIVE clauses are ANDed after the PERMISSIVE ones are ORed. "Permissive default, restrictive gate" is a real
 * pattern, so when one is present the finding degrades to a question instead of
 * an accusation rather than disappearing (the restrictive policy may well not
 * cover the same rows).
 */
export const policyAlwaysTrue: Check = {
    id: ID,
    title: "Policy grants unconditional access",
    description: "A permissive policy whose USING or WITH CHECK expression is always true.",

    run(snapshot: DbSnapshot): Finding[] {
        const findings: Finding[] = [];

        for (const policy of snapshot.policies) {
            if (!snapshot.schemas.includes(policy.schema)) continue;
            if (!policy.permissive) continue;

            const clauses = flaggedClauses(policy, (e) => isOpenToAll(snapshot, policy, e));
            if (clauses.length === 0) continue;

            const exposed = policyReachedBy(snapshot, policy);
            if (exposed.length === 0) {
                const latent = latentFinding(snapshot, policy, clauses);
                if (latent) findings.push(latent);
                continue;
            }

            const { severity, gate, checkOnly } = unconditionalReading(snapshot, policy, clauses);
            const rel = relationAt(snapshot, policy.schema, policy.table);
            const verb = policy.command === "SELECT" ? "read" : "act on";

            findings.push(
                finding({
                    id: ID,
                    severity,
                    confidence: gate ? "heuristic" : "certain",
                    title:
                        `Policy "${policy.name}" on ${policy.schema}.${policy.table} is ` +
                        `${listAnd(clauses)} (true) for ${listAnd(exposed)}`,
                    target: { schema: policy.schema, table: policy.table, policy: policy.name },
                    detail:
                        (checkOnly
                            ? `This permissive ${policy.command} policy's WITH CHECK expression is a constant ` +
                              `truth, so any new row value passes it for ${listAnd(exposed)}. ` +
                              (policy.using == null
                                  ? `It has no USING clause, so on its own it lets no row be updated — but ` +
                                    `permissive policies' checks are ORed, so every UPDATE another policy lets ` +
                                    `through may write any values at all.`
                                  : `Its USING clause still decides which rows can be touched; the check ` +
                                    `decides what they may become, and it accepts anything. Permissive ` +
                                    `policies' checks are ORed, so this one overrides any stricter check ` +
                                    `beside it.`) +
                              (policy.command === "ALL"
                                  ? ` On a FOR ALL policy the same check governs INSERT, so any row at all ` +
                                    `can be inserted.`
                                  : "")
                            : `This permissive ${policy.command} policy's ${listAnd(clauses)} expression is a ` +
                              `constant truth, so it matches every row for ${listAnd(exposed)}. Permissive ` +
                              `policies are ORed together, so this one alone satisfies the table's row filter ` +
                              `no matter how strict the others are.`) +
                        (gate
                            ? ` The ${gate.name} also ${gate.verb} to this command ` +
                              `and to every role it reaches, ANDed after it, so access may still be gated — ` +
                              `verify that the restrictive side covers the rows you expect, because nothing ` +
                              `else here does.`
                            : ""),
                    impact: gate
                        ? `Row filtering on this table rests entirely on the ${gate.name}. ` +
                          `If it does not cover a case, ${listAnd(exposed)} can ${verb} every row${rowsPhrase(rel)}.`
                        : checkOnly
                            ? `If this table is reachable over an API as ${listAnd(exposed)}, a caller can rewrite ` +
                              `any row it is allowed to update into anything — reassign it to another user, move ` +
                              `it to another tenant, set any flag it carries` +
                              (policy.command === "ALL"
                                  ? ` — and insert rows with any values, attributed to anyone.`
                                  : `. Which rows it can reach is still scoped by USING.`)
                            : `If this table is reachable over an API as ${listAnd(exposed)}, a caller can ` +
                              `${verb} every row${rowsPhrase(rel)} — the policy applies no scoping whatsoever.`,
                    fix: isCorabaseManagedPolicy(snapshot, policy)
                        ? managedPolicyFix(
                            policy,
                            `replace the rule that grants unconditional ${policy.command === "SELECT" ? "reads" : "access"} ` +
                            `with one that scopes the rows — \`ownerField\`, \`roles\`, or a \`condition\``
                        )
                        : scopeToOwnerFix(snapshot, policy, clauses, {
                            intro: "Replace the constant with the scoping you intended, e.g.",
                            introWithoutColumn:
                                "Replace the constant with the scoping you intended, naming the column\n" +
                                "-- that holds the row's owner"
                        }) +
                        (policy.command === "SELECT"
                            // Not "drop it and grant SELECT instead": with row-level
                            // security on, a table without a policy shows no rows.
                            ? `-- or, if every row really is public, keep the policy, and check the columns:\n` +
                              `-- a policy hides rows, never a column such as an email address.`
                            : `-- or, if anyone really may do this, keep the policy.`)
                })
            );
        }

        return findings;
    }
};

/**
 * An unconditional policy aimed at an exposed role that cannot reach the table
 * yet: it holds no privilege the command needs, or no USAGE on the schema.
 *
 * Postgres answers "permission denied" before the policy is consulted, so it is
 * not an exposure, and every other finding here claims one. It is one GRANT
 * away from being a critical one, though, with nothing else changed — a later
 * migration's `GRANT SELECT … TO anon` turns it on. So it is `info`: shown, and
 * below every `--fail-on` except `info` itself.
 */
function latentFinding(
    snapshot: DbSnapshot,
    policy: DbPolicy,
    clauses: Clause[]
): Finding | undefined {
    const named = policyTargetsExposedRole(snapshot, policy);
    if (named.length === 0) return undefined;
    const privileges = COMMAND_PRIVILEGES[policy.command] ?? DML;
    const usageRoles = (role: string): string[] =>
        isPublicRole(role) ? snapshot.exposedRoles : [role];
    const noUsage = named.every((role) =>
        usageRoles(role).every((r) => !hasSchemaUsage(snapshot, policy.schema, r)));
    const blocker = noUsage
        ? `${listAnd(named)} ${named.length === 1 ? "has" : "have"} no USAGE on schema ${qi(policy.schema)}`
        : `${listAnd(named)} ${named.length === 1 ? "holds" : "hold"} no ${privileges.join("/")} ` +
          `on ${policy.schema}.${policy.table}`;
    const grant = noUsage
        ? `GRANT USAGE ON SCHEMA ${qi(policy.schema)}`
        : `GRANT ${privileges[0]} ON ${qrel(policy.schema, policy.table)}`;
    return finding({
        id: ID,
        severity: "info",
        confidence: "certain",
        title:
            `Policy "${policy.name}" on ${policy.schema}.${policy.table} is ${listAnd(clauses)} (true) ` +
            `for ${listAnd(named)} — latent: ${blocker}`,
        target: { schema: policy.schema, table: policy.table, policy: policy.name },
        detail:
            `This permissive ${policy.command} policy's ${listAnd(clauses)} expression is a constant truth ` +
            `for ${listAnd(named)}, but ${blocker}, so the policy is never consulted for them today. ` +
            `Nothing about the policy itself limits them.`,
        impact:
            `None today: Postgres answers "permission denied" before the policy is consulted. ` +
            `A \`${grant}\` to ${listAnd(named)} — in a later migration, or by a platform default — makes ` +
            `this a critical exposure at once, with no change to the policy.`,
        fix: isCorabaseManagedPolicy(snapshot, policy)
            ? managedPolicyFix(
                policy,
                `replace the rule that grants unconditional ${policy.command === "SELECT" ? "reads" : "access"} ` +
                `with one that scopes the rows — \`ownerField\`, \`roles\`, or a \`condition\``
            )
            : scopeToOwnerFix(snapshot, policy, clauses, {
                intro: "Scope it before anything grants access, e.g.",
                introWithoutColumn:
                    "Scope it before anything grants access, naming the column that holds the\n" +
                    "-- row's owner"
            }) +
            `-- or drop it if nothing should reach the table this way:\n` +
            `-- DROP POLICY ${qi(policy.name)} ON ${qrel(policy.schema, policy.table)};`
    });
}

/**
 * How bad an unconditional clause on `policy` is, by the command it governs and
 * the RESTRICTIVE policies that gate it.
 *
 * Exported because `USING (true)` is not the only way to write it:
 * `policy-authenticated-tautology` grades `auth.role() = 'authenticated'` —
 * the same grant, spelled as an expression — by this same rule, so the two
 * spellings cannot drift apart.
 */
export function unconditionalReading(
    snapshot: DbSnapshot,
    policy: DbPolicy,
    clauses: string[]
): { severity: Severity; gate: { name: string; verb: string } | null; checkOnly: boolean } {
    const gates = restrictiveGate(snapshot, policy, clauses);
    const gate = gates && gates.length === 1
        ? { name: `RESTRICTIVE policy "${gates[0]}"`, verb: "applies" }
        : gates
            ? { name: `RESTRICTIVE policies ${listAnd(gates.map((g) => `"${g}"`))}`, verb: "apply" }
            : null;
    // Only the check is constant, on a policy whose USING decides which
    // rows can be touched: what is given away is what a row may become,
    // not which rows. FOR ALL keeps critical — its check also admits any
    // INSERT, which is the same hole as an INSERT policy's.
    const checkOnly =
        !clauses.includes("USING") && (policy.command === "UPDATE" || policy.command === "ALL");
    const severity: Severity = gate ? "medium" : checkOnly && policy.command === "UPDATE" ? "high" : "critical";
    return { severity, gate, checkOnly };
}

/**
 * Does `policy` apply to a caller arriving as `role`?
 *
 * `PUBLIC` in `role` stands for "some role nothing else here names", which is a
 * member of nothing: only a policy TO PUBLIC applies to it.
 */
function policyAppliesTo(snapshot: DbSnapshot, policy: DbPolicy, role: string): boolean {
    if (policy.roles.some(isPublicRole)) return true;
    if (isPublicRole(role)) return false;
    const usable = rolesUsableBy(snapshot, role);
    return policy.roles.some((target) => usable.has(target.toLowerCase()));
}

/**
 * The callers a permissive policy lets in: every named exposed role it applies
 * to, or `PUBLIC` when it applies to no named one and is TO PUBLIC.
 *
 * The `PUBLIC` pseudo-caller is left out whenever a named role is there,
 * because it would otherwise demand a gate TO PUBLIC for a policy that every
 * real caller already has to pass a gate for — on Supabase, a restrictive
 * policy TO anon and authenticated covers every request the API makes.
 */
function callersOf(snapshot: DbSnapshot, policy: DbPolicy): string[] {
    const named = snapshot.exposedRoles.filter(
        (role) => !isPublicRole(role) && policyAppliesTo(snapshot, policy, role)
    );
    if (named.length > 0) return named;
    return policy.roles.some(isPublicRole) ? ["PUBLIC"] : [];
}

/**
 * The RESTRICTIVE policies that gate this one, or `null` when they do not gate
 * every caller it lets in.
 *
 * A restrictive policy is ANDed only for the roles in its own TO list and only
 * for its own command. Any restrictive policy on the table used to count, so
 * Supabase's documented MFA gate — `AS RESTRICTIVE TO authenticated` — next to
 * `USING (true) TO anon` softened the finding to medium while anon read every
 * row, and the default `--fail-on high` passed it. So a gate now has to apply
 * to every command the permissive policy covers (`ALL` needs `ALL`), and the
 * restrictive policies together have to apply to every caller it lets in.
 *
 * And it has to restrict something: `AS RESTRICTIVE USING (true)` is ANDed like
 * any other and takes no row away, so beside a permissive `USING (true)` it left
 * the table open and lowered the finding to medium all the same.
 */
function restrictiveGate(snapshot: DbSnapshot, policy: DbPolicy, clauses: string[]): string[] | null {
    const candidates = policiesFor(snapshot, policy.schema, policy.table).filter(
        (p) => !p.permissive && (p.command === "ALL" || p.command === policy.command)
    );
    const callers = callersOf(snapshot, policy);
    if (callers.length === 0) return null;

    const gates = new Set<string>();
    for (const narrows of openSides(snapshot, policy, clauses)) {
        for (const role of callers) {
            const holding = candidates.filter((gate) => policyAppliesTo(snapshot, gate, role) && narrows(gate, role));
            if (holding.length === 0) return null;
            holding.forEach((gate) => gates.add(gate.name));
        }
    }
    return [...gates];
}

/**
 * What a gate must narrow for each thing `policy` leaves open: the rows it
 * reaches (USING), and the new rows it accepts (WITH CHECK, or USING where a
 * policy has no check). An UPDATE open on both sides needs only the first — the
 * rows a caller can touch are then the gate's to decide.
 */
function openSides(
    snapshot: DbSnapshot,
    policy: DbPolicy,
    clauses: string[]
): ((gate: DbPolicy, role: string) => boolean)[] {
    const narrowsRows = (gate: DbPolicy, role: string) => restrictsRole(snapshot, gate, gate.using, role);
    const narrowsNewRows = (gate: DbPolicy, role: string) =>
        restrictsRole(snapshot, gate, gate.withCheck ?? gate.using, role);
    const usingOpen = clauses.includes("USING");
    const checkOpen = clauses.includes("WITH CHECK") || (usingOpen && policy.withCheck === null);
    const inserts = policy.command === "INSERT" || policy.command === "ALL";

    return [
        ...(usingOpen ? [narrowsRows] : []),
        ...(checkOpen && (inserts || !usingOpen) ? [narrowsNewRows] : [])
    ];
}
