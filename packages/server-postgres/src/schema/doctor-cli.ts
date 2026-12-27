#!/usr/bin/env node
/**
 * CLI entry point for `cora doctor`.
 * Invoked via tsx by the server-postgres CLI plugin.
 */
import path from "path";
import chalk from "chalk";
import { loadDeclaredResources } from "./declared-resources";
import { runDoctor } from "./doctor";
import { exitCodeForPolicyGate, runPolicyChecks, type PolicyCheckStatus } from "./doctor-policy-checks";
import { runSearchScaleCheck } from "./doctor-search-scale";
import { runRuntimeCodeReport } from "./doctor-runtime-code";
import { runDatabasePreflight } from "./doctor-database";
import { diagnoseDbError } from "../cli-errors";
import { describeFailure } from "../cli-output";
import { DEFAULT_SCHEMA_DIR } from "../cli-schema-dir";

async function main() {
    const schemaDirArg = process.argv.find((a) => a.startsWith("--schema-dir="));
    const schemaArg = process.argv.find((a) => a.startsWith("--schema="));
    const sdkArg = process.argv.find((a) => a.startsWith("--sdk="));
    // --policies runs only the RLS checks: no schema diff, no SDK types. Useful
    // as a CI gate against a deployed database, where the collection files and
    // generated schema are not what you are asking about.
    const policiesOnly = process.argv.includes("--policies");
    // --database runs only the preflight of the database itself: whether the
    // request role(s) can be set up and used here under the project's `rls`
    // settings. Read-only, and a gate like --policies.
    const databaseOnly = process.argv.includes("--database");

    const schemaDir = schemaDirArg?.split("=")[1] ?? DEFAULT_SCHEMA_DIR;
    const schemaPath = schemaArg?.split("=")[1] ?? path.join("src", "schema.generated.ts");
    const sdkPath = sdkArg?.split("=")[1] ?? path.join("..", "generated", "sdk", "database.types.ts");

    // Load .env
    try {
        const dotenv = await import("dotenv");
        const envPath = process.env.DOTENV_CONFIG_PATH;
        if (envPath) {
            dotenv.config({ path: envPath, quiet: true });
        } else {
            dotenv.config({ quiet: true });
        }
    } catch {
        // dotenv may not be installed
    }

    // What the project declares of its database (`rls`, extensions) decides
    // which policies push and boot write, so it is read here as they read it:
    // beside Supabase, doctor called every policy they had written wrong.
    await loadDeclaredResources(path.dirname(path.resolve(process.cwd(), schemaDir)));

    const databaseUrl = process.env.DATABASE_URL || process.env.ADMIN_CONNECTION_STRING;

    if (policiesOnly || databaseOnly) {
        // Non-zero so this can gate CI — the whole point of the flags, and a
        // check that could not run has not passed. See exitCodeForPolicyGate.
        const statuses = [
            ...(databaseOnly ? [await runDatabasePreflight(schemaDir, databaseUrl)] : []),
            ...(policiesOnly ? [await runPolicyChecks(schemaDir, databaseUrl)] : [])
        ];
        process.exit(statuses.some(status => exitCodeForPolicyGate(status) !== 0) ? 1 : 0);
    }

    const report = await runDoctor({
        schemaDir: path.resolve(process.cwd(), schemaDir),
        schemaPath: path.resolve(process.cwd(), schemaPath),
        sdkPath: path.resolve(process.cwd(), sdkPath),
        databaseUrl: databaseUrl ?? undefined
    });

    // A database that opened no connection has said so once. Asking it again
    // for each of these repeated the reason, and against an address nothing
    // answers at waited the whole timeout every time.
    let policyStatus: PolicyCheckStatus = "unchecked";
    if (report.schemaToDatabase.unreachable) {
        console.log(chalk.gray("  ⏭ RLS policies, search on large tables: not checked (no connection to the database)"));
    } else {
        policyStatus = await runPolicyChecks(schemaDir, databaseUrl);

        // A hint about speed, not drift: it never changes the exit code.
        await runSearchScaleCheck(schemaDir, databaseUrl);
    }

    // Whether the project could be served without its source, and if not,
    // the code that stands in the way. Informational, like the hint above.
    await runRuntimeCodeReport(path.resolve(process.cwd(), schemaDir));

    // Exit non-zero if there are errors. A policy run that could not happen is
    // reported loudly above but does not fail the interactive command — the
    // same treatment the *chosen* skip of the database phase gets. `--policies`
    // is the gate, and that one fails closed.
    //
    // A phase that was skipped by a fault is different, and `blocked` is what
    // separates the two: "no DATABASE_URL" is a local situation somebody may be
    // content with, while "the DATABASE_URL you set refuses connections" would
    // otherwise let `cora doctor` go green in CI against a database it never
    // reached.
    const blocked = [report.collectionsToSchema, report.schemaToDatabase, report.collectionsToSdk]
        .some(phase => phase.blocked);
    if (report.summary.errors > 0 || policyStatus === "problems" || blocked) {
        process.exit(1);
    }
}

main().catch((err) => {
    // A known database failure has a diagnosis; a stack trace through pg and
    // drizzle internals is not it. This is the last resort — `runDoctor`
    // already catches the connection failure it can name — so it exists for
    // everything reached after the report, the policy checks in particular.
    const banner = diagnoseDbError(err, process.env.DATABASE_URL || process.env.ADMIN_CONNECTION_STRING);
    if (banner) {
        console.error(banner);
    } else {
        console.error(chalk.red(`  ✗ Doctor failed: ${describeFailure(err)}`));
    }
    process.exit(1);
});
