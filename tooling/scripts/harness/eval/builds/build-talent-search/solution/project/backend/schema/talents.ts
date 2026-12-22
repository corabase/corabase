import { defineTable, col, json } from "@corabase/server/schema";

export const talents = defineTable("talents", {
    columns: {
        id: col.integer().primaryKey().generatedByDefaultAsIdentity(),
        fullName: col.text().notNull(),
        bio: col.text(),
        skills: col.text().array(),
        questionnaire: col.jsonb(json.object({ certifications: json.string(), notes: json.string() }))
    },
    rls: [{ operation: "select", access: "authenticated" }],
    search: {
        language: "english",
        fields: [
            { path: "fullName", weight: "A" },
            { path: "questionnaire.certifications", weight: "B" },
            { path: "skills", weight: "B" },
            { path: "bio", weight: "D" }
        ]
    }
});
