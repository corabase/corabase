import { MCP_APP_EXPORT_ALIASES, MCP_APP_MODULES, MCP_APP_MODULE_ALIASES } from "../src/types/mcp_app_modules";

// An app saved before the packages were renamed (0.39) is stored with the
// names it imported then. The stored source is data: nothing rewrites it, so
// the compiler and the view read these names as the modules they are now.
describe("the names a stored app imports", () => {
    it("reads each pre-rename package name as the module it is now", () => {
        expect(MCP_APP_MODULE_ALIASES).toEqual({
            "@rebasepro/ui": "@corabase/ui",
            "@rebasepro/app": "@corabase/app",
            "@rebasepro/cms": "@corabase/cms"
        });
    });

    it("points every alias at a module the view serves", () => {
        for (const module of Object.values(MCP_APP_MODULE_ALIASES)) {
            expect(Object.hasOwn(MCP_APP_MODULES, module)).toBe(true);
        }
    });

    // The list is what show_app's description, its guide and the compiler's
    // refusals tell an agent it may import: a new app is told the current names only.
    it("keeps the old names out of the list an agent is told", () => {
        expect(Object.keys(MCP_APP_MODULES).filter(name => name.startsWith("@rebasepro/"))).toEqual([]);
        for (const alias of Object.keys(MCP_APP_MODULE_ALIASES)) {
            expect(Object.hasOwn(MCP_APP_MODULES, alias)).toBe(false);
        }
    });
});

// An app saved before 1.0 imports `RecordForm` and `RecordDetail`, which are
// `RowForm` and `RowDetail` now: the compiler and the view serve both names.
describe("the export names a stored app imports", () => {
    it("reads RecordForm and RecordDetail as RowForm and RowDetail", () => {
        expect(MCP_APP_EXPORT_ALIASES).toEqual({
            "@corabase/cms": { RecordForm: "RowForm", RecordDetail: "RowDetail" }
        });
    });

    it("points every old name at a name the module serves, and keeps it out of the list", () => {
        const served: readonly string[] = MCP_APP_MODULES["@corabase/cms"];
        for (const [old, current] of Object.entries(MCP_APP_EXPORT_ALIASES["@corabase/cms"])) {
            expect(served).toContain(current);
            expect(served).not.toContain(old);
        }
    });
});
