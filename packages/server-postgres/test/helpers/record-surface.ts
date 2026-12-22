/**
 * Hands what a test saw to `tooling/scripts/recorded-surface.mjs`, which
 * compares it with the committed baseline, or records it under
 * `WRITE_SURFACES=1`. A process of its own because the gate's scripts are ES
 * modules and jest runs this package as CommonJS.
 */
import { spawnSync } from "node:child_process";
import path from "node:path";

const SCRIPT = path.resolve(__dirname, "../../../../tooling/scripts/recorded-surface.mjs");

/** One thing seen: see `Observation` in recorded-surface.mjs. */
export interface Observation {
    section: string;
    subject: string;
    caller?: string;
    body?: unknown;
    media?: string;
    opaque?: string[];
    maps?: string[];
}

/** Throws with the gate's own message when a recorded line went or changed. */
export function holdSurface(name: "responses" | "cora-tables" | "cli-json", seen: Observation[]): void {
    const run = spawnSync(process.execPath, [SCRIPT, name], { input: JSON.stringify(seen), encoding: "utf8" });
    if (run.status !== 0) throw new Error(run.stdout.trim() || run.stderr);
    process.stdout.write(run.stdout);
}

/** The value at a dotted path of a JSON body, for the next request to use. */
export function valueAt(body: unknown, dotted: string): unknown {
    return dotted.split(".").reduce<unknown>((value, key) =>
        typeof value === "object" && value !== null ? Object.entries(value).find(([name]) => name === key)?.[1] : undefined, body);
}

/** The same, for a value that has to be a string. */
export function textAt(body: unknown, dotted: string): string {
    const value = valueAt(body, dotted);
    if (typeof value !== "string") throw new Error(`expected a string at ${dotted} of ${JSON.stringify(body)}`);
    return value;
}
