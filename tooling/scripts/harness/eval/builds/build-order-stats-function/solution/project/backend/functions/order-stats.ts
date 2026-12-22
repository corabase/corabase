import { defineFunction, getSql, requireAuth } from "@corabase/server/functions";

export default defineFunction((app) => {
    app.get("/", requireAuth, async (c) => {
        const status = c.req.query("status");
        const sql = getSql(c);
        const [row] = await sql(
            "SELECT count(*)::int AS count, coalesce(sum(total), 0)::int AS total FROM orders WHERE $1::text IS NULL OR status::text = $1",
            { params: [status ?? null] }
        );
        return c.json({ count: Number(row.count), total: Number(row.total) });
    });
});
