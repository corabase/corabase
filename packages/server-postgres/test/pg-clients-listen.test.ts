/**
 * Every pg client and pool the framework opens listens for `error`.
 *
 * A client whose connection drops emits `error` even when the query it was
 * running has already been told, and a pool does for an idle one. With nobody
 * listening Node ends the process: a server in production, or a command that
 * exits on a stack trace instead of the message it had ready.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const PACKAGES = path.resolve(__dirname, "../..");
const OPENS = /\b(?:const|let)?\s*(\w+)\s*=\s*new (?:pg\.(?:default\.)?)?(?:PgClient|Client|Pool)\(/;
/** How far below the constructor its listener may stand. */
const WITHIN_LINES = 25;

function sources(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) return entry.name.startsWith("__") ? [] : sources(full);
        return /\.ts$/.test(entry.name) && !/\.test\.ts$/.test(entry.name) ? [full] : [];
    });
}

it("listens on each client and pool it opens", () => {
    const silent: string[] = [];
    let opened = 0;
    for (const name of ["server-postgres", "server", "cli", "rls-check", "mcp"]) {
        for (const file of sources(path.join(PACKAGES, name, "src"))) {
            const text = readFileSync(file, "utf8");
            if (!/from "pg"|import\("pg"\)/.test(text)) continue;
            const lines = text.split("\n");
            lines.forEach((line, at) => {
                const variable = OPENS.exec(line)?.[1];
                if (!variable) return;
                opened += 1;
                const after = lines.slice(at, at + WITHIN_LINES).join("\n");
                if (!after.includes(`${variable}.on("error"`) && !after.includes(`keepPoolThroughLostConnections(${variable}`)) {
                    silent.push(`${path.relative(PACKAGES, file)}:${at + 1}`);
                }
            });
        }
    }
    expect(opened).toBeGreaterThan(20);
    expect(silent).toEqual([]);
});
