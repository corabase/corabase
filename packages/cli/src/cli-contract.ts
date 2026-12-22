/**
 * The CLI's machine-readable contract: its exit codes, when it answers in
 * JSON, the refusal envelope and the codes a refusal carries.
 *
 * `contracts/surfaces/cli.txt` is read from this file (`pnpm check:surfaces`),
 * and the CLI reference documents it (`/docs/cli/output/`).
 */
import { parseEnvBoolean } from "@corabase/types";
import type { StatusJson } from "./commands/status";
import type { UpgradeResult } from "./commands/upgrade";
import type { VerifyReport } from "./commands/verify";

/**
 * How `cora` exits. Every exit in the CLI's source names one of these; a
 * number written as a literal fails `cli-contract.test.ts`.
 */
export const ExitCode = {
    /** The command did what it was asked. */
    Success: 0,
    /** It did not: a refusal, a usage error, a failed check or a crash. stderr, or the JSON envelope on stdout, says why. */
    Failure: 1,
    /** Stopped by Ctrl-C at a prompt, before anything was written: the code a shell gives SIGINT. */
    Interrupted: 130
} as const;

export type ExitCode = typeof ExitCode[keyof typeof ExitCode];

/**
 * Did this run ask for JSON? The one rule every command follows:
 *
 * 1. `--json` (or `--json=true`, `--json=1`) asks for it, and `--json=false`
 *    (`--json=0`) refuses it, whatever the environment says.
 * 2. Otherwise `CORABASE_JSON` decides: any spelling of yes or no.
 * 3. Otherwise the answer is human output. A pipe is never a reason: a
 *    redirected `cora build > build.log` gets what the terminal would.
 *
 * Under JSON, stdout holds exactly one JSON value, on every exit; progress and
 * warnings go to stderr.
 */
export function jsonOutputRequested(argv: readonly string[] = process.argv, env: NodeJS.ProcessEnv = process.env): boolean {
    for (const word of argv) {
        if (word === "--") break;
        if (word === "--json") return true;
        if (word.startsWith("--json=")) {
            const value = word.slice("--json=".length);
            if (/^(?:true|1)$/i.test(value)) return true;
            if (/^(?:false|0)$/i.test(value)) return false;
        }
    }
    return parseEnvBoolean(env.CORABASE_JSON) ?? false;
}

/**
 * Did this run say anything about JSON, yes or no? False only when neither a
 * `--json` flag nor a readable `CORABASE_JSON` is there: the case a piped run
 * is told, on stderr, how to ask.
 */
export function jsonOutputChosen(argv: readonly string[] = process.argv, env: NodeJS.ProcessEnv = process.env): boolean {
    const end = argv.indexOf("--");
    const words = end < 0 ? argv : argv.slice(0, end);
    return words.some(word => word === "--json" || word.startsWith("--json=")) || parseEnvBoolean(env.CORABASE_JSON) !== undefined;
}

/**
 * The short flags that mean one thing everywhere: wherever a command takes
 * one of these letters, it is this long flag. Every other letter is a
 * command's own (`-f` is `--follow` on `logs` and `--force` on `storage cp`).
 *
 * A command whose letter names some other flag reads it still, with a warning
 * (`parseCommandArgs`), until 2.0: `-n` for `--name`, `-p` for `--password`.
 */
export const CLI_SHORT_FLAGS: Readonly<Record<string, string>> = {
    "-h": "--help",
    "-n": "--limit",
    "-p": "--project",
    "-v": "--version",
    "-w": "--where",
    "-y": "--yes"
};

/**
 * Every code a refusal from the CLI itself carries, in its JSON envelope's
 * `error.code`. A caller branches on these; the message is for people and may
 * be reworded. `cora cloud` and the project commands also pass on the code
 * the server or the platform answered with, which is that service's code, not
 * one of these.
 */
export const CLI_ERROR_CODES = [
    "access_denied",
    "admin_declared",
    "admin_surface_unavailable",
    "already_claimed",
    "already_linked",
    "app_key_failed",
    "app_kind_not_named",
    "app_not_found",
    "app_not_named",
    "bad_port",
    "bad_request",
    "bad_response",
    "billing_setup_failed",
    "build_failed",
    "build_time_variable",
    "bundle_format_too_old",
    "byodb",
    "ca_unavailable",
    "checkout_failed",
    "claim_expired",
    "command_retired",
    "confirmation_required",
    "conflict",
    "copy_from_stdin",
    "cron_not_served",
    "database_exists",
    "db_connection_failed",
    "db_unavailable",
    "delivery_failed",
    "deploy_failed",
    "deploy_in_progress",
    "deploy_not_rollbackable",
    "device_login_unavailable",
    "direct_link",
    "directory_not_empty",
    "dirty_tree",
    "domain_is_primary",
    "domain_not_verified",
    "downgrade_refused",
    "env_has_key",
    "error",
    "exists",
    "expired_token",
    "file_unreadable",
    "files_exist",
    "forbidden",
    "frontend_exists",
    "import_failed",
    "input_required",
    "install_failed",
    "invalid_argument",
    "invalid_bundle",
    "invalid_code",
    "invalid_credentials",
    "invalid_flags",
    "invalid_manifest",
    "invalid_param",
    "invalid_path",
    "invalid_response",
    "invalid_url",
    "invite_role_not_allowed",
    "legacy_layout",
    "linked_instances_unavailable",
    "listen_failed",
    "managed_project",
    "manifest_invalid",
    "mcp_off",
    "mfa_expired",
    "mfa_failed",
    "mfa_required",
    "missing_allow",
    "missing_param",
    "missing_source",
    "network_error",
    "no_account",
    "no_backend_app",
    "no_backend_dir",
    "no_claim_link",
    "no_deploy_targets",
    "no_deployments",
    "no_git_repository",
    "no_org",
    "no_orgs",
    "no_package_json",
    "no_project",
    "no_project_root",
    "no_target",
    "no_version",
    "not_configured",
    "not_connected",
    "not_found",
    "not_logged_in",
    "not_manageable",
    "not_served",
    "not_supported",
    "org_not_empty",
    "org_not_found",
    "organization_required",
    "otp_unavailable",
    "package_json_invalid",
    "password_unavailable",
    "payment_action_required",
    "payment_failed",
    "payment_required",
    "platform_permission_denied",
    "port_in_use",
    "preflight_unreadable",
    "preview_runtime_unavailable",
    "preview_static",
    "preview_unsupported",
    "previews_unavailable",
    "project_not_found",
    "project_paused",
    "query_failed",
    "rate_limited",
    "realtime_error",
    "realtime_unavailable",
    "renamed",
    "resource_declaration_invalid",
    "resource_graph_missing",
    "resource_graph_stale",
    "rewrite_failed",
    "runtime_error",
    "runtime_token_refused",
    "runtime_token_unavailable",
    "runtime_too_old",
    "runtime_unreachable",
    "scaffold_failed",
    "schema_dir_not_found",
    "schema_load_failed",
    "secret_write_only",
    "server_error",
    "session_expired",
    "session_invalid",
    "session_required",
    "source_unreadable",
    "status_unreadable",
    "studio_disabled",
    "subdomain_taken",
    "subdomain_unavailable",
    "syntax_error",
    "target_before_rename",
    "target_invalid",
    "target_unresolved",
    "timeout",
    "token_rejected",
    "unknown_app_kind",
    "unknown_command",
    "unknown_control_plane",
    "unknown_schema",
    "unreachable",
    "usage",
    "workspace_unreadable",
    "write_failed"
] as const;

export type CliErrorCode = typeof CLI_ERROR_CODES[number];

const KNOWN_CODES: ReadonlySet<string> = new Set(CLI_ERROR_CODES);

/** Is this one of the CLI's own refusal codes? */
export function isCliErrorCode(code: string): code is CliErrorCode {
    return KNOWN_CODES.has(code);
}

/** One problem inside a refusal, when the command found several. */
export interface JsonFailureIssue {
    /** Where it is: a config path, a manifest key, a file. */
    path?: string;
    message: string;
}

/**
 * The refusal envelope: what stdout holds when a command run with `--json`
 * fails. The exit code is {@link ExitCode.Failure}.
 */
export interface CliJsonError {
    error: {
        message: string;
        /** One of {@link CLI_ERROR_CODES}, or a code a server answered with, passed on. */
        code: string;
        hint?: string;
        issues?: JsonFailureIssue[];
    };
}

/**
 * What each frozen command that takes `--json` prints on stdout when it
 * succeeds. On a refusal it prints {@link CliJsonError} instead and exits
 * {@link ExitCode.Failure}. `cora verify` prints its report on both: `ok`
 * says whether it passed, and the exit code agrees.
 */
export interface CliJsonResults {
    status: StatusJson;
    upgrade: UpgradeResult;
    verify: VerifyReport;
}
