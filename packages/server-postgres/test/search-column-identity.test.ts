/**
 * The default search must not depend on which copy of `drizzle-orm` built the
 * table.
 *
 * `buildSearchConditions` used to decide whether a column could be matched with
 * `ILIKE` by testing `column instanceof PgVarchar | PgText | PgChar`.
 * `instanceof` is class identity, so it silently answers "no" for a column
 * constructed by a *different instance of the same module* — which is what an
 * application gets whenever its own `drizzle-orm` range and the driver's do not
 * overlap and the installer resolves two copies.
 *
 * The consequence was not a crash. No condition was produced, the caller turned
 * the empty list into an impossible `WHERE`, and every search on every
 * collection without a `search` block answered 200 with an empty page — so the
 * breakage was indistinguishable from "nothing matched". Found in a deployed
 * app whose backend pinned `drizzle-orm@^0.44` against a driver asking for
 * `^0.45`: searching a users collection for `francesco` returned nothing while
 * `email ILIKE '%francesco%'` returned the row in psql.
 *
 * The test forges the condition rather than installing a second drizzle: a
 * column object that reports `varchar` from `getSQLType()` but is an instance of
 * nothing this module imported is exactly what the second copy hands over.
 */
import { LegacyCollectionConfig } from "@corabase/common/migrate";
import { pgTable, PgDialect, PgVarchar, uuid, varchar, text } from "drizzle-orm/pg-core";
import { DrizzleConditionBuilder } from "../src/utils/drizzle-conditions";
import type { PgTable } from "drizzle-orm/pg-core";
import { tablesFromCollections } from "./helpers/tables";

const users = pgTable("users", {
    id: uuid("id").primaryKey(),
    email: varchar("email").notNull(),
    displayName: varchar("display_name"),
    bio: text("bio")
});

const collection: LegacyCollectionConfig = {
    slug: "users",
    name: "Users",
    table: "users",
    properties: {
        id: {
            type: "string",
            isId: "uuid"
        },
        email: { type: "string" },
        displayName: {
            type: "string",
            columnName: "display_name"
        },
        bio: { type: "string" }
    }
};
const [described] = tablesFromCollections([collection]).descriptors;

/**
 * The columns the search was built against, by SQL identifier.
 *
 * One condition comes back, the columns OR-ed inside it — the search string
 * here is a single term, so the terms are not also AND-ed on top of that.
 */
const searchedColumns = (table: PgTable): string[] => {
    const conditions = DrizzleConditionBuilder.buildSearchConditions(
        "francesco", table, described
    );
    if (conditions.length === 0) return [];
    expect(conditions).toHaveLength(1);
    const { sql } = new PgDialect().sqlToQuery(conditions[0]);
    return sql.replace(/^\(|\)$/g, "").split(" or ");
};

describe("the ILIKE fallback tests column type, not class identity", () => {
    it("searches every text-bearing column of a normally-built table", () => {
        expect(searchedColumns(users)).toEqual([
            "\"users\".\"email\" ilike $1",
            "\"users\".\"display_name\" ilike $2",
            "\"users\".\"bio\" ilike $3"
        ]);
    });

    it("still searches them when the table came from another module instance", () => {
        // The same table, built by a second copy of `drizzle-orm` — the shape a
        // duplicate install produces: nothing in it is an instance of any class
        // this module imported.
        let foreignCore: typeof import("drizzle-orm/pg-core") | undefined;
        jest.isolateModules(() => {
            foreignCore = jest.requireActual<typeof import("drizzle-orm/pg-core")>("drizzle-orm/pg-core");
        });
        if (!foreignCore || foreignCore.PgVarchar === PgVarchar) throw new Error("no second copy of drizzle-orm was loaded");
        const foreign = foreignCore.pgTable("users", {
            id: foreignCore.uuid("id").primaryKey(),
            email: foreignCore.varchar("email").notNull(),
            displayName: foreignCore.varchar("display_name"),
            bio: foreignCore.text("bio")
        });

        expect(searchedColumns(foreign)).toHaveLength(3);
    });

    it("leaves the uuid primary key out of the search", () => {
        expect(searchedColumns(users).join(" ")).not.toContain("\"id\"");
    });
});
