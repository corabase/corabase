/**
 * @jest-environment jsdom
 */
/**
 * What an app's `require` hands out in the view (show_app, open_app).
 *
 * An app saved before the packages were renamed (0.39) is stored importing
 * `@rebasepro/ui`, `@rebasepro/app` and `@rebasepro/cms`. Nothing rewrites
 * the stored source, so the view serves those names as the modules they are
 * now: the very same module, so a component from one is the component from
 * the other.
 */
import { describe, expect, it, jest } from "@jest/globals";

const mockExports = {
    "react": { name: "react" },
    "react/jsx-runtime": { name: "jsx" },
    "@corabase/ui": { Button: () => null },
    "@corabase/app": { useRows: () => ({ rows: [] }) },
    "@corabase/cms": { CollectionPanel: () => null }
};

jest.mock("../../src/mcp_view/app_modules", () => ({ APP_MODULE_EXPORTS: mockExports }));

import { loadApp, requireModule } from "../../src/mcp_view/code_app";

describe("the modules an app's require serves", () => {
    it.each([
        ["@rebasepro/ui", "@corabase/ui"],
        ["@rebasepro/app", "@corabase/app"],
        ["@rebasepro/cms", "@corabase/cms"]
    ])("serves %s as the very module %s is", (stored, current) => {
        expect(requireModule(stored)).toBe(requireModule(current));
    });

    it("hands out the module's own exports under the old name", () => {
        expect(Reflect.get(requireModule("@rebasepro/ui"), "Button")).toBe(mockExports["@corabase/ui"].Button);
        expect(Reflect.get(requireModule("@rebasepro/app"), "useRows")).toBe(mockExports["@corabase/app"].useRows);
    });

    it("names the current package when an old name is asked for an export it does not have", () => {
        expect(() => Reflect.get(requireModule("@rebasepro/ui"), "Sparkline"))
            .toThrow("\"Sparkline\" is not exported by \"@corabase/ui\".");
    });

    it("still refuses a module the view does not provide, old-looking or not", () => {
        expect(() => requireModule("@rebasepro/firebase")).toThrow("The app imports \"@rebasepro/firebase\", which this view does not provide.");
        expect(() => requireModule("date-fns")).toThrow("The app imports \"date-fns\", which this view does not provide.");
    });

    it("opens an app compiled from a source stored before the rename", () => {
        // What the compiler makes of `import { Button } from "@rebasepro/ui"`.
        const loaded = loadApp([
            "\"use strict\";Object.defineProperty(exports, \"__esModule\", {value: true});",
            "var _ui = require('@rebasepro/ui');",
            "function App() { return _ui.Button(); } exports.default = App;"
        ].join("\n"));
        expect(loaded.error).toBeUndefined();
        expect(typeof loaded.Component).toBe("function");
    });

    it("runs an app's code as one script however often it is opened: a saved app's frame runs no second", () => {
        const code = "exports.default = function Again() { return null; }";
        const made = jest.spyOn(document, "createElement");
        try {
            const first = loadApp(code);
            const second = loadApp(code);
            expect(made.mock.calls.filter(([name]) => name === "script")).toHaveLength(1);
            // Each opening is a module of its own.
            expect(typeof second.Component).toBe("function");
            expect(second.Component).not.toBe(first.Component);
        } finally {
            made.mockRestore();
        }
    });
});
