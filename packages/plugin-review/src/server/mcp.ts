/**
 * The review queue over MCP: an assistant connected to `/mcp` proposes a
 * change with a tool instead of writing the row.
 *
 * Pass them to the backend beside the data tools:
 *
 * ```ts
 * initializeCorabaseBackend({ mcp: { extraTools: reviewTools(review) }, … });
 * ```
 *
 * Both need `data:stage`. A connection granted `data:read data:stage` reads and
 * proposes, and is never offered the tools that write.
 *
 * @module
 */

import { mcpCallerDriver, McpToolError, type McpToolContext, type McpToolDefinition } from "@corabase/server";
import { ApiError } from "@corabase/server/functions";
import { STAGE_SCOPE } from "../config/access";
import type { ReviewConfig, StagedChange } from "../config/types";
import { backendRows, backendSql, type ReviewFunctionOptions } from "./function";
import { createReviewService, type ReviewCaller } from "./service";
import { createStagedChangeStore } from "./store";

const LIST_LIMIT = 50;

/**
 * The caller of a tool. An assistant is recorded as itself, not as the person
 * it acts for: that person may then approve what it proposed, which is the
 * point of asking them.
 */
async function callerOf(ctx: McpToolContext): Promise<ReviewCaller> {
    const { caller } = ctx;
    const key = caller.credential;
    return {
        uid: caller.uid,
        roles: caller.roles,
        scopes: caller.scopes,
        // An MCP grant carries no custom claims.
        claims: {},
        actor: key
            ? { type: "api_key", id: key.id, label: key.name }
            : { type: "mcp_client", id: `mcp:${caller.clientId}:${caller.uid}`, label: caller.clientId },
        ids: [key ? key.id : `mcp:${caller.clientId}:${caller.uid}`],
        automated: true,
        driver: await mcpCallerDriver(ctx),
        tables: ctx.tables,
        provision: ctx.provision
    };
}

/** Hand a refusal to the model, which can act on it; anything else stays the generic failure it is. */
async function answering<T>(run: () => Promise<T>): Promise<T> {
    try {
        return await run();
    } catch (error) {
        if (error instanceof ApiError) throw new McpToolError(error.message);
        throw error;
    }
}

/** A change in the words the tools take it in. */
function described(change: StagedChange): Record<string, unknown> {
    return {
        change_id: change.id,
        status: change.status,
        table: change.collection_slug,
        operation: change.operation,
        id: change.target_record_id,
        values: change.proposed_data,
        reason: change.reason,
        review_note: change.review_note,
        ...(change.conflict ? { conflict: change.conflict.reason } : {})
    };
}

/**
 * `propose_change` and `list_proposed_changes`, for `mcp.extraTools`.
 *
 * @group Review
 */
export function reviewTools(config: ReviewConfig, options: ReviewFunctionOptions = {}): McpToolDefinition[] {
    const service = createReviewService(config, createStagedChangeStore(options.sql ?? backendSql), options.rows ?? backendRows);
    const tables = Object.entries(config.collections).filter(([, review]) => review.mode === "staged-table").map(([slug]) => slug);
    return [
        {
            name: "propose_change",
            title: "Propose a change",
            description: "Propose an insert, an update or a delete of one row, for a person to approve. Nothing in the table changes until they do. " +
                `Tables under review: ${tables.join(", ") || "none"}.`,
            inputSchema: {
                type: "object",
                properties: {
                    table: { type: "string", enum: tables, description: "The table the change is for." },
                    operation: { type: "string", enum: ["insert", "update", "delete"] },
                    id: { type: ["string", "number"], description: "The row an update or a delete changes. Leave it out for an insert." },
                    values: { type: "object", description: "Column names to values: every column of an insert, only the changed ones of an update." },
                    reason: { type: "string", description: "Why the change is needed. The reviewer reads it beside the change." }
                },
                required: ["table", "operation", "reason"],
                additionalProperties: false
            },
            requiredScope: STAGE_SCOPE,
            annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
            run: (args, ctx) => answering(async () => described(await service.propose(await callerOf(ctx), {
                collection: args.table,
                operation: args.operation,
                recordId: args.id,
                data: args.values,
                reason: args.reason
            })))
        },
        {
            name: "list_proposed_changes",
            title: "List proposed changes",
            description: "The changes proposed through this connection, newest first, with what the reviewer decided and why.",
            inputSchema: {
                type: "object",
                properties: {
                    table: { type: "string", enum: tables },
                    status: { type: "string", enum: ["pending", "approved", "rejected"] }
                },
                additionalProperties: false
            },
            requiredScope: STAGE_SCOPE,
            annotations: { readOnlyHint: true, openWorldHint: false },
            run: (args, ctx) => answering(async () => {
                const { data, meta } = await service.list(await callerOf(ctx), {
                    ...(typeof args.table === "string" ? { collection: args.table } : {}),
                    ...(typeof args.status === "string" ? { status: args.status } : {}),
                    limit: LIST_LIMIT,
                    offset: 0
                });
                return { changes: data.map(described), total: meta.total };
            })
        }
    ];
}
