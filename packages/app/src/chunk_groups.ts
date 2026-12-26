import type { Rolldown } from "vite";

/**
 * How the admin's dependencies are split into cached chunks.
 *
 * This was sixty-five lines copied verbatim into every scaffold's
 * `vite.config.ts`, comments and all — which meant every project got a frozen
 * snapshot of a decision that keeps being revised. When we learned that naming
 * `lucide-react` welded 822 kB of icons into the preload set, the fix landed
 * in the template and in nothing already generated.
 *
 * A name here says these modules travel TOGETHER. It does not say they travel
 * late: a chunk becomes a static dependency of the entry — and so a
 * `modulepreload` in index.html — the moment any one module in it is
 * statically reachable. Naming a library that is only partly lazy therefore
 * drags the lazy part onto the critical path. Read the two exceptions below
 * before adding a line.
 *
 * Passed as it is, and with `corabaseBackendGuard()` among the plugins (every
 * scaffold has both), a build on rolldown gets {@link corabaseChunkGroups}
 * instead, which also keeps the first screen's modules in a few files.
 *
 * @example
 * ```ts
 * build: { rollupOptions: { output: { manualChunks: corabaseManualChunks } } }
 * ```
 */
export function corabaseManualChunks(id: string): string | undefined {
    // @rollup/plugin-commonjs emits its shared helpers as two virtual modules
    // ("\0commonjsHelpers.js" and "\0commonjs-dynamic-modules") that every
    // CommonJS dependency reaches, the entry's included. They match no rule
    // below, so Rollup parks them in one of the chunks that use them — and it
    // chose `vendor-exceljs`, which meant the entry statically imported 940 kB
    // of spreadsheet reader to get a ten-line `require` shim. Give the helpers
    // a chunk of their own so they can never anchor a heavy one to the
    // critical path.
    if (id.includes("commonjsHelpers") || id.includes("commonjs-dynamic-modules")) return "vendor-commonjs-helpers";

    // Small libraries the entry needs, named before the heavy groups. A name
    // takes the unassigned dependencies of its modules with it, so
    // `prism-react-renderer` took `clsx` — which the kit imports statically — and
    // the entry imported 85 kB of syntax highlighter for a 633-byte helper;
    // React core landed in `vendor-dnd` the same way.
    if (/[\\/]node_modules[\\/](react|scheduler|use-sync-external-store)[\\/]/.test(id)) return "vendor-react";
    if (/[\\/]node_modules[\\/]clsx[\\/]/.test(id)) return "vendor-clsx";

    if (id.includes("exceljs")) return "vendor-exceljs";
    if (id.includes("prosemirror")) return "vendor-prosemirror";
    if (id.includes("monaco-editor") || id.includes("@monaco-editor")) return "vendor-monaco";
    if (id.includes("@xyflow") || id.includes("dagre")) return "vendor-xyflow";
    if (id.includes("@dnd-kit")) return "vendor-dnd";
    if (id.includes("prism-react-renderer")) return "vendor-prism";
    if (id.includes("markdown-it")) return "vendor-markdown";
    if (id.includes("react-dropzone")) return "vendor-dropzone";
    // date-fns core only. The ~77 locales are imported one at a time by the
    // admin's date preview; sharing a chunk name with the core would make all
    // of them eager again.
    if (id.includes("date-fns/locale")) return undefined;
    if (id.includes("date-fns")) return "vendor-datefns";
    if (id.includes("fuse.js")) return "vendor-fuse";
    if (id.includes("node_modules/react-dom/")) return "vendor-react-dom";
    if (id.includes("node_modules/react-router") || id.includes("node_modules/@remix-run")) return "vendor-react-router";
    if (id.includes("node_modules/@radix-ui/")) return "vendor-radix";
    if (id.includes("node_modules/framer-motion/")) return "vendor-framer-motion";
    if (id.includes("node_modules/zod/")) return "vendor-zod";
    if (id.includes("node_modules/i18next") || id.includes("node_modules/react-i18next")) return "vendor-i18next";
    if (id.includes("node_modules/@floating-ui/")) return "vendor-floating-ui";
    if (id.includes("node_modules/tailwind-merge/")) return "vendor-tailwind-merge";
    if (id.includes("node_modules/notistack/")) return "vendor-notistack";

    // lucide-react has no line on purpose. The ~130 icons the chrome imports by
    // name are static; the by-name lookup map is fetched on demand. One chunk
    // name cannot hold both apart, and naming it welded 822 kB of icons into
    // the preload set. Left to the bundler, the map gets its own async chunk
    // and the named icons land in the chunks that import them — except the
    // few the map shares with an eager chunk, which come out as small eager
    // chunks of their own (2 of 19, under 4 kB each, in a scaffold-shaped app
    // measured 2026-10-07). `corabaseChunkGroups` below keeps those together.

    return undefined;
}

type ManualChunks = (id: string) => string | undefined;

/**
 * What `output.manualChunks: corabaseManualChunks` stands for on a bundler
 * that can say more than a function can.
 *
 * The packages ship one file per module, so an app loads only what it uses.
 * Left to the bundler, a scaffolded project's sign-in page then fetched 67
 * scripts: a dozen named vendor chunks and one small chunk for every module
 * the first screen shares with a lazy one. A browser asks an HTTP/1.1 server
 * for six at a time, and each small file compresses on its own. What is
 * missing is "these modules, but only those the entry reaches without an
 * `import()`": rolldown's `$initial` tag, which a `manualChunks` function
 * cannot express. A name without it welds a package's lazy views to its static
 * ones.
 *
 * A group takes the dependencies of its modules with it, so the order counts:
 * the kit and the client first, then what builds on them.
 */
export function corabaseChunkGroups(vendor: ManualChunks): Rolldown.CodeSplittingGroup[] {
    return [
        initialOnly("vendor-lucide", LUCIDE),
        // The icons a lazy view and the by-name map (or another lazy view)
        // both hold: 41 files of about 1 kB in the panel, in one instead.
        {
            name: "vendor-lucide-shared",
            test: LUCIDE,
            minShareCount: 2
        },
        initialOnly("corabase-ui", packageFiles("ui")),
        initialOnly("corabase-client", packageFiles("client")),
        initialOnly("corabase-common", packageFiles("common|utils|types")),
        initialOnly("corabase-app", packageFiles("app")),
        initialOnly("corabase-cms", packageFiles("cms|cms-types")),
        {
            name: vendor,
            debugName: "corabaseManualChunks"
        }
    ];
}

/** The modules `test` matches that the entry reaches without an `import()`. */
function initialOnly(name: string, test: RegExp): Rolldown.CodeSplittingGroup {
    return {
        name,
        test,
        tags: ["$initial"]
    };
}

const LUCIDE = /[\\/]node_modules[\\/]lucide-react[\\/]/;

/** Files of `@corabase/<names>`: installed, or linked from a checkout. */
function packageFiles(names: string): RegExp {
    return new RegExp(`[\\\\/](?:node_modules[\\\\/]@corabase|packages)[\\\\/](?:${names})[\\\\/](?:dist|src)[\\\\/]`);
}

/**
 * The output options with `vendor` as `manualChunks` replaced by the groups
 * above, or `undefined` to leave them alone: the project splits its chunks its
 * own way, or its bundler (`version`: rolldown's, `undefined` under Rollup)
 * does not take these groups.
 */
export function withCorabaseChunkGroups(
    options: Rolldown.OutputOptions,
    vendor: ManualChunks,
    version: string | undefined
): Rolldown.OutputOptions | undefined {
    if (options.manualChunks !== vendor || options.codeSplitting !== undefined || !knowsTheseGroups(version)) return undefined;
    const { manualChunks: _replaced, ...rest } = options;
    return {
        ...rest,
        codeSplitting: { groups: corabaseChunkGroups(vendor) }
    };
}

/**
 * rolldown 1.2.16 or later. Its options are checked strictly, and an earlier
 * one refuses `debugName`; one before 1.0.3 may not have the tag either.
 */
function knowsTheseGroups(version: string | undefined): boolean {
    const parts = /^(\d+)\.(\d+)\.(\d+)$/.exec(version ?? "")?.slice(1).map(Number);
    if (!parts) return false;
    const [major, minor, patch] = parts;
    if (major !== 1) return major > 1;
    return minor > 2 || (minor === 2 && patch >= 16);
}
