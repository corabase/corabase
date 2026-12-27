/**
 * CLI command: cora upgrade [--to <version|tag>]
 *
 * Moves every `@corabase/*` package the project pins to one release, then
 * installs. The file work — which specs move, the rewrite, what overrides say —
 * is `../upgrade.ts`; this adds the registry lookup for a tag, the install, and
 * the two ways of saying what happened.
 */
import chalk from "chalk";
import { execa } from "execa";
import fs from "fs";
import path from "path";
import { parseCommandArgs, wantsHelp } from "../utils/args";
import { failAsJson, requireProjectRoot, type JsonFailureIssue } from "../utils/project";
import type { CliErrorCode } from "../cli-contract";
import { ExitCode, jsonOutputRequested } from "../cli-contract";
import { findBackendApp, loadManifest, ManifestError, resolveBackendPaths } from "../manifest";
import { legacyCollectionsDir, MIGRATE_COMMAND } from "../utils/legacy-layout";
import { getPMCommands } from "../utils/package-manager";
import { projectCli } from "../utils/project-cli";
import { cliVersion } from "../utils/version";
import {
    applyUpgradePlan,
    detectInstaller,
    downgradedPins,
    findChangedBehaviour,
    findLegacyCliCommands,
    findRuntimeVersionPins,
    installCommand,
    isDowngrade,
    pinnedVersion,
    isExactVersion,
    pinsNotInstalled,
    planUpgrade,
    type Installer,
    rewriteLegacyImports,
    rewriteRemovedNames,
    rewriteRowNames,
    rewriteSlots,
    rewriteLegacyRuntimeImage,
    prereleaseChannel,
    resolveTarget,
    UpgradeError,
    type ChangedPin,
    type LegacyCommandLine,
    type RuntimeVersionPin,
    type NameLeftoverInFile,
    type OverrideFinding,
    type SkippedSpec,
    type SlotLeftoverInFile,
    type SourceDrafts,
    type UnreadableFile,
    type UpgradePlan
} from "../upgrade";
import { renameLegacyProjectFiles, rewriteGitignoreForProjectFiles, type ProjectFileRename } from "../upgrade-project-files";

/** Every flag `cora upgrade` accepts. Its help page and the docs verifier read this. */
export const UPGRADE_FLAGS = {
    "--to": String,
    "--allow-downgrade": Boolean,
    "--drop-local-overrides": Boolean,
    "--no-install": Boolean,
    "--dry-run": Boolean,
    "--json": Boolean
} as const;

function printHelp(): void {
    console.log(`
${chalk.bold("cora upgrade")} — move every @corabase package this project pins to one release

${chalk.bold("Usage")}
  cora upgrade [--to <version|tag>] [options]

${chalk.bold("Options")}
  --to <version|tag>          The release: an exact version (0.21.0) or a dist-tag
                              (latest, canary). Default: latest — or, for a project
                              on a prerelease, its channel (canary), unless latest
                              is newer
  --allow-downgrade           Let a dist-tag move pins to an older release. Without
                              it that is refused; an exact --to version is taken
                              as asked
  --drop-local-overrides      Remove link: and file: overrides of @corabase packages,
                              which win over every pin
  --no-install                Rewrite the package.json files, but do not install
  --dry-run                   Print what would change, and write nothing
  --json                      One JSON document on stdout
  -h, --help                  Show this help

${chalk.bold("What it changes")}
  Every @corabase/* entry in dependencies, devDependencies and optionalDependencies,
  in every package.json under the project that git does not ignore (node_modules,
  dist and its dist-* build outputs, and hidden directories excepted, in a
  repository or not). ^ and ~ are kept.
  peerDependencies on @corabase are left alone, and so are workspace:, link:, file:,
  git and tag specs, which are listed with the reason.
  Overrides in pnpm-workspace.yaml and package.json are bumped the same way, and so
  are the entries of pnpm-workspace.yaml's catalog: and catalogs: blocks, which is
  where a catalog: pin's version lives.
  A project from before the rename (@rebasepro/*) is moved to @corabase/*: its
  dependencies, peerDependencies, overrides, resolutions and catalog entries (and
  the catalog: references to them) are renamed, and every @rebasepro import is
  rewritten — source files, stylesheets, HTML, tsconfig/jsconfig paths — and so
  is the scope in the agent instruction files (CLAUDE.md, AGENTS.md, .cursorrules,
  .windsurfrules, .github/copilot-instructions.md, ai-instructions.md).
  Command lines that run @rebasepro/cli (package.json scripts, CI workflows,
  Dockerfiles) are listed with what to change, and left as written, and so is
  a compose file whose runtime image .env keeps on an older release.
  The files Corabase keeps in the project take their current names: .rebase/ is
  moved to .corabase/, rebase.resources.json to corabase.resources.json, and
  .rebase-dev-url, .rebase-dev-port, .rebase-dev-secrets.json and .rebaseignore
  to their .corabase spellings, with the .gitignore lines and the string literals
  in source that name them. Nothing is overwritten: where both names exist the
  old one is left and listed, and .rebase/ is left alone while \`cora dev\` or
  its database runs from it.
  The admin names 1.0 renamed from Entity and Record to Row follow in the
  project's source: imports from @corabase/cms, @corabase/cms-types and
  @corabase/app and their uses (RecordForm is RowForm, EntityCustomViewParams is
  RowCustomViewParams), the customizeTable options and <CorabaseCMS> props
  (entityActions is rowActions, openEntityMode is openRowMode), CollectionPanel's
  rowActions render prop (renderRowActions), the slot names (row.actions,
  field.before, field.after), the same names in the agent instruction files, and
  the keys of frontend/src/cms/ui-config.json.
  Moving to 0.43 or later, what 0.43 removed is renamed too: every export of a
  @corabase package that has a new name (createRebaseClient is
  createCorabaseClient, the rebase singleton is corabase), \`rebase\` on a
  function's or cron job's context, the Postgres factories' positional arguments,
  and the props and options with a new name. A name is read by what it is imported
  from: one of your own that starts with Rebase stays. What has no new name is
  listed by file and line with what to write, and the project does not build
  until you have done it.

${chalk.bold("Agent skills")}
  Once installed, the skills this project has from \`cora skills install\`
  (.claude/skills, .cursor/rules, .agents/skills, …) are refreshed from the CLI
  just installed, for every assistant they are installed for. Skill files you
  edited are kept. A project already on the release gets the refresh too.

${chalk.bold("Running it again")}
  The pins are written before the install. When the install fails (a registry
  that cannot be reached), run the same command again: it finds node_modules
  behind the pins, installs, and does everything after the install.

${chalk.bold("Examples")}
  cora upgrade                          Move to the newest release on this project's channel
  cora upgrade --to latest --allow-downgrade   Move a canary project back to stable
  cora upgrade --to canary --dry-run    See what the canary would change
  cora upgrade --to 0.21.0 --no-install --json
`.trim());
}

/** What the command reports, human or `--json`. */
export interface UpgradeResult {
    target: string;
    changed: ChangedPin[];
    skipped: SkippedSpec[];
    overrides: OverrideFinding[];
    unreadable: UnreadableFile[];
    installed: boolean;
    dryRun: boolean;
    /**
     * What the same command without `--dry-run` would refuse with, in the
     * `{ error }` envelope's terms; `null` when it would go ahead. Only a dry
     * run sets it: a real run that refuses prints that envelope instead.
     */
    wouldRefuse: UpgradeRefusal | null;
    /**
     * The project's agent skills, refreshed from the CLI just installed — or
     * why not. `null` when the project has none installed.
     */
    skills: SkillsRefresh | null;
    /** The legacy-named project files (`.rebase/`, `rebase.resources.json`, ...) renamed, or left and why. */
    projectFiles: ProjectFileRename[];
    /** The files whose names and arguments 0.43 removed (`createRebaseClient`, `ctx.rebase`, …) are now today's. */
    removedNames: string[];
    /** What 0.43 removed and nothing replaces one for one, by file and line: each is the project's to finish by hand. */
    nameLeftovers: NameLeftoverInFile[];
    /** The files whose admin names renamed for 1.0 (`RecordForm`, `entityActions`, …) now say Row. */
    rowNames: string[];
    /** The files whose overrides and element props (`components`, `appBar`, `homePage`, …) are now slots. */
    slots: string[];
    /** What the slots rewrite could not do, by file and line: each is the project's to finish by hand. */
    slotLeftovers: SlotLeftoverInFile[];
    /** The files whose `rebasepro/server` image reference now names `corabase/server`. */
    runtimeImage: string[];
    /**
     * The command lines (package.json scripts, CI steps, Dockerfiles) that
     * still run `@rebasepro/cli`, left as written: each is to be changed to
     * `@corabase/cli` by hand.
     */
    legacyCommands: LegacyCommandLine[];
    /**
     * The compose files that take the runtime image's tag from
     * `CORABASE_VERSION` (or `REBASE_VERSION`), and the older release `.env`
     * pins it to: the self-hosted runtime's, which the upgrade does not move.
     */
    runtimeVersionPins: RuntimeVersionPin[];
}

/**
 * What `cora upgrade` did about the agent skills a project has installed.
 *
 * The skills ship inside `@corabase/cli`, so moving the pins and installing
 * changes the CLI and leaves the copies in `.claude/skills`, `.cursor/rules`
 * and the rest describing the release before. An agent then writes code for
 * an API the project no longer has. The refresh is part of the upgrade for
 * that reason, not a step for the reader to remember.
 */
export interface SkillsRefresh {
    /** The assistants the project has Corabase skills for (`claude`, `cursor`, …). */
    agents: string[];
    refreshed: boolean;
    /**
     * Why they were not, when they were not: `dry_run`; `not_installed`
     * (`--no-install`, so the new CLI is not there to copy from);
     * `no_project_cli` (the project does not install `@corabase/cli`
     * itself); `failed`.
     */
    reason?: "dry_run" | "not_installed" | "no_project_cli" | "failed";
}

/** A refusal `cora upgrade` answers with, as its `--json` envelope carries it. */
export interface UpgradeRefusal {
    code: CliErrorCode;
    message: string;
    hint?: string;
}

/**
 * The two things this command does outside the project's files: ask the
 * registry what a tag points at, and install. Injectable, so a test runs the
 * whole command without either.
 */
export interface UpgradeIo {
    npmView: (spec: string, cwd: string) => Promise<string>;
    /** `quietStdout`: route the installer's stdout to stderr, so `--json` keeps stdout to itself. */
    install: (command: [string, string[]], cwd: string, quietStdout: boolean) => Promise<void>;
    /** Run the project's own CLI (`bin`, its `bin/cora.js`) with `args`. */
    runProjectCli: (bin: string, args: string[], cwd: string, quietStdout: boolean) => Promise<void>;
}

const defaultIo: UpgradeIo = {
    // Run in the project, so its `.npmrc` — a private registry, a scope
    // mapping — answers the question rather than whatever the CLI was run from.
    npmView: async (spec, cwd) => {
        try {
            return await askNpm(spec, cwd);
        } catch (err) {
            throw new Error(npmFailure(err));
        }
    },
    install: async ([bin, args], cwd, quietStdout) => {
        await execa(bin, args, { cwd, stdio: quietStdout ? ["ignore", 2, "inherit"] : "inherit" });
    },
    runProjectCli: async (bin, args, cwd, quietStdout) => {
        await execa(process.execPath, [bin, ...args], {
            cwd,
            stdio: quietStdout ? ["ignore", 2, "inherit"] : "inherit",
            // The release notice belongs to the command the reader typed, not
            // to the CLI it runs for itself.
            env: { ...process.env, CORABASE_RELEASE_NOTICE_SHOWN: "1" }
        });
    }
};

/**
 * npm's arguments to ask the registry for the version `spec` resolves to.
 *
 * One quick retry, not npm's own two after 10 and 60 seconds: with no network
 * they are 70 silent seconds before a command says so. How long one answer may
 * take stays npm's and the reader's `.npmrc`'s to say: a flag here outranks it,
 * and a private registry can need more than any number worth writing.
 */
export function npmViewVersion(spec: string): string[] {
    return ["view", spec, "version", "--fetch-retries=1", "--fetch-retry-mintimeout=1000", "--fetch-retry-maxtimeout=1000"];
}

/**
 * Ask npm which version `spec` resolves to. Rejects with npm's own failure.
 *
 * npm takes two and a half minutes to give up on a registry whose packets are
 * dropped and ten on one that never answers, and `npm view` prints nothing
 * meanwhile, so after 3 seconds this says what is being waited for. On stderr: `--json` has stdout to itself.
 */
export async function askNpm(spec: string, cwd?: string): Promise<string> {
    const waiting = setTimeout(() => {
        console.error(chalk.gray("  Waiting for the npm registry to answer… npm can take minutes to give up on one it cannot reach."));
    }, 3_000);
    try {
        return (await execa("npm", npmViewVersion(spec), { cwd })).stdout;
    } finally {
        clearTimeout(waiting);
    }
}

/**
 * The one line of a failed `npm view` worth printing.
 *
 * execa's own message is the command line that failed, which says nothing the
 * reader does not know. npm's stderr says why — `404 No match found for version
 * nosuchtag` — under lines that say less (`code E404`, `syscall connect`) and
 * warnings about the reader's npm configuration, which are not the failure.
 */
export function npmFailure(err: unknown): string {
    const stderr = typeof err === "object" && err !== null && "stderr" in err && typeof err.stderr === "string"
        ? err.stderr
        : "";
    const reason = stderr
        .split("\n")
        .filter(line => !/^npm (?:warn|WARN)\b/.test(line))
        .map(line => line.replace(/^npm (?:error|ERR!)\s*/, "").trim())
        .find(line => line !== "" && !/^(?:code|syscall|errno|type)\s/.test(line) && !/^\d{3}$/.test(line));
    return reason ?? (err instanceof Error ? err.message : String(err));
}

/**
 * The one release every moved pin came from, or `null` when they disagreed.
 * A range's `^`/`~` is not part of it: `upgrade --to` keeps each pin's operator.
 */
function previousRelease(plan: UpgradePlan): string | null {
    const versions = new Set(plan.changed.map(pin => pinnedVersion(pin.from)));
    if (versions.size !== 1) return null;
    const [version] = versions;
    return /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version) ? version : null;
}

export async function upgradeCommand(rawArgs: string[], io: UpgradeIo = defaultIo): Promise<void> {
    if (wantsHelp(rawArgs)) {
        printHelp();
        return;
    }

    const { flags } = parseCommandArgs({
        spec: UPGRADE_FLAGS,
        rawArgs,
        commandWords: 1,
        command: "upgrade",
        maxPositionals: 0
    });
    const json = jsonOutputRequested(rawArgs);
    const dryRun = flags["--dry-run"] === true;

    const projectRoot = requireProjectRoot();

    /** Every refusal, in whichever of the two languages was asked for. */
    const refuse = (message: string, code: CliErrorCode, hint?: string, issues?: JsonFailureIssue[]): never => {
        if (json) failAsJson(message, code, hint, issues);
        console.error(chalk.red(`✗ ${message}`));
        for (const issue of issues ?? []) console.error(`  ${chalk.gray(issue.path ?? "")} ${issue.message}`);
        if (hint) console.error(chalk.gray(`  ${hint}`));
        process.exit(ExitCode.Failure);
    };

    // A project whose corabase.json does not load cannot be built on any release,
    // so moving its pins would only move the failure. Said first, and in the
    // same envelope `cora status` uses.
    try {
        loadManifest(projectRoot);
    } catch (err) {
        if (err instanceof ManifestError) {
            refuse(err.message, "manifest_invalid", "Fix corabase.json, then run this again.",
                err.issues.map(issue => ({ path: issue.path, message: issue.message })));
        }
        throw err;
    }

    const requested = flags["--to"];
    let plan: UpgradePlan;
    let channel: string | null = null;
    try {
        const npmView = (spec: string) => io.npmView(spec, projectRoot);
        const planFor = (target: string) =>
            planUpgrade(projectRoot, target, { dropLocalOverrides: flags["--drop-local-overrides"] === true });
        plan = planFor(await resolveTarget(requested ?? "latest", npmView));
        channel = prereleaseChannel(plan.changed.map(pin => pin.from));
        // A project on a prerelease stays on its channel by default: for a
        // canary scaffold `latest` is usually the release *before* it. The
        // channel wins only when it is ahead, so a stable release that has
        // overtaken the channel is still where "upgrade" goes.
        if (requested === undefined && channel) {
            const onChannel = await resolveTarget(channel, npmView).catch(() => null);
            if (onChannel && isDowngrade(onChannel, plan.target)) {
                if (!json) {
                    console.log(chalk.gray(`  This project is on the ${channel} channel, so this stays on it: ${channel} is ${onChannel}.`));
                    console.log(chalk.gray(`  \`cora upgrade --to latest\` is the stable release, ${plan.target}.`));
                }
                plan = planFor(onChannel);
            }
        }
    } catch (err) {
        if (err instanceof UpgradeError) refuse(err.message, err.code, err.hint);
        throw err;
    }

    // Going backwards is never a side effect. A dist-tag — `latest` above all,
    // the default — that names an older release than the project is on is
    // refused unless asked for; an exact `--to` version already is asking.
    const backwards = downgradedPins(plan);
    const exactRequest = requested !== undefined && isExactVersion(requested.trim().replace(/^v(?=\d)/, ""));
    let downgradeRefusal: UpgradeRefusal | null = null;
    if (backwards.length > 0 && !exactRequest && flags["--allow-downgrade"] !== true) {
        const tag = requested?.trim() ?? "latest";
        const current = [...new Set(backwards.map(pin => pinnedVersion(pin.from)))].join(", ");
        downgradeRefusal = {
            code: "downgrade_refused",
            message: `\`${tag}\` is ${plan.target}, older than this project's ${current}: ` +
                `upgrading to it would move ${backwards.length} pin${backwards.length === 1 ? "" : "s"} backwards.`,
            hint: channel
                ? `Stay on the ${channel} channel with \`cora upgrade --to ${channel}\`, or pass --allow-downgrade to move to ${plan.target}.`
                : `Pass --allow-downgrade to move to ${plan.target} anyway, or --to <version> for an exact release.`
        };
    }
    // A dry run goes on to show what would move, and says the real run would
    // stop here — in its document too, where an agent asking "would this work?"
    // reads the answer. Exit 0 either way, as the human output's warning does.
    if (downgradeRefusal && !dryRun) {
        refuse(`${downgradeRefusal.message} Nothing was changed.`, downgradeRefusal.code, downgradeRefusal.hint);
    }

    if (!dryRun) applyUpgradePlan(plan);
    // The packages were renamed from @rebasepro to @corabase: the project's own
    // imports follow its pins, or it would import packages it no longer installs.
    // A dry run writes nothing, so each pass hands the next one its text here.
    const drafts: SourceDrafts = new Map();
    const rewrittenImports = rewriteLegacyImports(projectRoot, dryRun, undefined, drafts);
    if (!json && rewrittenImports.length > 0) {
        console.log(chalk.gray(`  ${dryRun ? "Would rewrite" : "Rewrote"} @rebasepro imports, legacy file names and agent instructions to their Corabase names in ${rewrittenImports.length} file${rewrittenImports.length === 1 ? "" : "s"}.`));
    }
    // The names below exist from 0.43 on: a move to an older release keeps its own.
    const source = isDowngrade(NAMES_CHANGED_SINCE, plan.target)
        ? NOTHING_REWRITTEN
        : await rewriteSource(projectRoot, dryRun, drafts, plan.changed.some(pin => isDowngrade(NAMES_CHANGED_SINCE, pin.from)), plan.target);
    // On the move past the release, or on the run that finishes one whose install failed before it could say so.
    if (!isDowngrade(BEHAVIOUR_CHANGED_SINCE, plan.target) &&
        (plan.changed.some(pin => isDowngrade(BEHAVIOUR_CHANGED_SINCE, pin.from)) || (plan.changed.length === 0 && pinsNotInstalled(projectRoot, plan).length > 0))) {
        source.nameLeftovers = [...source.nameLeftovers, ...await findChangedBehaviour(projectRoot, undefined, drafts)]
            .sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
    }
    if (!json) for (const line of sourceLines(source, dryRun)) console.log(chalk.gray(line));
    // The runtime image is published as corabase/server: the project's compose
    // file, Dockerfile and the like follow, or they pull a repository that is gone.
    const runtimeImage = rewriteLegacyRuntimeImage(projectRoot, dryRun);
    if (!json && runtimeImage.length > 0) {
        console.log(chalk.gray(`  ${dryRun ? "Would point" : "Pointed"} the runtime image at corabase/server (was rebasepro/server) in ${runtimeImage.join(", ")}.`));
    }
    // Command lines that fetch the CLI by its old name are the project's own
    // to change; listed, so a CI job does not fetch the 0.38 CLI after this
    // reported success.
    const legacyCommands = findLegacyCliCommands(projectRoot);
    const runtimeVersionPins = findRuntimeVersionPins(projectRoot, plan.target);
    // The files Corabase keeps in the project follow: `.corabase/` and the rest
    // take their current names, and `.gitignore` keeps ignoring them.
    const projectFiles = renameLegacyProjectFiles(projectRoot, dryRun);
    const gitignoreRewritten = rewriteGitignoreForProjectFiles(projectRoot, dryRun);
    if (!json) {
        for (const line of projectFilesLines(projectFiles, gitignoreRewritten, dryRun)) console.log(chalk.gray(line));
    }
    const wrote = !dryRun && plan.writes.length > 0;
    // Pins already on the target with node_modules behind them: a run before
    // this one moved them and its install never completed. Installing now,
    // and everything after it, is what finishes that upgrade.
    const owedInstall = !dryRun && !wrote ? pinsNotInstalled(projectRoot, plan) : [];
    const install = (wrote || owedInstall.length > 0) && flags["--no-install"] !== true;
    const installer = detectInstaller(projectRoot);
    const [bin, args] = installCommand(installer);
    const installLine = [bin, ...args].join(" ");

    if (!json) {
        printSummary(plan, dryRun);
        if (backwards.length > 0) {
            const pins = `${backwards.length} pin${backwards.length === 1 ? "" : "s"}`;
            console.log(chalk.yellow(exactRequest || flags["--allow-downgrade"] === true
                ? `  ⚠ ${plan.target} is an older release than ${pins} here ${dryRun ? "are" : "were"} on: this is a downgrade.`
                : `  ⚠ ${plan.target} is an older release than ${pins} here are on. A real run refuses it without --allow-downgrade.`));
            console.log("");
        }
    }

    let installed = false;
    if (install) {
        if (!json) console.log(chalk.gray(`  Installing with ${installer}...\n`));
        try {
            await io.install([bin, args], projectRoot, json);
            installed = true;
        } catch {
            // The undo is a command this one already knows, when every pin it
            // moved came from one release: a mistyped `--to` (0.99.0 for
            // 0.29.0) is the commonest way here, and "revert with git" is no
            // answer in a project `cora init --yes` never made a repository.
            const previous = previousRelease(plan);
            refuse(
                `\`${installLine}\` failed.`,
                "install_failed",
                `The package.json edits were kept. Fix what the install reported and run \`${installLine}\` again, ` +
                    (previous
                        ? `or put every pin back with \`cora upgrade --to ${previous}\`.`
                        : "or revert the edits with git.")
            );
        }
    }

    const skills = await refreshSkills(projectRoot, { dryRun, needsInstall: wrote || owedInstall.length > 0, installed, json }, io);

    const result: UpgradeResult = {
        target: plan.target,
        changed: plan.changed,
        skipped: plan.skipped,
        overrides: plan.overrides,
        unreadable: plan.unreadable,
        installed,
        dryRun,
        wouldRefuse: dryRun ? downgradeRefusal : null,
        skills,
        projectFiles,
        ...source,
        runtimeImage,
        legacyCommands,
        runtimeVersionPins
    };

    const databaseNotice = wrote || installed ? await runningDatabaseNotice(projectRoot, plan.target) : [];
    const outgrown = plan.changed.length > 0 ? outgrownCliNotice(plan, installer, dryRun, requested !== undefined) : [];
    const cloud = cloudLinked(projectRoot);
    const legacyNotice = legacyLayoutNotice(projectRoot, plan.target, cloud);

    if (json) {
        console.log(JSON.stringify(result, null, 2));
        for (const line of [...legacyNotice, ...databaseNotice, ...outgrown]) console.error(line);
        return;
    }

    const leftovers = [...source.nameLeftovers, ...source.slotLeftovers];
    const typeCheck = packagesToTypeCheck(projectRoot);
    printOutcome(plan, {
        dryRun, wrote, installed, installLine, owedInstall, cloud, typeCheck,
        wouldRefuse: dryRun ? downgradeRefusal : null,
        migrateFirst: legacyNotice.length > 0,
        leftovers: leftovers.length,
        unchecked: outgrown.length > 0
    });
    const commandsNotice = [...legacyCommandsNotice(legacyCommands), ...runtimeVersionPinsNotice(runtimeVersionPins, plan.target)];
    if (commandsNotice.length > 0) {
        for (const line of commandsNotice) console.log(chalk.yellow(line));
        console.log("");
    }
    const skillsNotice = skillsRefreshNotice(skills);
    if (skillsNotice.length > 0) {
        for (const line of skillsNotice) console.log(skills?.reason === "failed" ? chalk.yellow(line) : chalk.gray(line));
        console.log("");
    }
    if (legacyNotice.length > 0) {
        for (const line of legacyNotice) console.log(chalk.yellow(line));
        console.log("");
    }
    if (databaseNotice.length > 0) {
        for (const line of databaseNotice) console.log(chalk.yellow(line));
        console.log("");
    }
    // Last, because the last line is the one acted on: with places left in the
    // source, that is to finish them, and only then to build.
    if (leftovers.length > 0) {
        for (const line of leftoversNotice(leftovers)) console.log(chalk.yellow(line));
        console.log(chalk.yellow(dryRun
            ? "  A real run leaves them to you too."
            : `  When they are done: ${nextStepsLine({
                cloud,
                typeCheck,
                migrateFirst: legacyNotice.length > 0,
                install: (wrote || owedInstall.length > 0) && !installed ? installLine : undefined
            }).replace(/^[A-Z]/, first => first.toLowerCase())}`));
        console.log("");
    }
    if (outgrown.length > 0) {
        for (const line of outgrown) console.log(chalk.yellow(line));
        console.log("");
    }
}

/**
 * What to say when this CLI is from an earlier minor than the release it moves
 * the project to; nothing otherwise.
 *
 * `cora upgrade` in a project runs the CLI the project is leaving. It moves the
 * pins and installs, but what a release renamed or changed is listed in that
 * release's own CLI, so this one's silence about the source means nothing. Nor
 * can a second run say it: once the pins have moved, the new CLI takes the
 * project for one that was already there.
 */
function outgrownCliNotice(plan: UpgradePlan, installer: Installer, dryRun: boolean, exact: boolean): string[] {
    const own = cliVersion();
    const minor = (version: string): string | undefined => /^\d+\.\d+(?=\.)/.exec(version)?.[0];
    if (!minor(own) || minor(own) === minor(plan.target) || !isDowngrade(plan.target, own)) return [];
    const command = getPMCommands(installer === "pnpm" ? "pnpm" : "npm")
        .dlx(`@corabase/cli@${plan.target}`, exact ? ["upgrade", "--to", plan.target] : ["upgrade"]).join(" ");
    const previous = previousRelease(plan);
    return [
        `⚠ This is Corabase CLI ${own}: it does not know what ${plan.target} renamed or changed, so it did not look for that in your code.`,
        dryRun
            ? `  Use the new release's own: \`${command}\`.`
            : `  To have it renamed and listed, ${previous ? `put the pins back with \`cora upgrade --to ${previous}\`` : "put the package.json files back with git"}, then run \`${command}\`.`
    ];
}

/** The release that removed the old names: a project moving to it, or past it, has them renamed. Its prereleases included. */
const NAMES_CHANGED_SINCE = "0.43.0-0";

/** The release from which some calls and flags do something else under the name they had: {@link findChangedBehaviour}. */
const BEHAVIOUR_CHANGED_SINCE = "0.44.0-0";

/** What the rewrites of the project's own source did, as {@link UpgradeResult} carries it. */
type SourceRewrite = Pick<UpgradeResult, "removedNames" | "nameLeftovers" | "rowNames" | "slots" | "slotLeftovers">;
const NOTHING_REWRITTEN: SourceRewrite = { removedNames: [], nameLeftovers: [], rowNames: [], slots: [], slotLeftovers: [] };

/**
 * Bring the project's own source to the names and shapes of 0.43 and of the
 * release it moves to, in order: what 0.43 removed or a later one renamed, the admin's options and slot names (Entity and Record are
 * Row), then the overrides and element props, which are slots.
 */
async function rewriteSource(projectRoot: string, dryRun: boolean, drafts: SourceDrafts, positional: boolean, target: string): Promise<SourceRewrite> {
    const removed = await rewriteRemovedNames(projectRoot, { dryRun, drafts, positional, target });
    const rowNames = await rewriteRowNames(projectRoot, dryRun, undefined, drafts);
    const slots = await rewriteSlots(projectRoot, dryRun, undefined, drafts);
    // Read again from the finished files, so the lines are the ones the reader opens.
    const left = removed.leftovers.length === 0
        ? removed
        : await rewriteRemovedNames(projectRoot, { dryRun: true, drafts: new Map(drafts), positional: false, target });
    return { removedNames: removed.changed, nameLeftovers: left.leftovers, rowNames, slots: slots.changed, slotLeftovers: slots.leftovers };
}

function sourceLines(source: SourceRewrite, dryRun: boolean): string[] {
    const files = (names: readonly string[]): string => `${names.length} file${names.length === 1 ? "" : "s"}`;
    return [
        ...(source.removedNames.length > 0 ? [`  ${dryRun ? "Would rename" : "Renamed"} what 0.43 removed and what was renamed since (the Rebase names, moved and renamed exports and props, positional arguments) in ${files(source.removedNames)}.`] : []),
        ...(source.rowNames.length > 0 ? [`  ${dryRun ? "Would rename" : "Renamed"} the admin's Entity and Record names to their Row names in ${files(source.rowNames)}.`] : []),
        ...(source.slots.length > 0 ? [`  ${dryRun ? "Would write" : "Wrote"} the overrides and element props as slots in ${files(source.slots)}.`] : [])
    ];
}

/**
 * Refresh the agent skills the project has installed, with the CLI it now
 * pins.
 *
 * Run through the project's own `@corabase/cli` rather than in this process:
 * this process is the release the upgrade moved away from, and the skills it
 * would copy are the ones it shipped with. Runs whenever the project's
 * `node_modules` matches its pins — after an install, and also when nothing
 * moved and nothing was owed, so `cora upgrade` on a project already on the
 * newest release still brings skills a dependency bot left behind up to it.
 *
 * Never fails the upgrade: the pins moved and installed, and a skills copy
 * that did not refresh is said, with the command that does it.
 */
async function refreshSkills(
    projectRoot: string,
    state: {
        dryRun: boolean;
        /** The pins moved, or an earlier run's install never completed: node_modules is behind them. */
        needsInstall: boolean;
        installed: boolean;
        json: boolean;
    },
    io: UpgradeIo
): Promise<SkillsRefresh | null> {
    const { agentsWithInstalledSkills } = await import("./skills");
    const agents: string[] = agentsWithInstalledSkills(projectRoot);
    if (agents.length === 0) return null;
    if (state.dryRun) return { agents, refreshed: false, reason: "dry_run" };
    if (state.needsInstall && !state.installed) return { agents, refreshed: false, reason: "not_installed" };
    const cli = projectCli(projectRoot);
    if (!cli) return { agents, refreshed: false, reason: "no_project_cli" };
    if (!state.json) console.log(chalk.gray(`  Refreshing agent skills with @corabase/cli ${cli.version}...`));
    try {
        await io.runProjectCli(cli.bin, ["skills", "install", "--agent", agents.join(",")], projectRoot, state.json);
        return { agents, refreshed: true };
    } catch {
        return { agents, refreshed: false, reason: "failed" };
    }
}

/** What to say about the skills refresh, after the outcome line; nothing when it went as expected. */
export function skillsRefreshNotice(skills: SkillsRefresh | null): string[] {
    if (!skills || skills.refreshed) return [];
    const which = skills.agents.join(", ");
    switch (skills.reason) {
        case "dry_run":
            return [`  A real run also refreshes this project's agent skills (${which}) from the new CLI.`];
        case "not_installed":
            return [`  This project's agent skills (${which}) come from the CLI: after installing, run \`cora skills install\` to bring them to the new release.`];
        case "no_project_cli":
            return [
                `  This project's agent skills (${which}) come from @corabase/cli, which the project does not install itself.`,
                "  Update the CLI you run it with, then run `cora skills install`."
            ];
        default:
            return [`⚠ The agent skills (${which}) were not refreshed. Run \`cora skills install\` to bring them to the new release.`];
    }
}

/** What the rewrites left for the project, one line each; nothing when they left nothing. */
export function leftoversNotice(leftovers: readonly NameLeftoverInFile[]): string[] {
    if (leftovers.length === 0) return [];
    return [
        `⚠ ${leftovers.length} place${leftovers.length === 1 ? "" : "s"} in your source to finish by hand. The project may not build, or not work as it did, until ${leftovers.length === 1 ? "it is" : "they are"} done:`,
        ...leftovers.map(({ file, line, message }) => `    ${file}:${line}  ${message}`)
    ];
}

/** What to say about the command lines that still run `@rebasepro/cli`; nothing when there are none. */
export function legacyCommandsNotice(commands: readonly LegacyCommandLine[]): string[] {
    if (commands.length === 0) return [];
    return [
        `⚠ ${commands.length === 1 ? "This command line still runs" : "These command lines still run"} the CLI by its old name, @rebasepro/cli, which stops at 0.38 and does not work with @corabase packages:`,
        ...commands.map(command => `    ${command.file}:${command.line}  ${command.text}`),
        "  Change @rebasepro/cli to @corabase/cli in each; it installs the same `rebase` command beside `cora`. They were left as written."
    ];
}

/** What to say about a compose file whose runtime image this upgrade leaves behind; nothing when there is none. */
export function runtimeVersionPinsNotice(pins: readonly RuntimeVersionPin[], target: string): string[] {
    return pins.flatMap(pin => [
        `⚠ ${pin.file}:${pin.line} tags the runtime image with \${${pin.variable}}` +
            (pin.value ? `, which .env pins to ${pin.value}.` : ", which .env does not set (the file's default applies)."),
        `  That is the self-hosted runtime's release, and this upgrade did not move it: set ${pin.variable}=${target} in .env to run ${target}.`,
        ...(pin.variable === "REBASE_VERSION"
            ? [`  The docs and new projects call it CORABASE_VERSION; compose does not read one name for the other, so rename it in ${pin.file} and .env together, or keep REBASE_VERSION.`]
            : [])
    ]);
}

/**
 * What to say about this project's managed database when an older CLI started
 * it, or nothing.
 *
 * The daemon outlives every command and the database proxy runs inside it, so
 * moving the pins does not move the proxy: the old one, with whatever the
 * upgrade fixed in it, kept serving until `cora db stop` or thirty idle
 * minutes — and under a running `cora dev` it never idles. The upgraded CLI
 * restarts it when nothing is connected (`daemonOutdated`); this says so, and
 * what to do while something is.
 */
export async function runningDatabaseNotice(projectRoot: string, target: string): Promise<string[]> {
    const { daemonOutdated, findRunningDaemon } = await import("../dev-db/daemon");
    const state = await findRunningDaemon(projectRoot);
    if (!state || !daemonOutdated(state.cliVersion, target)) return [];
    const startedBy = state.cliVersion ? `Corabase CLI ${state.cliVersion}` : "an earlier Corabase CLI";
    return [
        `⚠ This project's development database is still running, started by ${startedBy}, and its database proxy is that CLI's until it restarts.`,
        `  The next command that needs it restarts it on ${target} when nothing is connected to it. ` +
        "While `cora dev` runs, stop it, then run `cora db stop`. Data is kept."
    ];
}

/** Changes grouped by file, then what was left alone and why, then overrides. */
function printSummary(plan: UpgradePlan, dryRun: boolean): void {
    console.log("");
    console.log(`${chalk.bold("Corabase")} — ${dryRun ? "what upgrading" : "upgrading"} @corabase packages to ${chalk.cyan(plan.target)}${dryRun ? " would change" : ""}`);

    const byFile = new Map<string, ChangedPin[]>();
    for (const pin of plan.changed) byFile.set(pin.file, [...(byFile.get(pin.file) ?? []), pin]);
    const nameWidth = Math.max(0, ...plan.changed.map(pin => pin.name.length));
    for (const [file, pins] of byFile) {
        console.log("");
        console.log(`  ${chalk.bold(file)}`);
        for (const pin of pins) {
            const field = pin.field === "dependencies" ? "" : chalk.gray(`  ${pin.field}`);
            const older = isDowngrade(pin.from, pin.to) ? chalk.yellow("  (older)") : "";
            console.log(`    ${pin.name.padEnd(nameWidth)}  ${chalk.gray(pin.from)} → ${chalk.green(pin.to)}${field}${older}`);
        }
    }

    if (plan.skipped.length > 0) {
        console.log("");
        console.log(`  ${chalk.bold("Left alone")}`);
        for (const skip of plan.skipped) {
            console.log(`    ${skip.name}  ${chalk.gray(skip.spec)}  ${chalk.gray(`(${skip.file}, ${skip.field})`)}`);
            console.log(chalk.gray(`      ${skip.reason}`));
        }
    }

    if (plan.overrides.length > 0) {
        console.log("");
        console.log(`  ${chalk.bold("Overrides")}`);
        for (const override of plan.overrides) {
            const where = chalk.gray(`(${override.file})`);
            if (override.action === "bumped") {
                console.log(`    ${override.name}  ${chalk.gray(override.spec)} → ${chalk.green(override.to ?? "")}  ${where}`);
            } else if (override.action === "removed-local") {
                console.log(`    ${override.name}  ${chalk.gray(override.spec)}  ${where}  ${chalk.green(dryRun ? "would be removed" : "removed")}`);
            } else {
                console.log(`    ${chalk.yellow("⚠")} ${override.name} → ${override.spec}  ${where}`);
                console.log(chalk.yellow("      local override — wins over every pin, the upgrade will not reach these packages"));
            }
        }
        if (plan.overrides.some(o => o.action === "kept-local")) {
            console.log(chalk.gray("      Run again with --drop-local-overrides to remove them."));
        }
    }

    if (plan.unreadable.length > 0) {
        console.log("");
        console.log(`  ${chalk.bold("Not read")}`);
        for (const entry of plan.unreadable) {
            console.log(`    ${entry.file}  ${chalk.gray(entry.reason)}`);
        }
    }
    console.log("");
}

/** The first release that builds from `backend/schema` and no longer from `config/collections`. */
const TABLES_LAYOUT_SINCE = "0.31.0-0";

/**
 * What to say about a project still on `config/collections`, or nothing.
 *
 * A target of 0.31 or later builds
 * from `backend/schema` only, so for such a project "run `cora build`" is the
 * wrong next step: the build refuses it. SongBuzz was told exactly that on
 * 2026-11-16, built, and found out from the platform after a full upload.
 */
function legacyLayoutNotice(projectRoot: string, target: string, cloud: boolean): string[] {
    // Canaries of 0.31 included: `-0` sorts below every prerelease of it.
    if (isDowngrade(TABLES_LAYOUT_SINCE, target)) return [];
    let tablesDir: string;
    try {
        const backend = findBackendApp(loadManifest(projectRoot).manifest);
        if (!backend || backend.app.type !== "backend" || backend.app.runtime === "custom") return [];
        tablesDir = resolveBackendPaths(backend.app, projectRoot).tables;
    } catch {
        return [];
    }
    const legacy = legacyCollectionsDir(projectRoot, tablesDir);
    if (!legacy) return [];
    return [
        `⚠ This project's tables are still in ${legacy}, and this release builds and deploys ${tablesDir} only.`,
        `  Run \`${MIGRATE_COMMAND}\` next (\`--dry-run\` first to see the files), commit, then ` +
            (cloud ? "`cora build` and `cora cloud deploy`." : `${OWN_DEPLOY}.`)
    ];
}

function printOutcome(
    plan: UpgradePlan,
    outcome: {
        dryRun: boolean;
        wrote: boolean;
        installed: boolean;
        installLine: string;
        /** Packages whose pins were already on the target and whose install had not completed: {@link pinsNotInstalled}. */
        owedInstall: string[];
        /** Linked to Corabase Cloud ({@link cloudLinked}): the next step is `cora cloud deploy`. */
        cloud: boolean;
        /** {@link packagesToTypeCheck}. */
        typeCheck: string;
        wouldRefuse: UpgradeRefusal | null;
        /** The project must run the collections codemod before it builds: see {@link legacyLayoutNotice}. */
        migrateFirst?: boolean;
        /** How many places the rewrites left in the project's source. Not a success yet, and the closing notice has the next step. */
        leftovers: number;
        /** This CLI is older than the target and did not look for what it changed: {@link outgrownCliNotice}. */
        unchecked: boolean;
    }
): void {
    // A tick is for a project that is ready to build.
    const done = (sentence: string): string => outcome.leftovers === 0
        ? outcome.unchecked
            ? chalk.yellow(`⚠ ${sentence} Your source was not checked for what changed: see the end of this output.`)
            : chalk.green(`✓ ${sentence}`)
        : chalk.yellow(`⚠ ${sentence} Your source is not finished: see the end of this output.`);
    const moved = plan.changed.length + plan.overrides.filter(o => o.action !== "kept-local").length;
    // What the project is not moved off by this command: every pin it left
    // alone, and every local override that wins over the pins it did move.
    const leftAlone = plan.skipped.length + plan.overrides.filter(o => o.action === "kept-local").length;
    const entries = (n: number): string => `${n} entr${n === 1 ? "y" : "ies"}`;

    // Nothing to move, but node_modules was behind the pins: the install an
    // earlier run could not finish. Never "already on" — that is the sentence
    // that sent a half-upgraded project on without its install.
    if (!outcome.dryRun && !outcome.wrote && outcome.owedInstall.length > 0) {
        const packages = outcome.owedInstall.length;
        if (outcome.installed) {
            console.log(done(
                `The pins were already on ${plan.target}; installed the ${packages} package${packages === 1 ? "" : "s"} an earlier run had not.`));
            if (outcome.leftovers === 0) console.log(chalk.gray(`  ${nextStepsLine({ cloud: outcome.cloud, typeCheck: outcome.typeCheck, migrateFirst: outcome.migrateFirst === true })}`));
        } else {
            console.log(chalk.yellow(
                `⚠ The pins are on ${plan.target}, but node_modules is not: ${outcome.owedInstall.join(", ")} ${packages === 1 ? "is" : "are"} missing or older.`));
            console.log(chalk.gray(`  Install with \`${outcome.installLine}\` to finish the upgrade.`));
        }
        console.log("");
        return;
    }

    // Nothing moved is only "already on" the target when nothing was left
    // alone either. A project whose every pin was skipped — a dist-tag, a
    // `workspace:` link, a catalog it could not find — is on whatever those
    // resolve to, and saying otherwise is the one sentence it must not print.
    if (moved === 0 && leftAlone > 0) {
        if (plan.unchanged > 0) {
            console.log(done(
                `Every pin this can move is already on ${plan.target}; ${entries(leftAlone)} ${leftAlone === 1 ? "was" : "were"} left alone, above.`));
        } else if (outcome.dryRun) {
            console.log(chalk.yellow(
                `  Nothing to move to ${plan.target}: ${entries(leftAlone)} ${leftAlone === 1 ? "is" : "are"} left alone, above.`));
        } else {
            console.log(chalk.yellow(
                `⚠ Nothing moved to ${plan.target}: ${entries(leftAlone)} ${leftAlone === 1 ? "was" : "were"} left alone, above.`));
        }
        console.log("");
        return;
    }

    if (outcome.dryRun) {
        // "Run it without --dry-run" is the one thing not to say after the
        // warning above that a real run refuses it: the last line is the one
        // acted on, so it names what to type instead.
        console.log(chalk.gray(moved === 0
            ? `  Nothing to change: this project is already on ${plan.target}.`
            : outcome.wouldRefuse
                ? `  Dry run — nothing was written, and a real run refuses it. ${outcome.wouldRefuse.hint}`
                : "  Dry run — nothing was written. Run it without --dry-run to apply."));
        console.log("");
        return;
    }

    if (!outcome.wrote) {
        console.log(done(`This project is already on ${plan.target}.`));
        console.log("");
        return;
    }

    const files = plan.writes.length;
    console.log(done(
        `Moved ${moved} entr${moved === 1 ? "y" : "ies"} in ${files} file${files === 1 ? "" : "s"} to ${plan.target}` +
            `${outcome.installed ? " and installed" : ""}.`
    ));
    // The notice printed after this names the step between; this line must not
    // contradict it with "build" as the next thing to type.
    if (outcome.leftovers === 0) console.log(chalk.gray(`  ${nextStepsLine({
        cloud: outcome.cloud,
        typeCheck: outcome.typeCheck,
        migrateFirst: outcome.migrateFirst === true,
        install: outcome.installed ? undefined : outcome.installLine
    })}`));
    console.log("");
}

/** What there is to type-check after a move: the packages a scaffold has, by name, or the project where it is laid out another way. */
function packagesToTypeCheck(projectRoot: string): string {
    const packages = ["backend", "frontend"].filter(name => fs.existsSync(path.join(projectRoot, name, "tsconfig.json")));
    return packages.length > 0 ? packages.map(name => `\`${name}\``).join(" and ") : "the project";
}

/** The deploy step of a project that is not on Corabase Cloud: its own, whatever that is. */
const OWN_DEPLOY = "build and deploy it the way this project does";

/**
 * What {@link renameLegacyProjectFiles} did, one line each, for the human
 * output: the renames, then what was left and why.
 */
export function projectFilesLines(renames: readonly ProjectFileRename[], gitignoreRewritten: boolean, dryRun: boolean): string[] {
    const lines: string[] = [];
    const moved = renames.filter(rename => rename.status === "moved" || rename.status === "merged");
    if (moved.length > 0) {
        lines.push(`  ${dryRun ? "Would rename" : "Renamed"} ${moved.map(rename => `${rename.from} → ${rename.to}`).join(", ")}.`);
    }
    for (const rename of renames) {
        if (rename.status === "busy") {
            lines.push(`  Left ${rename.from} as it is: \`cora dev\` or its database is running from it. Stop it and run \`cora upgrade\` again to move it to ${rename.to}.`);
        } else if (rename.kept && rename.kept.length > 0) {
            lines.push(`  Left ${rename.kept.map(child => `${rename.from}/${child}`).join(", ")}: ${rename.to} has its own. Delete the old one${rename.kept.length === 1 ? "" : "s"} once you no longer need ${rename.kept.length === 1 ? "it" : "them"}.`);
        } else if (rename.status === "both") {
            lines.push(`  Left ${rename.from}: ${rename.to} exists too, and is the one Corabase reads. Delete ${rename.from} once you no longer need it.`);
        }
    }
    if (gitignoreRewritten) lines.push(`  ${dryRun ? "Would update" : "Updated"} .gitignore for the new names.`);
    return lines;
}

/**
 * Whether the project is linked to a Corabase Cloud project: a
 * `.corabase/cloud.json`, or the legacy `.rebase/cloud.json`, holding a JSON
 * object.
 *
 * Only then is `cora cloud deploy` the next step. A self-hosted app — a
 * custom runtime, its own Dockerfile or deploy script — was told to deploy to a
 * platform it has never been linked to.
 */
export function cloudLinked(projectRoot: string): boolean {
    return [path.join(projectRoot, ".corabase", "cloud.json"), path.join(projectRoot, ".rebase", "cloud.json")].some(file => {
        try {
            const link: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
            return typeof link === "object" && link !== null && !Array.isArray(link);
        } catch {
            return false;
        }
    });
}

/**
 * The closing line: what to run after the upgrade, as one sentence. The
 * install when it did not run, the collections codemod when the project still
 * needs it, then `cora build` and `cora cloud deploy` on a project linked to
 * Corabase Cloud ({@link cloudLinked}), or its own build and deploy otherwise.
 */
export function nextStepsLine(steps: { cloud: boolean; typeCheck: string; migrateFirst: boolean; install?: string }): string {
    const sentence = [
        ...(steps.install ? [`install with \`${steps.install}\``] : []),
        ...(steps.migrateFirst ? [`run \`${MIGRATE_COMMAND}\``] : []),
        // What the rewrites could not see, the compiler does.
        `type-check ${steps.typeCheck}`,
        steps.cloud ? "run `cora build`, then `cora cloud deploy`" : OWN_DEPLOY
    ].join(", then ");
    return `${sentence.charAt(0).toUpperCase()}${sentence.slice(1)}.`;
}
