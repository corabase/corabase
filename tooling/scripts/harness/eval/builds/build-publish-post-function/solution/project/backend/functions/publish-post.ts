import { defineFunction, requireAuth, requireRole } from "@corabase/server/functions";

export default defineFunction((app, { corabase }) => {
    app.post("/:id", requireAuth, requireRole("editor", "admin"), async (c) => {
        const id = Number(c.req.param("id"));
        if (!Number.isInteger(id)) return c.json({ error: "Not found" }, 404);
        const posts = corabase.dataAsAdmin.table("posts");
        const post = await posts.findById(id);
        if (!post) return c.json({ error: "Not found" }, 404);
        if (post.status !== "review") return c.json({ error: "Only a post in review can be published" }, 409);
        if (!String(post.content ?? "").trim()) return c.json({ error: "The post has no content" }, 422);
        await posts.update(id, { status: "published" });
        return c.json({ id, status: "published" });
    });
});
