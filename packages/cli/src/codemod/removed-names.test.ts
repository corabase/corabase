/**
 * `cora upgrade`'s rewrite of the names and members 0.43 removed: what a
 * project written for 0.38 or 0.42 imports, reads and passes comes out the way
 * 0.43 has it, by what each name is bound to; a name of the project's own that
 * is spelled the same stays; and what has no new name is reported by line.
 */
import fs from "fs";
import path from "path";
import { describe, expect, it } from "vitest";
import * as tsm from "ts-morph";
import { REMOVED_EXPORTS } from "./removed-exports.generated";
import { rewriteRemovedMembers } from "./removed-members";
import { DEPRECATED_EXPORTS, REMOVED_EXPORT_HINTS, rewriteRemovedExports, rewriteRemovedNamesInProse } from "./removed-names";
import { ROW_RENAMED_EXPORTS } from "./row-names";
import { FORMS_RENAMED_EXPORTS, SLOT_REMOVED_EXPORTS, SLOT_RENAMED_EXPORTS } from "./slots";

/** Both passes over a project, and what they left as `file:line message`. */
function upgrade(files: Record<string, string>, positional = true, has: (version: string) => boolean = () => true): { files: Record<string, string>; left: string[] } {
    let texts = new Map(Object.entries(files));
    const left: string[] = [];
    for (const pass of [
        (input: Map<string, string>) => rewriteRemovedExports(input, tsm, { has }),
        (input: Map<string, string>) => rewriteRemovedMembers(input, tsm, { positional, has })
    ]) {
        const result = pass(texts);
        texts = new Map([...texts, ...result.texts]);
        for (const [file, found] of result.leftovers) for (const { line, message } of found) left.push(`${file}:${line} ${message}`);
    }
    return { files: Object.fromEntries(texts), left };
}

function one(text: string, file = "backend/x.ts"): string {
    const result = upgrade({ [file]: text });
    expect(result.left).toEqual([]);
    return result.files[file];
}

describe("the table of removed names", () => {
    const entries = Object.entries(REMOVED_EXPORTS);

    it("has a new name, a place or a line of advice for every Rebase name", () => {
        const silent = entries.flatMap(([entry, { gone }]) => gone
            .filter(name => /(?<!fi)rebase/i.test(name) && !/corabase/i.test(name))
            .filter(name => !Object.hasOwn(REMOVED_EXPORT_HINTS, name))
            .map(name => `${entry}: ${name}`));
        expect(silent).toEqual([
            "@corabase/app: REBASE_LOCALE_STORAGE_KEY", "@corabase/app: availableRebaseLocales", "@corabase/app: useRebaseLocales",
            "@corabase/types: RebaseAppType", "@corabase/types: RebaseProjectLink", "@corabase/types: RebaseStorageSourceConfig"
        ]);
    });

    it("renames to names the packages export today", () => {
        const surface = ["exports.txt", "../server.api.txt"].map(file => fs.readFileSync(path.resolve(import.meta.dirname, "../../../../contracts/surfaces", file), "utf8")).join("\n");
        const exported = new Map<string, Set<string>>();
        let entry = "";
        for (const line of surface.split("\n")) {
            const heading = /^## (\S+)/.exec(line);
            if (heading) { entry = heading[1]; exported.set(entry, exported.get(entry) ?? new Set()); }
            const name = /^(?:abstract )?(?:class|const|enum|function|interface|namespace|type|let|var) ([\w$]+)/.exec(line);
            if (name) exported.get(entry)?.add(name[1]);
        }
        const wrong = entries.flatMap(([from, { to }]) => Object.entries(to).flatMap(([old, next]) => {
            const [target, name] = next.includes("#") ? next.split("#") : [from, next];
            const names = exported.get(target);
            return !names || names.size === 0 || names.has(name) ? [] : [`${from}: ${old} → ${next}`];
        }));
        expect(wrong).toEqual([]);
    });

    it("agrees with the Row and slots tables, which other passes read", () => {
        const all = entries.flatMap(([, { to }]) => Object.entries(to));
        const names = new Map(all);
        for (const [old, next] of Object.entries({ ...ROW_RENAMED_EXPORTS, ...SLOT_RENAMED_EXPORTS, ...FORMS_RENAMED_EXPORTS })) expect([old, names.get(old)]).toEqual([old, next]);
        const gone = new Set(entries.flatMap(([, removed]) => removed.gone));
        for (const old of Object.keys(SLOT_REMOVED_EXPORTS)) expect([old, gone.has(old)]).toEqual([old, true]);
    });
});

describe("an import", () => {
    it("is renamed with every use bound to it", () => {
        expect(one([
            "import { createRebaseClient, type CreateRebaseClientResult } from \"@corabase/client\";",
            "export const client: CreateRebaseClientResult = createRebaseClient({ url: \"/\" });",
            "export type { CreateRebaseClientResult };",
            "export const parts = { createRebaseClient };"
        ].join("\n"))).toBe([
            "import { createCorabaseClient, type CreateCorabaseClientResult } from \"@corabase/client\";",
            "export const client: CreateCorabaseClientResult = createCorabaseClient({ url: \"/\" });",
            "export type { CreateCorabaseClientResult as CreateRebaseClientResult };",
            "export const parts = { createRebaseClient: createCorabaseClient };"
        ].join("\n"));
    });

    it("leaves the project's own names, a shadowed one and another package's", () => {
        const text = [
            "import { RebaseButton } from \"./RebaseButton\";",
            "import { RebaseClient } from \"some-git-tool\";",
            "interface RebaseProps { rebase: boolean }",
            "export const own = ({ rebase }: RebaseProps) => rebase ? RebaseButton : RebaseClient;",
            "// createRebaseClient, in a comment, and \"RebaseClient\" in a string"
        ].join("\n");
        expect(one(text)).toBe(text);
        expect(one("import { rebase } from \"@corabase/server\";\nexport const f = (rebase: string) => rebase;\nrebase.data;"))
            .toBe("import { corabase } from \"@corabase/server\";\nexport const f = (rebase: string) => rebase;\ncorabase.data;");
    });

    it("keeps the old local name where the file already has the new one", () => {
        expect(one("import { rebase } from \"@corabase/server\";\nexport const corabase: typeof rebase = rebase;"))
            .toBe("import { corabase as rebase } from \"@corabase/server\";\nexport const corabase: typeof rebase = rebase;");
        expect(one("import { rebase as db } from \"@corabase/server\";\ndb.data;")).toBe("import { corabase as db } from \"@corabase/server\";\ndb.data;");
    });

    it("is written once when both spellings were imported", () => {
        expect(one("import { RebaseClient, CorabaseClient } from \"@corabase/types\";\nlet a: RebaseClient, b: CorabaseClient;"))
            .toBe("import { CorabaseClient } from \"@corabase/types\";\nlet a: CorabaseClient, b: CorabaseClient;");
    });

    it("moves to the entry point that has it now", () => {
        expect(one("import { defineFunction, _setRebaseMock } from \"@corabase/server\";\n_setRebaseMock({});\ndefineFunction(() => {});"))
            .toBe("import { defineFunction } from \"@corabase/server\";\nimport { _setCorabaseMock } from \"@corabase/server/testing\";\n_setCorabaseMock({});\ndefineFunction(() => {});");
    });

    it("spells the ones that are no respelling", () => {
        expect(one("import { rebaseEdits } from \"@corabase/forms\";\nrebaseEdits();")).toContain("replayEdits();");
        expect(one("import { RebaseFirebaseApp } from \"@corabase/firebase\";\nexport const App = <RebaseFirebaseApp/>;", "x.tsx")).toContain("<CorabaseFirebaseApp/>");
        expect(one("import { EntityFormPanel } from \"@corabase/cms\";\nexport const F = <EntityFormPanel collection=\"a\" entityId=\"1\"/>;", "x.tsx"))
            .toBe("import { RowForm } from \"@corabase/cms\";\nexport const F = <RowForm collection=\"a\" id=\"1\"/>;");
    });

    it("follows the module through a namespace, a dynamic import, a mock and a type", () => {
        expect(one([
            "import * as server from \"@corabase/server\";",
            "server.rebase.data;",
            "type C = import(\"@corabase/types\").RebaseClient;",
            "const { rebase } = await import(\"@corabase/server\");",
            "rebase.data;",
            "const Studio = lazy(() => import(\"@corabase/studio\").then(m => ({ default: m.RebaseStudio })));",
            "vi.mock(\"@corabase/server\", () => ({ rebase: { data: {} } }));",
            "declare module \"@corabase/types\" { interface RebaseClient { mine: string } }"
        ].join("\n"))).toBe([
            "import * as server from \"@corabase/server\";",
            "server.corabase.data;",
            "type C = import(\"@corabase/types\").CorabaseClient;",
            "const { corabase } = await import(\"@corabase/server\");",
            "corabase.data;",
            "const Studio = lazy(() => import(\"@corabase/studio\").then(m => ({ default: m.CorabaseStudio })));",
            "vi.mock(\"@corabase/server\", () => ({ corabase: { data: {} } }));",
            "declare module \"@corabase/types\" { interface CorabaseClient { mine: string } }"
        ].join("\n"));
    });

    it("keeps the name a re-export gives it", () => {
        expect(one("export { rebase } from \"@corabase/server\";")).toBe("export { corabase as rebase } from \"@corabase/server\";");
    });

    it("is reported, with what to write, when nothing took its place", () => {
        const { files, left } = upgrade({
            "backend/a.ts": "import {\n    loadFunctionsFromDirectory,\n    drainBackgroundWork\n} from \"@corabase/server\";",
            "frontend/b.ts": "import { readStoredString } from \"@corabase/app\";",
            "frontend/c.vue": "<script>\nimport { createRebaseClient } from \"@corabase/client\";\n</script>"
        });
        expect(files["backend/a.ts"]).toContain("loadFunctionsFromDirectory");
        expect(left).toEqual([
            "backend/a.ts:2 `loadFunctionsFromDirectory` is no longer exported by `@corabase/server`: call `loadFunctions(dir, { onSkip })`.",
            "backend/a.ts:3 `drainBackgroundWork` is no longer exported by `@corabase/server`: nothing replaces it, so copy what you need of it into your project, or ask for it back.",
            "frontend/b.ts:1 `readStoredString` is in `@corabase/utils` now: import it from there, and add `@corabase/utils` to this package's dependencies if it is not there.",
            "frontend/c.vue:2 `createRebaseClient` is `createCorabaseClient` now."
        ]);
    });
});

describe("`rebase` on what a project is handed", () => {
    it("is `corabase` on a function's and a cron job's context, unpacked or read", () => {
        expect(one([
            "import { defineFunction, defineCron } from \"@corabase/server\";",
            "export const f = defineFunction((app, ctx) => { app.get(\"/\", c => ctx.rebase.data.posts.find()); });",
            "export const g = defineFunction((app, { rebase }) => { app.get(\"/\", c => run({ rebase })); });",
            "export const c = defineCron({ schedule: \"* * * * *\", handler: async ({ rebase: db, log }) => { log(db.data); } });"
        ].join("\n"))).toBe([
            "import { defineFunction, defineCron } from \"@corabase/server\";",
            "export const f = defineFunction((app, ctx) => { app.get(\"/\", c => ctx.corabase.data.posts.find()); });",
            "export const g = defineFunction((app, { corabase }) => { app.get(\"/\", c => run({ rebase: corabase })); });",
            "export const c = defineCron({ schedule: \"* * * * *\", handler: async ({ corabase: db, log }) => { log(db.data); } });"
        ].join("\n"));
    });

    it("is followed through the project's own files, and by an old type's name", () => {
        const { files, left } = upgrade({
            "backend/functions/a.ts": "import type { RebaseFunctionContext } from \"@corabase/server\";\nimport { listed } from \"../lib/list\";\nexport default (app: unknown, ctx: RebaseFunctionContext) => listed(ctx, ctx.rebase);",
            "backend/lib/list.ts": "import type { RebaseFunctionContext } from \"@corabase/server\";\nexport interface Deps { ctx: RebaseFunctionContext; rebase: string }\nexport const listed = (ctx: RebaseFunctionContext, other: unknown) => ctx[\"rebase\"].data;",
            "backend/lib/deep.ts": "import type { Deps } from \"./list\";\nexport const deep = ({ ctx, rebase }: Deps) => [ctx.rebase, rebase];",
            "backend/src/index.ts": "import { initializeRebaseBackend } from \"@corabase/server\";\nconst backend = await initializeRebaseBackend({});\nbackend.rebase.data;\nconst { rebase } = backend;"
        });
        expect(left).toEqual([]);
        expect(files["backend/functions/a.ts"]).toContain("(app: unknown, ctx: CorabaseFunctionContext) => listed(ctx, ctx.corabase)");
        expect(files["backend/lib/list.ts"]).toContain("ctx[\"corabase\"].data");
        expect(files["backend/lib/list.ts"]).toContain("rebase: string }");
        expect(files["backend/lib/deep.ts"]).toContain("({ ctx, rebase }: Deps) => [ctx.corabase, rebase]");
        expect(files["backend/src/index.ts"]).toContain("await initializeCorabaseBackend({});\nbackend.corabase.data;\nconst { corabase } = backend;");
    });

    it("keeps the variable's name where the file has a `corabase` already", () => {
        expect(one("import { corabase, defineFunction } from \"@corabase/server\";\nexport default defineFunction((app, { rebase }) => { rebase === corabase; });"))
            .toContain("(app, { corabase: rebase }) => { rebase === corabase; }");
    });

    it("is reported on a value of no known type, and only there", () => {
        const { files, left } = upgrade({ "backend/lib/x.js": "import \"@corabase/server\";\nexport const run = (ctx) => ctx.rebase.data;\nimport git from \"simple-git\";\ngit().rebase();" });
        expect(files["backend/lib/x.js"]).toContain("ctx.rebase.data");
        expect(left).toHaveLength(1);
        expect(left[0]).toMatch(/^backend\/lib\/x\.js:2 .*write `corabase`/);
    });
});

describe("a factory that took positional arguments", () => {
    const from = "import { createPostgresDatabaseConnection, createPostgresWebSocket, createReadReplicaConnection, postgresDriverConfigFromEnv } from \"@corabase/server-postgres\";\n";
    const call = (text: string) => one(from + text).slice(from.length);

    it("takes one object", () => {
        expect(call("createPostgresDatabaseConnection(process.env.DATABASE_URL!);")).toBe("createPostgresDatabaseConnection({ connectionString: process.env.DATABASE_URL! });");
        expect(call("declare const url: any, schema: any;\ncreatePostgresDatabaseConnection(url, schema, { max: 5 });")).toContain("({ connectionString: url, schema, poolConfig: { max: 5 } });");
        expect(call("createReadReplicaConnection(\"postgres://r\", undefined, { max: 1 });")).toBe("createReadReplicaConnection({ connectionString: \"postgres://r\", schema: undefined, poolConfig: { max: 1 } });");
        expect(call("declare const server: any, realtime: any, driver: any, auth: any;\ncreatePostgresWebSocket(server, realtime, driver, auth, undefined, { path: \"/ws\" });"))
            .toContain("({ server, realtimeService: realtime, driver, auth, authAdapter: undefined, ...{ path: \"/ws\" } });");
        expect(call("postgresDriverConfigFromEnv({}, process.env);")).toBe("postgresDriverConfigFromEnv({}, { env: process.env });");
    });

    it("is left when it was given the object already", () => {
        for (const text of [
            "createPostgresDatabaseConnection({ connectionString: \"x\" });",
            "const options = { connectionString: \"x\" };\ncreatePostgresDatabaseConnection(options);",
            "postgresDriverConfigFromEnv({}, { env: process.env });",
            "postgresDriverConfigFromEnv({});"
        ]) expect(call(text)).toBe(text);
    });

    it("is reported when its arguments are spread, and leaves a lone unknown on 0.43 alone", () => {
        expect(upgrade({ "a.ts": `${from}declare const args: any[];\ncreatePostgresDatabaseConnection(...args);` }).left)
            .toEqual(["a.ts:3 `createPostgresDatabaseConnection` takes one options object in 0.43, with the keys `connectionString`, `schema`, `poolConfig`, `env`."]);
        const lone = `${from}declare const given: any;\ncreatePostgresDatabaseConnection(given);`;
        expect(upgrade({ "a.ts": lone }).files["a.ts"]).toContain("({ connectionString: given })");
        expect(upgrade({ "a.ts": lone }, false).files["a.ts"]).toBe(lone);
    });
});

describe("the other members and options", () => {
    it("are renamed where the new one is the same thing", () => {
        expect(one([
            "import { CollectionPanel, RowForm, useSidePanel, customizeTable } from \"@corabase/cms\";",
            "export const A = () => <CollectionPanel path=\"orders\" sort={[\"at\", \"desc\"]}/>;",
            "export const B = () => <CollectionPanel collection=\"orders\" path=\"a/b/orders\"/>;",
            "export function C() { const panel = useSidePanel(); panel.open({ path: \"orders\", entityId: \"1\" }); }",
            "export const act = { onClick: ({ context, id }) => context.sidePanelController.open({ path: \"orders\", entityId: id }) };",
            "export const t = customizeTable(\"x\", { fields: { a: { dynamicProps: ({ entityId }) => ({ readOnly: !entityId }) } } });",
            "export const own = { entityId: 1 };"
        ].join("\n"), "frontend/x.tsx")).toBe([
            "import { CollectionPanel, RowForm, useSidePanel, customizeTable } from \"@corabase/cms\";",
            "export const A = () => <CollectionPanel collection=\"orders\" orderBy={[\"at\", \"desc\"]}/>;",
            "export const B = () => <CollectionPanel collection=\"orders\" path=\"a/b/orders\"/>;",
            "export function C() { const panel = useSidePanel(); panel.open({ path: \"orders\", id: \"1\" }); }",
            "export const act = { onClick: ({ context, id }) => context.sidePanelController.open({ path: \"orders\", id: id }) };",
            "export const t = customizeTable(\"x\", { fields: { a: { dynamicProps: ({ id: entityId }) => ({ readOnly: !entityId }) } } });",
            "export const own = { entityId: 1 };"
        ].join("\n"));
    });

    it("are reported where they are not", () => {
        const { left } = upgrade({
            "a.tsx": [
                "import { bucket, createCorabaseBackend } from \"@corabase/server\";",
                "import { createCorabaseClient } from \"@corabase/client\";",
                "import { RowForm } from \"@corabase/cms\";",
                "bucket(\"media\", { prefix: \"m/\" });",
                "createCorabaseClient({}).ws.setAuthTokenGetter(() => null);",
                "export const F = () => <RowForm collection=\"a\" onSaved={({ entity }) => entity.id}/>;",
                "if (email === \"service@rebase.internal\") {}"
            ].join("\n")
        });
        expect(left.map(line => line.slice(0, 40))).toEqual([
            "a.tsx:4 `prefix` is gone in 0.43: nothing",
            "a.tsx:5 call it on the client itself, `cl",
            "a.tsx:6 read `row` (its values) and `id`",
            "a.tsx:7 `service@rebase.internal` is `ser"
        ].map(line => line.slice(0, 40)));
    });
});

describe("what 0.44 renamed and keeps, deprecated", () => {
    const OLD: Record<string, string> = {
        "frontend/src/cms/posts.tsx": [
            "import { customizeTable } from \"@corabase/cms\";",
            "import type { posts } from \"../../../backend/schema\";",
            "export default customizeTable<typeof posts>(\"posts\", {",
            "    Actions: [({ collectionEntitiesCount, parentEntityIds: parents }) => <i>{collectionEntitiesCount}{parents.join()}</i>],",
            "    rowViews: [{ key: \"a\", name: \"A\", Builder: (props) => <i>{props.parentEntityIds}</i> }],",
            "    formView: { Builder: ({ parentEntityIds }) => <Mine parentEntityIds={parentEntityIds}/> },",
            "    slots: [{ slot: \"collection.card\", Component: ({ entity, OriginalComponent, ...rest }) => <OriginalComponent {...rest} entity={entity}/> }]",
            "});",
            "const Mine = (props: { parentEntityIds?: string[] }) => <i>{props.parentEntityIds}</i>;"
        ].join("\n"),
        "frontend/src/views/Pages.tsx": [
            "import { CollectionTableBinding, DetailViewBinding, RowViewBinding, useRowTitle, type SlotComponentProps } from \"@corabase/cms\";",
            "import { ListView } from \"@corabase/ui\";",
            "import type { EntityStatus } from \"@corabase/types\";",
            "export const status: EntityStatus = \"new\";",
            "export const A = ({ entityId, entity }: any) => <DetailViewBinding entityId={entityId} parentEntityIds={[]} barActions={({ entityId }) => entityId}/>;",
            "export const B = ({ entity }: { entity: any }) => <RowViewBinding entity={entity}>{useRowTitle({ entity }).value}</RowViewBinding>;",
            "export const C = () => <CollectionTableBinding onEntityClick={(entity) => entity.id} highlightedEntities={[]} getPropertyFor={({ entity }) => entity}/>;",
            "export const D = () => <ListView selectedEntityId=\"1\"/>;",
            "export const E = ({ entityId, OriginalComponent, ...rest }: SlotComponentProps<\"row.detail\">) => <OriginalComponent {...rest} entityId={entityId}/>;"
        ].join("\n")
    };

    it("is written the way 0.44 has it, and the project's own names stay", () => {
        const { files, left } = upgrade(OLD);
        // The one whose successor is handed something else.
        expect(left).toEqual([expect.stringMatching(/^frontend\/src\/views\/Pages\.tsx:7 `onEntityClick` is deprecated: write `onRowClick`/)]);
        expect(files["frontend/src/cms/posts.tsx"].split("\n").slice(3)).toEqual([
            "    Actions: [({ rowCount, parentRowIds: parents }) => <i>{rowCount}{parents.join()}</i>],",
            "    rowViews: [{ key: \"a\", name: \"A\", Builder: (props) => <i>{props.parentRowIds}</i> }],",
            "    formView: { Builder: ({ parentRowIds }) => <Mine parentEntityIds={parentRowIds}/> },",
            "    slots: [{ slot: \"collection.card\", Component: ({ adminRow, OriginalComponent, ...rest }) => <OriginalComponent {...rest} adminRow={adminRow}/> }]",
            "});",
            "const Mine = (props: { parentEntityIds?: string[] }) => <i>{props.parentEntityIds}</i>;"
        ]);
        expect(files["frontend/src/views/Pages.tsx"].split("\n").slice(2)).toEqual([
            "import type { RowStatus } from \"@corabase/types\";",
            "export const status: RowStatus = \"new\";",
            "export const A = ({ entityId, entity }: any) => <DetailViewBinding rowId={entityId} parentRowIds={[]} barActions={({ rowId }) => rowId}/>;",
            "export const B = ({ entity }: { entity: any }) => <RowViewBinding adminRow={entity}>{useRowTitle({ adminRow: entity }).value}</RowViewBinding>;",
            "export const C = () => <CollectionTableBinding onEntityClick={(entity) => entity.id} highlightedRows={[]} getPropertyFor={({ adminRow }) => adminRow}/>;",
            "export const D = () => <ListView selectedRowId=\"1\"/>;",
            "export const E = ({ rowId, OriginalComponent, ...rest }: SlotComponentProps<\"row.detail\">) => <OriginalComponent {...rest} rowId={rowId}/>;"
        ]);
        expect(upgrade(files).files).toEqual(files);
    });

    it("is read where its type is given what its rows are", () => {
        expect(one([
            "import type { CollectionActionsProps, CorabaseContext, DetailViewBindingProps, RowViewBindingProps, TableRowActionProps } from \"@corabase/cms\";",
            "export const a: RowViewBindingProps<Post> = { collection, entity, path: \"p\" };",
            "export const b = (props: RowViewBindingProps<Post>) => props.entity.id;",
            "export const c = ({ entityId }: DetailViewBindingProps<Post>) => entityId.toString();",
            "export const d = (props: CollectionActionsProps<Post, User, Controller>) => props.collectionEntitiesCount;",
            "export const e = (context: CorabaseContext<User>) => context.sidePanelController.open({ path: \"p\", entityId: \"1\" });",
            "export const f = ({ context }: TableRowActionProps<Post>) => context.sidePanelController.open({ path: \"p\", entityId: \"1\" });"
        ].join("\n"), "frontend/src/x.tsx").split("\n").slice(1)).toEqual([
            "export const a: RowViewBindingProps<Post> = { collection, adminRow: entity, path: \"p\" };",
            "export const b = (props: RowViewBindingProps<Post>) => props.adminRow.id;",
            "export const c = ({ rowId }: DetailViewBindingProps<Post>) => rowId.toString();",
            "export const d = (props: CollectionActionsProps<Post, User, Controller>) => props.rowCount;",
            "export const e = (context: CorabaseContext<User>) => context.sidePanelController.open({ path: \"p\", id: \"1\" });",
            "export const f = ({ context }: TableRowActionProps<Post>) => context.sidePanelController.open({ path: \"p\", id: \"1\" });"
        ]);
    });

    it("is known on every type the panel exports with it", () => {
        // The declarations themselves: a type added with an old name is one the upgrade has to know.
        const packages = path.resolve(import.meta.dirname, "../../..");
        const exported = fs.readFileSync(path.join(packages, "../contracts/surfaces/exports.txt"), "utf8");
        const cases: { type: string; old: string; now: string }[] = [];
        // Not the type's own: what a function in it is handed, which the tests above have.
        const inside = new Set(["PluginHooks.parentEntityIds", "CollectionTableBindingProps.entity", "SelectableTableProps.entity"]);
        for (const name of ["cms-types", "cms", "app", "ui"]) {
            for (const file of fs.readdirSync(path.join(packages, name, "src"), { recursive: true, encoding: "utf8" })) {
                if (!/\.tsx?$/.test(file) || /\.test\./.test(file)) continue;
                const text = fs.readFileSync(path.join(packages, name, "src", file), "utf8");
                for (const match of text.matchAll(/@deprecated Use `(\w+)` instead\. \*\/\s*(\w*(?:entit)\w*)\??:/gi)) {
                    const type = [...text.slice(0, match.index).matchAll(/^(export )?(?:interface|type|function) (\w+)/gm)].at(-1);
                    if (!type?.[1] || !(name === "cms-types" || new RegExp(`^(?:type|interface) ${type[2]}\\b`, "m").test(exported)) || inside.has(`${type[2]}.${match[2]}`)) continue;
                    cases.push({ type: type[2], old: match[2], now: match[1] });
                }
            }
        }
        expect(cases.length).toBeGreaterThan(30);
        const missed = cases.filter(({ type, old, now }) => {
            // A type of a function has the name on what the function is handed.
            const text = (member: string): string => [
                `import type { ${type} } from "@corabase/cms-types";`,
                `export const a = (props: ${type}<Post>) => props.${member};`,
                `export const b: ${type} = ({ ${member}: value }) => value;`
            ].join("\n");
            const { files, left } = upgrade({ "a.tsx": text(old) });
            const [, a, b] = files["a.tsx"].split("\n");
            const [, thenA, thenB] = text(now).split("\n");
            return !(old === "onEntityClick" ? left.length > 0 : a === thenA || b === thenB);
        });
        expect(missed).toEqual([]);
    });

    it("keeps its name on a move to a release that has only that one", () => {
        expect(upgrade(OLD, true, () => false)).toEqual({ files: OLD, left: [] });
    });

    it("is renamed to a type the package exports, which keeps the old one", () => {
        const surface = fs.readFileSync(path.resolve(import.meta.dirname, "../../../../contracts/server.api.txt"), "utf8");
        for (const { to } of DEPRECATED_EXPORTS) for (const name of Object.entries(to).flat()) expect(surface).toMatch(new RegExp(`^(?:type|interface) ${name}\\b`, "m"));
    });
});

describe("the agent instruction files", () => {
    it("take the names as words, and leave the word Rebase", () => {
        expect(rewriteRemovedNamesInProse("Rebase: call `createRebaseClient`; `rebase.sql()` and `ctx.rebase.data`. rebase.pro, `rebase dev`, rebase.resources.json and ./RebaseClient.ts stay. initializeRebaseBackend."))
            .toBe("Rebase: call `createCorabaseClient`; `corabase.sql()` and `ctx.corabase.data`. rebase.pro, `rebase dev`, rebase.resources.json and ./RebaseClient.ts stay. initializeCorabaseBackend.");
    });
});
