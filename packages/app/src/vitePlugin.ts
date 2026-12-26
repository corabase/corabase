
import path from "path";
import fs from "fs";
import type { Plugin, ResolvedConfig } from "vite";
export { BACKEND_GUARD_PLUGIN_NAME, corabaseBackendGuard } from "./backend_guard";
export type { CorabaseBackendGuardOptions } from "./backend_guard";
export { corabaseManualChunks } from "./chunk_groups.ts";
export { corabasePrecompress } from "./precompress_plugin";
export { corabasePreloadFonts } from "./preload_fonts_plugin";
import { MCP_VIEW_BUILD, MCP_VIEW_UTILITIES, mcpViewBoot, mcpViewDocument, mcpViewInlineIntoHtml, mcpViewOneChunk, mcpViewWithoutLazyExtras } from "./mcp_view_build.ts";

// ─── The MCP App view ────────────────────────────────────────────────────────

/**
 * The view an MCP client like Claude shows the project's data in
 * (show_table, show_record, show_app), built from this app.
 *
 * A server serves a generic view — the admin panel with nothing of the
 * project's own, drawing the tables a tool result carries with the CMS's
 * zero-config defaults. This builds the project's: its `App` component (the
 * one `src/main.tsx` renders under its router) and its stylesheet, mounted
 * inside the view (`startMcpView` in `@corabase/cms/mcp-view`). That `App`
 * is the hand-off: the `tableCustomizations` it passes to `<CorabaseCMS>` are
 * applied to the descriptors the result carries, exactly as on the app's own
 * page, and its custom views, entity views, fields, previews, actions,
 * plugins and slots are what Claude draws. Nothing else is declared for the
 * view: a customization the page has, the view has. Not `main.tsx` itself: a browser router cannot address a frame
 * whose document is `about:srcdoc`, and in the view `<CorabaseShell>` brings a
 * router of its own. The output is one self-contained document,
 * `corabase-view.html` beside the build: a view's frame fetches nothing, so
 * every script, style and font is inside it. The backend serves it in place
 * of the generic one (`serveSPA` finds it in the frontend it serves).
 *
 * A second build, after the app's, from the same config.
 */
export interface CorabaseMcpViewPluginOptions {
    /** The module that exports the app's root component, `App`. Default `src/App.tsx`. */
    app?: string;
    /** The app's stylesheet. Default `src/index.css`, where it exists. */
    styles?: string;
}

/** Set while the view's own build runs, so it does not build a view of itself. */

export function corabaseMcpViewPlugin(options: CorabaseMcpViewPluginOptions = {}): Plugin {
    let config: ResolvedConfig;
    return {
        name: "corabase-mcp-view",
        apply: "build",
        configResolved(resolved) {
            config = resolved;
        },
        async closeBundle() {
            if (process.env[MCP_VIEW_BUILD] || config.build.ssr) return;
            const app = path.resolve(config.root, options.app ?? "src/App.tsx");
            if (!fs.existsSync(app)) {
                config.logger.warn(`[corabase] No MCP view: ${path.relative(config.root, app)} does not exist.`);
                return;
            }
            const styles = path.resolve(config.root, options.styles ?? "src/index.css");
            const work = fs.mkdtempSync(path.join(config.root, ".corabase-mcp-view-"));
            try {
                fs.writeFileSync(path.join(work, "index.html"), mcpViewDocument());
                fs.writeFileSync(path.join(work, "view.css"), MCP_VIEW_UTILITIES);
                fs.writeFileSync(path.join(work, "boot.tsx"), mcpViewBoot(app, fs.existsSync(styles) ? styles : undefined));
                const { build } = await import("vite");
                process.env[MCP_VIEW_BUILD] = "1";
                try {
                    await build({
                        configFile: config.configFile,
                        root: config.root,
                        mode: config.mode,
                        logLevel: "warn",
                        plugins: [mcpViewWithoutLazyExtras(), mcpViewOneChunk(), mcpViewInlineIntoHtml()],
                        build: {
                            outDir: path.join(work, "out"),
                            emptyOutDir: true,
                            copyPublicDir: false,
                            sourcemap: false,
                            modulePreload: false,
                            cssCodeSplit: false,
                            // Everything but fonts: a view's frame loads no
                            // font file, inlined or not, so they would only
                            // be megabytes the host downloads to throw away.
                            assetsInlineLimit: file => !/\.(woff2?|ttf|otf|eot)$/i.test(file),
                            rollupOptions: {
                                input: path.join(work, "index.html"),
                                output: { codeSplitting: false }
                            }
                        }
                    });
                } finally {
                    delete process.env[MCP_VIEW_BUILD];
                }
                const built = path.join(work, "out", path.relative(config.root, path.join(work, "index.html")));
                const target = path.join(config.build.outDir, "corabase-view.html");
                fs.copyFileSync(fs.existsSync(built) ? built : path.join(work, "out", "index.html"), target);
                config.logger.info(`[corabase] MCP view: ${path.relative(config.root, target)} (${Math.round(fs.statSync(target).size / 1024)} kB)`);
            } finally {
                fs.rmSync(work, { recursive: true, force: true });
            }
        }
    };
}
