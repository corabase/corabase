import { mcpViewInlineIntoHtml, withoutManualChunks } from "../src/mcp_view_build";

/**
 * The MCP view builds as one chunk from the app's own config file, and rolldown
 * refuses `manualChunks` beside `codeSplitting: false`. Every scaffold sets
 * `manualChunks: corabaseManualChunks`, so a leftover key failed `cora build`.
 */
describe("withoutManualChunks", () => {
    it("removes manualChunks from one output object and keeps the rest", () => {
        const output = { manualChunks: () => "vendor", entryFileNames: "[name].js" };
        withoutManualChunks(output);
        expect(output).toEqual({ entryFileNames: "[name].js" });
    });

    it("removes it from every output in an array", () => {
        const outputs = [{ manualChunks: { vendor: ["react"] } }, { format: "es" }];
        withoutManualChunks(outputs);
        expect(outputs).toEqual([{}, { format: "es" }]);
    });

    it("leaves a config with no output alone", () => {
        expect(() => withoutManualChunks(undefined)).not.toThrow();
    });
});

/**
 * With one chunk nothing is preloaded, and Vite leaves its marker in the code.
 * 8.4 follows it with a hash: the marker alone replaced, `void 0` ran into the
 * hash, and the whole view was a syntax error — a blank frame.
 */
describe("mcpViewInlineIntoHtml", () => {
    it.each(["__VITE_PRELOAD__", "__VITE_PRELOAD__7abbbbac5d9a417a80f85457397689e6"])("leaves code that parses where Vite left %s", (marker) => {
        const plugin = mcpViewInlineIntoHtml();
        const page = { type: "asset", fileName: "view.html", source: "<script type=\"module\" src=\"./view.js\"></script>" };
        const bundle = { "view.html": page, "view.js": { type: "chunk", fileName: "view.js", code: `load(() => 1,${marker},"x")` } };
        if (typeof plugin.generateBundle !== "function") throw new Error("the plugin has no generateBundle");
        Reflect.apply(plugin.generateBundle, undefined, [{}, bundle, true]);
        expect(page.source).toBe("<script type=\"module\">load(() => 1,void 0,\"x\")</script>");
    });
});
