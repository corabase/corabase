/**
 * Builds a small project on packages laid out as the published ones are (one
 * file per module behind a barrel) with the scaffold's config, and prints as
 * JSON what the page loads at start and what each chunk holds.
 *
 * Run by `chunk_groups.test.ts` in a child process: Vite 8 is ESM only, and
 * this package's Jest runs CommonJS.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { build } from "vite";

import { corabaseBackendGuard } from "../../src/backend_guard.ts";
import { corabaseManualChunks } from "../../src/chunk_groups.ts";

const COMPONENTS = ["Button", "Label", "Tabs", "Sheet", "Table", "Board"];
const ICONS = ["Plus", "Lock", "Trash", "Play", "Pause", "Square"];

const module = (name, text = "") => `${text}export const ${name} = () => "${name} ${"x".repeat(400)}";\n`;
const barrel = (names, dir) => names.map(name => `export { ${name} } from "./${dir}/${name}.js";`).join("\n");
const pkg = (name) => JSON.stringify({ name, type: "module", main: "dist/index.js", sideEffects: false });

const files = {
    "corabase.json": "{}",
    "frontend/index.html": "<!doctype html><html><body><script type=\"module\" src=\"/src/main.js\"></script></body></html>",
    "frontend/src/main.js": [
        "import { Button, Label, Tabs } from \"@corabase/ui\";",
        "import { useApp } from \"@corabase/app\";",
        "import { Lock } from \"lucide-react\";",
        "console.log(Button(), Label(), Tabs(), Lock(), useApp());",
        "window.open1 = () => import(\"./table.js\").then(m => m.show());",
        "window.open2 = () => import(\"./board.js\").then(m => m.show());",
        "window.icons = () => import(\"./icon_map.js\").then(m => m.icons);"
    ].join("\n"),
    "frontend/src/table.js": "import { Table, Button, Label, Sheet } from \"@corabase/ui\";\nimport { Lock, Play, Pause, Square, Plus } from \"lucide-react\";\nexport const show = () => [Table, Button, Label, Sheet, Lock, Play, Pause, Square, Plus].map(f => f());\n",
    "frontend/src/board.js": "import { Board, Tabs } from \"@corabase/ui\";\nimport { useApp } from \"@corabase/app\";\nexport const show = () => [Board, Tabs, useApp].map(f => f());\n",
    "frontend/src/icon_map.js": "import * as all from \"lucide-react\";\nexport const icons = { ...all };\n",
    "frontend/node_modules/@corabase/ui/package.json": pkg("@corabase/ui"),
    "frontend/node_modules/@corabase/ui/dist/index.js": barrel(COMPONENTS, "components"),
    ...Object.fromEntries(COMPONENTS.map(name => [`frontend/node_modules/@corabase/ui/dist/components/${name}.js`, module(name)])),
    "frontend/node_modules/@corabase/app/package.json": pkg("@corabase/app"),
    "frontend/node_modules/@corabase/app/dist/index.js": "export { useApp } from \"./hooks/useApp.js\";",
    "frontend/node_modules/@corabase/app/dist/hooks/useApp.js": module("useApp"),
    "frontend/node_modules/lucide-react/package.json": pkg("lucide-react"),
    "frontend/node_modules/lucide-react/dist/index.js": barrel(ICONS, "icons"),
    ...Object.fromEntries(ICONS.map(name => [`frontend/node_modules/lucide-react/dist/icons/${name}.js`, module(name)]))
};

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "corabase-chunk-groups-")));
try {
    for (const [name, text] of Object.entries(files)) {
        const file = path.join(root, name);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, text);
    }
    /** Chunk by chunk: the modules in it, and whether the page loads it at start. */
    const run = async (manualChunks) => {
        const result = await build({
            configFile: false,
            root: path.join(root, "frontend"),
            logLevel: "silent",
            plugins: [corabaseBackendGuard()],
            build: { write: false, rollupOptions: { output: { manualChunks } } }
        });
        const chunks = result.output.filter(output => output.type === "chunk");
        const byFile = new Map(chunks.map(chunk => [chunk.fileName, chunk]));
        const atStart = new Set();
        const queue = chunks.filter(chunk => chunk.isEntry);
        for (const chunk of queue) {
            if (atStart.has(chunk)) continue;
            atStart.add(chunk);
            queue.push(...chunk.imports.map(name => byFile.get(name)).filter(Boolean));
        }
        return chunks.map(chunk => ({
            name: chunk.name,
            atStart: atStart.has(chunk),
            modules: Object.entries(chunk.modules).filter(([, info]) => info.renderedLength > 0).map(([id]) => path.basename(id, ".js"))
        }));
    };
    console.log(JSON.stringify({
        scaffold: await run(corabaseManualChunks),
        own: await run(id => (id.includes("/ui/dist/components/") ? "mine" : undefined))
    }));
} finally {
    fs.rmSync(root, { recursive: true, force: true });
}
