import { defineView, col } from "@corabase/server/schema";

export const authorStats = defineView("author_stats", {
    query: `SELECT a.id AS author_id, a.name AS name, count(p.id)::int AS posts
            FROM authors a LEFT JOIN posts p ON p.author_id = a.id
            GROUP BY a.id, a.name`,
    columns: {
        authorId: col.integer().primaryKey(),
        name: col.text().notNull(),
        posts: col.integer().notNull()
    }
});
