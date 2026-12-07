/**
 * A project with no code in it can be served from its `TableDescriptor`s as
 * plain JSON, by a process that never imported its `defineTable` source.
 *
 * This file holds the rule to that, on every table this repository has to
 * hand — the example app's `backend/schema`, the table-features fixtures, a
 * fixture that says everything a descriptor carries (every column and relation
 * kind, views, the auth table, tenancy, soft delete, search, a vector index,
 * hooks and transforms), and every set of the plan-golden corpus:
 *
 * 1. a descriptor survives `JSON.stringify` / `JSON.parse` unchanged — no
 *    `Date`, `RegExp`, function, `undefined`-only fact or class instance in it;
 * 2. everything the schema pipeline emits from the round-tripped descriptors
 *    (`compileTableDescriptors`) is byte for byte what it emits from the
 *    definitions: the plan, the DDL under every option, the policies, search,
 *    vector, triggers, views, the Drizzle schema, the boot plans;
 * 3. what is code stays behind: a table that declares hooks or transforms is
 *    served from its descriptor with them named and absent.
 *
 * The other half — a backend booted from the round-tripped descriptors on
 * PGlite answers the same data, relation and RLS assertions as one booted from
 * the definitions — is the existing suites, parametrized over the two boot
 * modes (`helpers/boot-modes.ts`): `relations-native-tables`,
 * `wire-read-values`, `mcp-rls-end-to-end` and `built-in-tables-boot` (a real
 * `initializeCorabaseBackend` over HTTP, with `tableDescriptors`).
 */
import { describe, it, expect, beforeAll, afterAll } from "@jest/globals";
import {
    compileSchema,
    compileTableDescriptors,
    describeProjectCode,
    isSchemaDefinitionError,
    listProjectCode,
    type CompileSchemaOptions
} from "@corabase/common";
import type { AnyTableDef, AnyViewDef, ColumnType, CompiledTable, DefaultRls } from "@corabase/types";

import * as appSchema from "../../../app/backend/schema";
import { renderSchemaOutputs } from "../src/schema/render-outputs";
import { compileSet } from "./helpers/plan-tables";
import { loadPlanCorpus, type PlanCorpus } from "./helpers/plan-corpus";
import { servedFromDescriptors, throughJson } from "./helpers/boot-modes";
import { TABLE_FEATURES } from "./fixtures/table-features";
import {
    DESCRIPTOR_BOOT_DEFAULT_RLS,
    DESCRIPTOR_BOOT_EXTENSIONS,
    DESCRIPTOR_BOOT_TABLES
} from "./fixtures/descriptor-boot-tables";

/** The example app's tables: every export of its `backend/schema` index but `defaultRls`. */
function appTables(): { defs: (AnyTableDef | AnyViewDef)[]; defaultRls: DefaultRls } {
    const { defaultRls, ...tables } = appSchema;
    return { defs: Object.values(tables), defaultRls };
}

interface NativeSet {
    id: string;
    defs: (AnyTableDef | AnyViewDef)[];
    options: CompileSchemaOptions;
    databaseExtensions?: readonly string[];
}

const NATIVE_SETS: NativeSet[] = [
    { id: "app/backend/schema", ...(() => { const app = appTables(); return { defs: app.defs, options: { defaultRls: app.defaultRls } }; })() },
    { id: "table-features", defs: TABLE_FEATURES, options: {} },
    {
        id: "descriptor-boot-tables",
        defs: DESCRIPTOR_BOOT_TABLES,
        options: { defaultRls: DESCRIPTOR_BOOT_DEFAULT_RLS },
        databaseExtensions: DESCRIPTOR_BOOT_EXTENSIONS
    }
];

/**
 * The same tables, given only their descriptors through JSON — each stand-in
 * definition throwing when read, so a planner or renderer that reaches past
 * the descriptor fails here.
 */
const fromDescriptors = (compiled: readonly CompiledTable[]): CompiledTable[] =>
    servedFromDescriptors(throughJson(compiled.map(table => table.descriptor)));

/** Asserts claims 1 and 2 on one set of compiled tables. */
function expectServableFromDescriptors(compiled: readonly CompiledTable[], databaseExtensions?: readonly string[]): void {
    const descriptors = compiled.map(table => table.descriptor);
    // 1. Through JSON without loss. `toStrictEqual` fails on a Date that came
    // back a string, a RegExp that came back `{}`, a dropped function.
    expect(throughJson(descriptors)).toStrictEqual(descriptors);

    // 2. Everything the pipeline emits, from either side.
    const served = fromDescriptors(compiled);
    expect(served.map(table => table.descriptor)).toStrictEqual(descriptors);
    const options = databaseExtensions ? { databaseExtensions } : {};
    expect(renderSchemaOutputs(served, options)).toEqual(renderSchemaOutputs(compiled, options));
}

describe("descriptor boot: the tables written with defineTable", () => {
    it.each(NATIVE_SETS.map(set => [set.id, set] as const))("%s is servable from its descriptors alone", (_id, set) => {
        expectServableFromDescriptors(compileSchema(set.defs, set.options), set.databaseExtensions);
    });

    it("the fixture covers what it claims to", () => {
        const set = NATIVE_SETS.find(entry => entry.id === "descriptor-boot-tables");
        if (!set) throw new Error("the descriptor-boot-tables set is missing");
        const descriptors = compileSchema(set.defs, set.options).map(table => table.descriptor);
        const kinds = new Set<string>(descriptors.flatMap(table => table.columns.map(column => column.type.kind)));
        // Every kind `ColumnType` has: a new kind fails to compile here until
        // the fixture has a column of it.
        const everyKind: Record<ColumnType["kind"], true> = {
            uuid: true, text: true, varchar: true, char: true, enum: true, smallint: true, integer: true, bigint: true,
            smallserial: true, serial: true, bigserial: true, real: true, doublePrecision: true, numeric: true,
            boolean: true, date: true, time: true, timestamptz: true, jsonb: true, json: true, array: true,
            bytea: true, vector: true, other: true
        };
        for (const kind of Object.keys(everyKind)) {
            expect([kind, kinds.has(kind)]).toEqual([kind, true]);
        }
        const relations = new Set(descriptors.flatMap(table => table.relations.map(relation => relation.kind)));
        expect([...relations].sort()).toEqual(["belongsTo", "hasMany", "hasOne", "manyToMany", "via"]);
        const has = (predicate: (table: typeof descriptors[number]) => boolean): boolean => descriptors.some(predicate);
        expect(has(table => table.auth?.roles !== undefined && table.auth.scopes !== undefined)).toBe(true);
        expect(has(table => table.tenant !== undefined)).toBe(true);
        expect(has(table => table.softDelete !== undefined)).toBe(true);
        expect(has(table => table.history === true)).toBe(true);
        expect(has(table => table.search !== undefined)).toBe(true);
        expect(has(table => table.columns.some(column => column.vectorIndex !== undefined && column.vectorIndex !== false))).toBe(true);
        expect(has(table => table.columns.some(column => column.storage !== undefined))).toBe(true);
        expect(has(table => table.view?.materialized === true)).toBe(true);
        expect(has(table => table.view?.materialized === false)).toBe(true);
        expect(has(table => table.hooks !== undefined)).toBe(true);
        // What a project declares instead of a hook: each is data, so each
        // must cross as a descriptor and plan the same on the other side.
        expect(has(table => table.columns.some(column => column.rollup !== undefined))).toBe(true);
        expect(has(table => table.columns.some(column => column.access?.mask !== undefined))).toBe(true);
        expect(has(table => table.columns.some(column => column.validate !== undefined))).toBe(true);
        expect(has(table => table.columns.some(column => column.generated !== undefined))).toBe(true);
        expect(has(table => (table.checks?.length ?? 0) > 0)).toBe(true);
    });
});

describe("descriptor boot: every set of the plan-golden corpus", () => {
    let corpus: PlanCorpus;
    beforeAll(async () => {
        corpus = await loadPlanCorpus();
    });
    afterAll(() => corpus.dispose());

    it("every set the planner compiles is servable from its descriptors alone", () => {
        let checked = 0;
        for (const set of corpus.sets) {
            let compiled: CompiledTable[];
            try {
                compiled = compileSet(set.collections);
            } catch (error) {
                // A set the table model refuses is plan-golden.test.ts's to
                // account for; it has no descriptors to round-trip.
                if (isSchemaDefinitionError(error)) continue;
                throw error;
            }
            try {
                expectServableFromDescriptors(compiled, set.options.databaseExtensions);
            } catch (error) {
                throw new Error(`corpus set "${set.id}": ${error instanceof Error ? error.message : String(error)}`, { cause: error });
            }
            checked++;
        }
        expect(checked).toBeGreaterThanOrEqual(10);
    });
});

describe("descriptor boot: code stays behind, named", () => {
    const set = NATIVE_SETS.find(entry => entry.id === "descriptor-boot-tables");
    if (!set) throw new Error("the descriptor-boot-tables set is missing");
    const compiled = compileSchema(set.defs, set.options);
    const served = fromDescriptors(compiled);
    const tasks = (tables: readonly CompiledTable[]) => tables.find(table => table.descriptor.slug === "tasks");
    const accounts = (tables: readonly CompiledTable[]) => tables.find(table => table.descriptor.slug === "accounts");

    it("a table with hooks and transforms keeps its data and loses its code", () => {
        const declared = tasks(compiled);
        const fromJson = tasks(served);
        // From the definitions: the code is there.
        expect(declared?.hooks?.beforeSave).toEqual(expect.any(Function));
        expect(Object.keys(declared?.transforms ?? {}).sort()).toEqual(["body", "title"]);
        // From the descriptors: the same descriptor, hooks named, no code.
        expect(fromJson?.descriptor).toStrictEqual(declared?.descriptor);
        expect(fromJson?.descriptor.hooks).toEqual({ beforeSave: true, afterSave: true, afterRead: true });
        expect(fromJson?.descriptor.columns.find(column => column.key === "title")?.transforms).toEqual({ beforeSave: true });
        expect(fromJson?.hooks).toBeUndefined();
        expect(fromJson?.transforms).toBeUndefined();
    });

    it("the auth table keeps its roles, scopes and hook flags, and loses its lifecycle hooks", () => {
        expect(accounts(compiled)?.auth?.onCreateUser).toEqual(expect.any(Function));
        const fromJson = accounts(served);
        expect(fromJson?.descriptor.auth?.roles?.editor?.scopes).toEqual(["data:read", "data:write"]);
        expect(fromJson?.descriptor.auth?.scopes?.["reports:run"]?.label).toBe("Run reports");
        expect(fromJson?.descriptor.auth?.hooks).toEqual({ onCreateUser: true, onResetPassword: true });
        expect(fromJson?.auth).toBeUndefined();
    });

    it("listProjectCode names the same code from either side, with its address", () => {
        const fromDefs = listProjectCode({ tables: compiled }).map(entry => entry.address);
        expect(fromDefs).toEqual([
            "accounts.auth.onCreateUser",
            "accounts.auth.onResetPassword",
            "tasks.hooks.afterRead",
            "tasks.hooks.beforeSave",
            "tasks.hooks.afterSave",
            "tasks.title.transform",
            "tasks.body.text.transform"
        ]);
        // From the descriptors the nested transform is not named: a descriptor
        // flags a column's own transform, not one inside its JSON value.
        expect(listProjectCode({ tables: served }).map(entry => entry.address)).toEqual(
            fromDefs.filter(address => address !== "tasks.body.text.transform")
        );
    });

    it("a project with no code is declarative", () => {
        const plain = compileSchema(TABLE_FEATURES);
        expect(listProjectCode({ tables: plain })).toEqual([]);
        expect(describeProjectCode([])).toEqual(["This project is declarative: it can be served without its source."]);
    });
});

describe("compileTableDescriptors refuses what it cannot serve", () => {
    const descriptors = throughJson(compileSchema(TABLE_FEATURES).map(table => table.descriptor));

    it("a value that is not a descriptor", () => {
        expect(() => compileTableDescriptors([{ ...descriptors[0], columns: [] }])).toThrow(/has no `columns`/);
    });

    it("two tables with one slug", () => {
        expect(() => compileTableDescriptors([descriptors[0], descriptors[0]])).toThrow(/already has/);
    });

    it("a relation to a slug not in the set", () => {
        const withRelation = descriptors.find(table => table.relations.length > 0);
        if (!withRelation) throw new Error("the table-features fixtures have no relation");
        expect(() => compileTableDescriptors([withRelation])).toThrow(/no descriptor in the set has that slug/);
    });

    it("a view without its query", () => {
        const view = throughJson(compileSchema(DESCRIPTOR_BOOT_TABLES, { defaultRls: DESCRIPTOR_BOOT_DEFAULT_RLS })
            .map(table => table.descriptor))
            .find(table => table.kind === "view");
        if (!view?.view) throw new Error("the fixture has no view");
        const { query: _query, ...withoutQuery } = view.view;
        expect(() => compileTableDescriptors([{ ...view, view: withoutQuery }])).toThrow(/carries no query/);
    });
});
