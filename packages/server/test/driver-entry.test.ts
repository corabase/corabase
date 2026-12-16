/**
 * `@corabase/server/driver` names the contract a database driver imports from
 * the server (src/driver.ts). The Postgres driver still imports those names
 * from the root, because the runtime image may supply a server older than
 * this entry; this keeps the two in step: every name it imports from
 * `@corabase/server` must be listed in the driver entry.
 */
import fs from "node:fs";
import path from "node:path";

const here = __dirname;
const driverSrc = path.resolve(here, "../../server-postgres/src");

function filesUnder(dir: string): string[] {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) return filesUnder(p);
        return /\.(ts|tsx)$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [p] : [];
    });
}

function namesIn(list: string): string[] {
    return list.split(",").map(s => s.replace(/\/\*[\s\S]*?\*\//g, "").trim().replace(/^type\s+/, "").split(/\s+as\s+/)[0]).filter(Boolean);
}

describe("@corabase/server/driver", () => {
    const entry = fs.readFileSync(path.resolve(here, "../src/driver.ts"), "utf8");
    const listed = new Set([...entry.matchAll(/export\s+(?:type\s+)?\{([^}]*)\}\s*from/g)].flatMap(m => namesIn(m[1])));

    it("lists every server name the Postgres driver imports", () => {
        const imported = new Set<string>();
        for (const file of filesUnder(driverSrc)) {
            const text = fs.readFileSync(file, "utf8");
            for (const m of text.matchAll(/import\s+(?:type\s+)?\{([^}]*)\}\s*from\s*"@corabase\/server"/g)) {
                for (const n of namesIn(m[1])) imported.add(n);
            }
        }
        expect(imported.size).toBeGreaterThan(20);
        expect([...imported].filter(n => !listed.has(n)).sort()).toEqual([]);
    });

    it("re-exports only from the root, so no name gets a second copy of server state", () => {
        const sources = [...entry.matchAll(/\}\s*from\s*"([^"]+)"/g)].map(m => m[1]);
        expect(new Set(sources)).toEqual(new Set(["./index"]));
    });
});
