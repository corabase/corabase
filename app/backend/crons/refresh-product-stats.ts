import { defineCron } from "@corabase/server";

export default defineCron({
    name: "Refresh product stats",
    schedule: "*/30 * * * *",
    description: "Counts active products and logs the total — demo/dogfood job.",

    async handler({ corabase, log }) {
        const { meta } = await corabase.dataAsAdmin.table("products").find({ limit: 1 });
        log(`products total: ${meta.total}`);
        return { total: meta.total };
    },
});
