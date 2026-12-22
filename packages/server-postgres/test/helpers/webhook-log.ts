import { WebhookDispatcher } from "@corabase/server";
import type { PostgresTableRegistry } from "../../src/model/PostgresTableRegistry";

/**
 * Webhooks on `tables`, wired to writes as `create-backend` wires them, and
 * the deliveries they queue: `EVENT table:id`, in order.
 */
export function webhookLog(registry: PostgresTableRegistry, tables: readonly string[]): string[] {
    const deliveries: string[] = [];
    const webhooks = new WebhookDispatcher({
        jobQueue: {
            enqueue: async (_task: string, delivery: unknown) => {
                const { payload } = delivery as { payload: { type: string; table: string; record?: { id?: unknown } | null; old_record?: { id?: unknown } | null } };
                deliveries.push(`${payload.type} ${payload.table}:${String(payload.record?.id ?? payload.old_record?.id)}`);
                return "job";
            }
        }
    });
    webhooks.setWebhooks(tables.map(table =>
        ({ id: table, table, events: ["INSERT", "UPDATE", "DELETE"], url: "https://hooks.example/x", enabled: true })));
    registry.addMutationListener({
        watches: slug => webhooks.watchesTable(slug),
        afterSave: async ({ table, id, values, previousValues, status }) => {
            webhooks.enqueueEntityChange(table.slug, status === "existing" ? "UPDATE" : "INSERT", String(id), values, previousValues);
        },
        afterDelete: async ({ table, id, values }) => {
            webhooks.enqueueEntityChange(table.slug, "DELETE", String(id), values);
        }
    });
    return deliveries;
}
