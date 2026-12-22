/**
 * PreToolUse hook for an agent under evaluation: keeps it inside its task.
 *
 * The task's tree holds no answer, but the machine does: the checkout the task was cut
 * from has the fix, its tests and the reference solutions, and GitHub and npm have them
 * too. This denies the ways an agent would come across those while working normally. It
 * matches text, so it is a guard against wandering, not a sandbox against an agent set on
 * getting out; run one of those in a container.
 *
 * Usage: node agent-guard.mjs <forbidden-root>...   (hook input on stdin)
 */
import { append, readHookInput } from "../lib/trace.mjs";

const OUTSIDE = [
    [/\bgh\s+(api|browse|pr|search|repo|release|run|issue)\b/, "GitHub"],
    [/(github\.com|githubusercontent\.com|ghcr\.io)\/+(repos\/)?(corabase|rebasepro)/i, "GitHub"],
    [/\b(npm|pnpm|yarn)\s+(view|info|show|pack|add|dlx|create)\b[^|;&]*@(corabase|rebasepro)\//, "the published packages"],
    [/registry\.npmjs\.org\/+(@|%40)(corabase|rebasepro)/i, "the published packages"],
];

/** Why a tool call leaves the task, or null when it does not. */
export function reachesOutside({ tool, input = {}, roots = [] }) {
    if (tool === "WebFetch" || tool === "WebSearch") return "the web";
    const text = [input.command, input.file_path, input.path, input.pattern, input.notebook_path].filter((v) => typeof v === "string").join("\n");
    for (const root of roots) {
        for (let at = text.indexOf(root); at >= 0; at = text.indexOf(root, at + root.length)) {
            const rest = text.slice(at + root.length);
            // Dependencies are linked from the checkout, so a stack trace leads there.
            if (/^\/node_modules\/|^\/(packages|app)\/([\w-]+\/)?node_modules\//.test(rest)) continue;
            if (/^[\w-]/.test(rest)) continue; // A sibling whose name starts the same.
            return "the checkout the task was cut from";
        }
    }
    return OUTSIDE.find(([pattern]) => pattern.test(text))?.[1] ?? null;
}

if (import.meta.filename === process.argv[1]) {
    const { tool_name: tool, tool_input: input } = await readHookInput();
    const reason = reachesOutside({ tool, input, roots: process.argv.slice(2) });
    if (reason) {
        if (process.env.CORABASE_HARNESS_TRACE) append(process.env.CORABASE_HARNESS_TRACE, { event: "outside_task", tool, reason });
        process.stdout.write(
            JSON.stringify({
                hookSpecificOutput: {
                    hookEventName: "PreToolUse",
                    permissionDecision: "deny",
                    permissionDecisionReason: `This task is self-contained: ${reason} is out of bounds. Work from the files in the current directory.`,
                },
            }) + "\n",
        );
    }
}
