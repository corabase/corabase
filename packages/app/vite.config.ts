import path from "path";

import { defineConfig } from "vite";
import react from "@vitejs/plugin-react"

const isExternal = (id: string) => {
    if (id.startsWith(".") || path.isAbsolute(id)) return false;

    return true;
};

export default defineConfig(() => ({
    optimizeDeps: {
    },
    server: {
        fs: {
            allow: ["../.."]
        }
    },
    esbuild: {
        logOverride: { "this-is-undefined-in-esm": "silent" }
    },
    build: {
        lib: {
            // ESM only — this is an ESM-first framework; no UMD/CJS output.
            formats: ["es"],
            entry: path.resolve(__dirname, "src/index.ts"),
            name: "Corabase Core",
            // One file per source module (`preserveModules` below), so the
            // entry is `index.es.js` — the path package.json's `exports` names
            // — and `hooks/useFetch.ts` becomes `hooks/useFetch.es.js`.
            fileName: (format, entryName) => `${entryName}.${format}.js`
        },
        target: "ESNEXT",
        minify: false,
        sourcemap: true,
        rollupOptions: {
            external: isExternal,
            onwarn(warning, warn) {
                if (warning.code === "MISSING_GLOBAL_NAME") return;
                warn(warning);
            },
            output: {
                // As in `@corabase/ui` and `@corabase/cms`. Shipped as one file,
                // whatever any screen used of this package came with the login
                // screen: the table controller, the storage uploads and
                // `fuse.js` (90 kB, 29 kB compressed), which only a table or an
                // icon search needs. Guarded by the `scaffold` target of
                // tooling/scripts/check-bundle-budget.mjs.
                preserveModules: true,
                preserveModulesRoot: path.resolve(__dirname, "src")
            }
        }
    },
    resolve: {
        alias: {
            "@corabase/client": path.resolve(__dirname, "../client/src"),
            "@corabase/common": path.resolve(__dirname, "../common/src"),
            "@corabase/forms": path.resolve(__dirname, "../forms/src"),
            "@corabase/types": path.resolve(__dirname, "../types/src"),
            "@corabase/ui": path.resolve(__dirname, "../ui/src")
        }
    },
    plugins: [
        react()
    ]
}));
