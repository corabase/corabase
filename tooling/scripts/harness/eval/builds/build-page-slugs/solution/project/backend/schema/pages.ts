import { defineTable, col } from "@corabase/server/schema";

const slugify = (title: string) => title.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");

export const pages = defineTable("pages", {
    columns: {
        id: col.uuid().primaryKey().defaultRandom(),
        title: col.text().notNull(),
        slug: col.text().notNull().unique().serverDefault(),
        deletedAt: col.timestamp({ withTimezone: true }).readOnly()
    },
    softDelete: true,
    rls: [{ operation: "select", access: "public" }, { operations: ["select", "insert", "update", "delete"], roles: ["editor"] }],
    hooks: {
        beforeSave: async ({ values, status, context }) => {
            if (status === "existing" || values.slug) return values;
            const base = slugify(String(values.title));
            let slug = base;
            for (let n = 2; await context.data.table("pages").count({ where: { slug: ["==", slug] } }) > 0; n++) slug = `${base}-${n}`;
            return { ...values, slug };
        }
    }
});
