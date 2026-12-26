import { readFileSync } from "fs";
import path from "path";

import { defineConfig } from "vite";

/** This package's version, which the SDK sends as `x-corabase-client: js/<version>` (`src/version.ts`). */
const { version } = JSON.parse(readFileSync(path.resolve(__dirname, "package.json"), "utf-8")) as { version: string };

const isExternal = (id: string) => {
    if (id.startsWith(".") || path.isAbsolute(id)) return false;

    return true;
};

export default defineConfig(() => ({
    define: {
        __CORABASE_CLIENT_VERSION__: JSON.stringify(version)
    },
    esbuild: {
        logOverride: { "this-is-undefined-in-esm": "silent" }
    },
    build: {
        lib: {
            // ESM only — this is an ESM-first framework; no UMD/CJS output.
            formats: ["es"],
            entry: path.resolve(__dirname, "src/index.ts"),
            name: "Corabase Client",
            fileName: (format) => `index.${format}.js`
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
                // `MemoryOfflineStore` is exported from the root and used by the
                // engine, which is fetched when a client turns offline on. Left to
                // the bundler, the store is built into the chunk of everything the
                // two share, and every client app downloads it. Guarded by the
                // `sdk-minimal` target of tooling/scripts/check-bundle-budget.mjs.
                codeSplitting: {
                    groups: [{ name: "offline-store", test: /[\\/]client[\\/]src[\\/]offline-store\.ts$/ }]
                },
                globals: {
                    "json-logic-js": "jsonLogic",
                    "fast-equals": "fastEquals",
                    "lodash/cloneDeep.js": "cloneDeep"
                }
            }
        }
    },
    resolve: {
        alias: {
            "@corabase/types": path.resolve(__dirname, "../types/src")
        }
    }
}));
