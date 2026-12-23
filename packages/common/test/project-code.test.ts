import { describe, expect, it } from "@jest/globals";
import { col, defineAuthTable, defineTable, json, type TableHooks } from "@corabase/types";

import { compileSchema } from "../src/schema/compile-schema";
import { compileTableDescriptors, tableDescriptorProblems } from "../src/schema/compile-descriptors";
import { describeProjectCode, hookTiming, listProjectCode } from "../src/schema/project-code";

/**
 * `listProjectCode`: every piece of code a project needs running, with an
 * address; and `compileTableDescriptors`, which serves descriptors with none.
 */

const plain = defineTable("notes", {
    columns: { id: col.uuid().primaryKey().defaultRandom(), body: col.text() },
    rls: "admin-only"
});

const orders = defineTable("orders", {
    columns: {
        id: col.uuid().primaryKey().defaultRandom(),
        ref: col.text().transform({ beforeSave: ({ value }) => value, afterRead: ({ value }) => value }),
        shipping: col.jsonb(json.object({
            lines: json.array(json.object({ sku: json.string().transform({ beforeSave: ({ value }) => value }) }))
        }))
    },
    hooks: {
        afterSave: () => undefined,
        beforeQuery: () => undefined
    },
    rls: "admin-only"
});

const users = defineAuthTable("users", {
    columns: { id: col.uuid().primaryKey().defaultRandom(), email: col.text().notNull().unique() },
    rls: "admin-only",
    auth: { onCreateUser: async values => ({ values }) }
});

describe("listProjectCode", () => {
    it("is empty for a declarative project", () => {
        const entries = listProjectCode({ tables: compileSchema([plain]) });
        expect(entries).toEqual([]);
        expect(describeProjectCode(entries)).toEqual(["This project is declarative: it can be served without its source."]);
    });

    it("addresses every table hook, transform and auth hook, in run order", () => {
        const entries = listProjectCode({ tables: compileSchema([orders, users]) });
        expect(entries).toEqual([
            { kind: "tableHook", address: "orders.hooks.beforeQuery", table: "orders", hook: "beforeQuery", timing: "in-transaction" },
            { kind: "tableHook", address: "orders.hooks.afterSave", table: "orders", hook: "afterSave", timing: "in-transaction" },
            { kind: "columnTransform", address: "orders.ref.transform", table: "orders", column: "ref", path: [], hooks: ["beforeSave", "afterRead"] },
            {
                kind: "columnTransform",
                address: "orders.shipping.lines[].sku.transform",
                table: "orders",
                column: "shipping",
                path: [{ field: "lines" }, { items: true }, { field: "sku" }],
                hooks: ["beforeSave"]
            },
            { kind: "authHook", address: "users.auth.onCreateUser", table: "users", hook: "onCreateUser" }
        ]);
    });

    it("lists the rest of the configured code after the tables", () => {
        const globalHooks: TableHooks = { afterDelete: () => undefined, beforeSave: ({ values }) => values };
        const entries = listProjectCode({
            tables: [],
            globalHooks,
            functions: ["send-invoice.ts"],
            crons: ["nightly.ts"],
            mcpTools: [{ name: "deploy" }],
            storageAuthorize: true
        });
        expect(entries.map(entry => entry.address)).toEqual([
            "hooks.beforeSave",
            "hooks.afterDelete",
            "functions/send-invoice.ts",
            "crons/nightly.ts",
            "mcp.tools.deploy",
            "storage.storageAuthorize"
        ]);
        expect(describeProjectCode(entries)).toEqual([
            "This project runs code of its own, so it cannot be served without its source:",
            "  hooks.beforeSave (inside the write's transaction)",
            "  hooks.afterDelete (inside the write's transaction)",
            "  functions/send-invoice.ts",
            "  crons/nightly.ts",
            "  mcp.tools.deploy",
            "  storage.storageAuthorize"
        ]);
    });

    it("reads a table served from its descriptor by the descriptor's flags", () => {
        const served = compileTableDescriptors(JSON.parse(JSON.stringify(compileSchema([orders, users]).map(table => table.descriptor))));
        expect(listProjectCode({ tables: served }).map(entry => entry.address)).toEqual([
            "orders.hooks.beforeQuery",
            "orders.hooks.afterSave",
            "orders.ref.transform",
            "users.auth.onCreateUser"
        ]);
    });

    it("tells the hook that runs after the commit from the ones tied to the write's transaction", () => {
        for (const hook of ["beforeQuery", "afterRead", "beforeSave", "afterSave", "afterSaveError", "beforeDelete", "afterDelete"]) {
            expect(hookTiming(hook)).toBe("in-transaction");
        }
        expect(hookTiming("afterCommit")).toBe("after-commit");
    });

    it("lists an afterCommit hook last, as running after the write commits", () => {
        const notified = defineTable("notified", {
            columns: { id: col.uuid().primaryKey().defaultRandom() },
            rls: "admin-only",
            hooks: { afterSave: () => undefined, afterCommit: () => undefined }
        });
        const entries = listProjectCode({ tables: compileSchema([notified]) });
        expect(entries).toEqual([
            { kind: "tableHook", address: "notified.hooks.afterSave", table: "notified", hook: "afterSave", timing: "in-transaction" },
            { kind: "tableHook", address: "notified.hooks.afterCommit", table: "notified", hook: "afterCommit", timing: "after-commit" }
        ]);
        expect(describeProjectCode(entries)[2]).toBe("  notified.hooks.afterCommit (after the write commits)");
    });
});

describe("compileTableDescriptors", () => {
    it("keeps each descriptor as given and carries no code", () => {
        const compiled = compileSchema([orders, users, plain]);
        const descriptors = JSON.parse(JSON.stringify(compiled.map(table => table.descriptor)));
        const served = compileTableDescriptors(descriptors);
        expect(served.map(table => table.descriptor)).toStrictEqual(compiled.map(table => table.descriptor));
        for (const table of served) {
            expect(table.hooks).toBeUndefined();
            expect(table.transforms).toBeUndefined();
            expect(table.auth).toBeUndefined();
            expect(table.def.name).toBe(table.descriptor.name);
        }
    });

    it("names what is wrong with a value that is not a descriptor", () => {
        expect(tableDescriptorProblems("posts", 3)).toEqual([{ table: "#3", message: "is not a table descriptor: expected an object." }]);
        expect(tableDescriptorProblems({ name: "posts" }).map(problem => problem.message)).toEqual(expect.arrayContaining([
            "has no `slug`: a table descriptor names its table, slug, SQL table and schema.",
            "has no `columns`.",
            "has no usable `rls`: a `posture`, its `rules` and `defaultPolicies`."
        ]));
    });
});
