import fs from "fs";
import path from "path";
import { col, defineTable } from "@corabase/types";
import { compileSchema } from "@corabase/common";
import { amendPlan, detectDestructiveStatements, extractPlanStatements, isSyncedPlan } from "../src/schema/destructive-sql";
import { droppedType } from "../src/schema/plan-scope";
import { planSchema } from "../src/schema/plan/plan-schema";
import { removedVectorDrops, removedVectorExcludes, removedVectors, type LiveVectorColumn } from "../src/schema/removed-vectors";

const live = (column: string, more: Partial<LiveVectorColumn> = {}): LiveVectorColumn =>
    ({ schema: "public", table: "items", column, type: "vector", indexes: [], ...more });

describe("a vector column of a declared table", () => {
    const plan = planSchema(compileSchema([defineTable("items", {
        columns: { id: col.integer().primaryKey(), kept: col.vector({ dimensions: 3 }), text: col.text(), half: col.custom({ dataType: "halfvec(3)" }) },
        rls: "admin-only"
    })]));

    it("goes when the table no longer declares it, and another table's never does", () => {
        const { gone, retyped } = removedVectors(
            [live("kept"), live("old, one", { indexes: ["by old"] }), live("text"), live("half", { type: "halfvec" }), live("e", { table: "theirs" })], plan
        );
        expect(retyped.map(each => each.column)).toEqual(["text"]);
        expect(removedVectorExcludes(gone)).toEqual(["public.items.old, one", "public.items.by old"]);
        expect(removedVectorDrops(gone)).toEqual([`ALTER TABLE "public"."items" DROP COLUMN "old, one"`]);
    });
});

describe("a statement added to Atlas's plan", () => {
    const DROP = `ALTER TABLE "public"."items" DROP COLUMN "e"`;
    const dir = path.join(__dirname, "fixtures", "atlas-dry-run");

    it.each(fs.readdirSync(dir))("comes after what %s says, which stays as it was", name => {
        const plan = fs.readFileSync(path.join(dir, name), "utf8");
        const added = amendPlan(plan, { add: [DROP] });
        expect(extractPlanStatements(added)).toEqual([...extractPlanStatements(plan), DROP]);
        expect(detectDestructiveStatements(added).map(found => found.kind)).not.toContain("UNREADABLE PLAN");
        expect(amendPlan(plan, {})).toBe(plan);
    });

    it("keeps a literal of several lines, and an unreadable plan unreadable", () => {
        const plan = `Planning migration statements (1 in total):\n\n    -> ALTER TABLE "a" ALTER COLUMN "b" SET DEFAULT 'x\n\n         -> y\n       -----\n       z';\n`;
        const [first] = extractPlanStatements(plan);
        expect(first).toContain("-> y");
        expect(extractPlanStatements(amendPlan(plan, { add: [DROP] }))).toEqual([first, DROP]);
        const unread = plan.replace("(1 in", "(2 in");
        expect(amendPlan(unread, { add: [DROP] })).toBe(unread);
    });
});

describe("a statement taken out of Atlas's plan", () => {
    const COLUMN = `ALTER TABLE "public"."items" DROP COLUMN "mood"`;
    const TYPE = `DROP TYPE "public"."items_mood"`;
    const plan = `Planning migration statements (2 in total):\n\n    -> ${COLUMN};\n    -> ${TYPE};\n`;

    it("leaves the others, and a plan with nothing in it is a synced one", () => {
        expect(extractPlanStatements(amendPlan(plan, { without: [TYPE] }))).toEqual([COLUMN]);
        expect(isSyncedPlan(amendPlan(plan, { without: [TYPE, COLUMN] }))).toBe(true);
    });

    it.each([[TYPE, `"public"."items_mood"`], [`DROP TYPE "odd ""name"`, `"odd ""name"`], [COLUMN, undefined], [`DROP TYPE "a", "b"`, undefined]])("%s", (statement, type) => {
        expect(droppedType(statement)).toBe(type);
    });
});
