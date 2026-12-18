/**
 * The modules an app Claude writes for show_app may import, and from each the
 * names the MCP view serves.
 *
 * An app imports the real package names, so the code reads — and pastes into
 * a project — like every other piece of Corabase code. Inside the view each
 * name is the package's own part: `"*"` serves the whole module, a list
 * serves exactly those exports. The one list three readers share, so none
 * can drift from the others:
 *
 * - the view's module registry (`@corabase/cms/mcp-view`), which hands an
 *   app these exports and no others;
 * - the server's compiler for show_app, which refuses any other import
 *   before the app opens, naming it;
 * - show_app's guide (`SHOW_APP_CODE_GUIDE` in `@corabase/server`), which a
 *   test holds to this list.
 */
export const MCP_APP_MODULES = {
    "react": "*",
    // What JSX compiles to; never written by hand.
    "react/jsx-runtime": "*",
    // The UI kit whole: layout, inputs, dialogs, icons, SplitView, the KPI tiles and charts.
    "@corabase/ui": "*",
    // The project's rows, flat, as the person: read, counted, aggregated, written.
    "@corabase/app": [
        "useRows",
        "useRow",
        "useRowCount",
        "useAggregate",
        "useRowWrites"
    ],
    // The admin panel's own blocks and atoms, with the project's custom views, fields and actions.
    "@corabase/cms": [
        "CollectionPanel",
        "CollectionToolbar",
        "CollectionSearchBar",
        "CollectionFiltersButton",
        "CollectionViewModeToggle",
        "CollectionAddButton",
        "RowForm",
        "RowDetail",
        "FormField",
        "FieldValue",
        "useSidePanel"
    ]
} as const satisfies Readonly<Record<string, "*" | readonly string[]>>;

/** A module an app may import. */
export type McpAppModule = keyof typeof MCP_APP_MODULES;

/**
 * The names an app stored before the packages were renamed (0.39) imports,
 * each with the module of {@link MCP_APP_MODULES} it is now.
 *
 * A saved app's source is data: it is kept as it was written, and it was
 * written importing `@rebasepro/ui`, `@rebasepro/app` and `@rebasepro/cms`.
 * Nothing rewrites it, so the two readers that resolve an app's imports read
 * these names as their modules: the server's compiler, which holds an old
 * name to exactly what its module serves, and the view's module registry,
 * which hands out the very same module for both names.
 *
 * Kept out of `MCP_APP_MODULES` on purpose: that list is what show_app's
 * description, its guide and the compiler's refusals tell an agent it may
 * import, and a new app is told the current names only.
 */
export const MCP_APP_MODULE_ALIASES = {
    "@rebasepro/ui": "@corabase/ui",
    "@rebasepro/app": "@corabase/app",
    "@rebasepro/cms": "@corabase/cms"
} as const satisfies Readonly<Record<string, McpAppModule>>;

/**
 * Export names an app stored before 1.0 imports, by module, each with the name
 * of {@link MCP_APP_MODULES} it is now: `RecordForm` and `RecordDetail` became
 * `RowForm` and `RowDetail`.
 *
 * A saved app's source is data, kept as it was written, and open_app compiles
 * it again each time it opens. So the compiler takes these names as the ones
 * they became, and the view's module registry serves each under both names.
 * Kept out of `MCP_APP_MODULES` for the same reason as
 * {@link MCP_APP_MODULE_ALIASES}: a new app is told the current names only.
 */
export const MCP_APP_EXPORT_ALIASES = {
    "@corabase/cms": {
        RecordForm: "RowForm",
        RecordDetail: "RowDetail"
    }
} as const satisfies { readonly "@corabase/cms": Readonly<Record<string, typeof MCP_APP_MODULES["@corabase/cms"][number]>> };
