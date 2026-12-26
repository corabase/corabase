---
title: Review Queue
sidebar_label: Review Queue
description: Let agents propose inserts, updates and deletes while people approve them in the admin panel, with @corabase/plugin-review.
draft: true
---

`@corabase/plugin-review` puts a person between an agent and your data. The agent proposes a change. Nothing in the table moves until someone who reviews that table approves it in the admin panel.

It is a plugin, outside the core packages, with three entry points:

| Entry | Loaded by | What it holds |
|---|---|---|
| `@corabase/plugin-review/config` | table files, the function, the panel | The configuration types, `reviewRls()`, the config checks |
| `@corabase/plugin-review/server` | the backend | `reviewFunction()`: propose, list, approve, reject. `reviewTools()`: the same over MCP |
| `@corabase/plugin-review` | the admin panel | `useReviewPlugin()`: the review queue |

There are two ways to review a table.

- **Staged table.** A proposal is recorded in `cora.staged_changes`, beside the table. The row is untouched until a reviewer approves, and the approval runs the write under the reviewer's own row-level security.
- **State field.** The row carries its own review state in a column such as `status`. An agent role may only write rows in the pending state, which Postgres enforces with a restrictive policy. A reviewer approves by setting the column to the approved value.

## Declare the review once

The server and the admin panel read the same object, so keep it in one file. It is keyed by table slug:

```typescript
// backend/review.ts
import type { ReviewConfig, StateFieldReview } from "@corabase/plugin-review/config";

// Rows carry their own state.
export const postsReview: StateFieldReview = {
    mode: "state-field",
    field: "status",
    pendingValue: "draft",
    approvedValue: "published",
    rejectedValue: "rejected",
    agentRoles: ["agent"],
    reviewerRoles: ["editor"]
};

export const review: ReviewConfig = {
    collections: {
        // Proposals wait beside the table.
        orders: { mode: "staged-table", agentRoles: ["agent"], reviewerRoles: ["ops"] },
        posts: postsReview
    }
};
```

The `admin` role always reviews. A staged-table review's `agentRoles` are the roles that may propose besides the reviewers. Leave it out and any signed-in caller may. A state-field review's `agentRoles` are the roles held to `pendingValue`. Leave it out and every caller who is not a reviewer is.

## Staged table: register the function

```typescript
// backend/functions/review.ts
import { reviewFunction } from "@corabase/plugin-review/server";
import { review } from "../review";

export default reviewFunction(review);
```

The file name is the function's name, so its routes answer under `/api/functions/review`. [Custom Functions](/docs/backend/custom-functions) covers how functions are loaded. Set `functionName` in the configuration if you register it under another name.

The table's own `rls` still decides who reaches its rows. The agent has to read a row to propose a change to it, and the reviewer has to read and write it. With `rls: "admin-only"` the agent gets `404` and only administrators can approve:

```typescript
// backend/schema/orders.ts
import { col, defineTable } from "@corabase/server/schema";

export const orders = defineTable("orders", {
    columns: {
        id: col.serial().primaryKey(),
        total: col.numeric({ precision: 10, scale: 2 }).notNull()
    },
    rls: [
        { operation: "select", roles: ["agent", "ops"] },
        { operations: ["insert", "update", "delete"], roles: ["ops"] }
    ]
});
```

| Route | What it does |
|---|---|
| `POST /changes` | Propose `{ collection, operation, recordId?, data?, reason? }`. `operation` is `insert`, `update` or `delete`. Answers `201` with the pending change |
| `GET /changes?collection=&status=` | The changes the caller reviews, and the caller's own proposals |
| `GET /changes/count?collection=&status=` | How many there are |
| `POST /changes/:id/approve` | Apply one change. Optional `{ note }` |
| `POST /changes/:id/reject` | Reject one change. Optional `{ note }` |
| `POST /changes/batch` | `{ action, ids, note? }`: an approval applies every change in one transaction, or none of them |

`cora.staged_changes` is created on first use. The end-user database role holds nothing on it, so proposals are read and decided through the plugin alone.

A backend with [`CORABASE_PROVISION=false`](/docs/getting-started/configuration) creates nothing, and answers `503 REVIEW_STORE_MISSING` until the table is there. Create it as the role that owns the `cora` schema, and let the backend's role select, insert and update it:

```sql
CREATE TABLE cora.staged_changes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    collection_slug TEXT NOT NULL,
    operation TEXT NOT NULL CHECK (operation IN ('insert', 'update', 'delete')),
    target_record_id TEXT,
    before_data JSONB,
    baseline_data JSONB,
    proposed_data JSONB,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
    actor_type TEXT NOT NULL DEFAULT 'api_key',
    actor_id TEXT,
    actor_label TEXT,
    reason TEXT,
    reviewed_by TEXT,
    reviewed_at TIMESTAMPTZ,
    review_note TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_staged_changes_lookup ON cora.staged_changes (collection_slug, status, created_at DESC);
REVOKE ALL ON cora.staged_changes FROM cora_user;
```

### Give the agent a key that can only propose

`data:stage` lets a credential propose changes and nothing else. REST, bulk, batch, realtime and MCP writes need `data:write` or `data:delete`, so a key without them is refused at each with `403 SCOPE_MISSING`. Narrow it to a table the way every data scope is narrowed. `ADMIN_TOKEN` is an administrator's access token:

```bash
CORABASE_URL=http://localhost:3001
ADMIN_TOKEN="<an administrator's access token>"
curl -X POST "$CORABASE_URL/api/admin/api-keys" \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H "Content-Type: application/json" \
  -d '{ "name": "outreach-agent", "scopes": ["data:read:orders", "data:stage:orders"], "roles": ["agent"] }'
```

The key can also read its tables' schema (their columns, types and relations), which it needs to propose. Rows take `data:read`.

The agent proposes with the key it was given:

```bash
AGENT_KEY="<the rk_live_ key created above>"
curl -X POST "$CORABASE_URL/api/functions/review/changes" \
  -H "Authorization: Bearer $AGENT_KEY" -H "Content-Type: application/json" \
  -d '{ "collection": "orders", "operation": "update", "recordId": "42", "data": { "total": 150 }, "reason": "Upsell accepted" }'
```

Do not add `functions:invoke`: the review function takes `data:stage` by itself, and `functions:invoke` would let the key call your other functions, which can do anything their code does.

### Let an assistant propose over MCP

`reviewTools()` adds `propose_change` and `list_proposed_changes` to [`/mcp`](/docs/ai/remote-mcp), and `list_review_queue`, [below](#read-the-queue-in-an-assistants-app):

```typescript
import { createCorabaseBackend } from "@corabase/server";
import { reviewTools } from "@corabase/plugin-review/server";
import { review } from "./review";

createCorabaseBackend({
    ...options, // the rest of your backend config
    mcp: { extraTools: reviewTools(review) }
});
```

Proposing, and listing what was proposed, need `data:stage`. The endpoint then offers that scope on its consent page, and a client that names no scope gets `data:read data:stage`: it can read and propose, and is never shown the tools that write. An assistant is recorded as itself, so the person it works for may approve what it proposed.

### Read the queue in an assistant's app

`show_table` opens a table inside the conversation, in a client that renders MCP Apps. If your project builds its own admin panel, the **Review queue (N)** button is there too, and opens the queue to read: the same changes, reasons and diffs the panel shows that person. It reads through `list_review_queue`, which needs `data:read` on the table. The assistant can call it as well, to say what is waiting.

Nobody approves or rejects there. The view uses the assistant's own connection, so the server could not tell your click from the assistant approving what it proposed. The queue links to the admin panel instead, at `FRONTEND_URL`. If your panel is somewhere else, say where:

```typescript
reviewTools(review, { panelUrl: "https://example.com/admin" })
```

With neither, the queue says to decide in the admin panel and shows no link. The button does not appear where the connected server has no `list_review_queue`.

### What is checked, and when

A proposal is held to the rules a REST write is held to: private, read-only and generated columns, `access.write`, column validation and field operations. It is judged with the proposer's roles when it is made and with the reviewer's when it is approved. A `$ref`, which names an earlier operation of a batch, is refused.

An insert may name its row's id in `recordId`, in `data`, or in both. The row is written with that id. Two different ids answer `400 RECORD_ID_MISMATCH`.

An approval is a write by the reviewer. It runs under their row-level security, and the table's hooks run with the reviewer as the caller. A reviewer who may not write the row cannot approve the change, and it stays pending.

| Answer | When |
|---|---|
| `409 STALE_CHANGE` | The row no longer holds what the proposer saw. Every column is compared, and the links of each relation the change sets, as the server reads them. The queue marks such a change with what moved, and it can only be rejected |
| `409 ALREADY_DECIDED` | The change was already decided. Two approvals at once apply it once |
| `403 HUMAN_REVIEW_REQUIRED` | An API key tried to decide. Opt in with `allowApiKeyDecisions: true` |
| `403 SELF_APPROVAL` | The caller proposed the change. Opt in with `allowSelfApproval: true` |
| `403 CHANGE_NOT_FULLY_VISIBLE` | The change sets a column the reviewer may not read, or replaces links to rows they cannot read |
| `429 TOO_MANY_PENDING` | The proposer already has 200 changes waiting. Set another limit with `maxPendingPerProposer` |
| `404` | The reviewer may not read the row the change is about |

Reviewers see what their own row-level security lets them read. On a table with a [tenant](/docs/collections/tenancy), a proposal belongs to its proposer's tenant, and only that tenant's reviewers and administrators see it. A change whose row has since been deleted is shown to administrators.

A proposed insert has no row to read yet, so the table's `rls` is judged on the values it proposes. An insert is shown to administrators alone when that cannot be decided: a rule in raw SQL, a rule that looks in another table, a rule on a column the proposal leaves out, or policies kept outside Corabase.

A reviewer may reject their own proposal. Someone who only proposes cannot withdraw one.

A column a hook or a default stamps, such as "created by", holds the reviewer, because they made the write. The proposer is kept on the change in `cora.staged_changes`.

Two failures leave the queue and the row disagreeing:

- If the server stops between marking a change approved and writing the row, the change stays approved and the row is unchanged.
- If the database connection drops while the write commits, the change returns to the queue although the row was written. An update or a delete is then flagged as out of date. An insert that names no `recordId` is not, so look for the row before approving it again.

## State field: add the policy

`reviewRls()` builds the restrictive policy. Spread it into the table's `rls`, after the rules that let the agent write at all:

```typescript
// backend/schema/posts.ts
import { col, defineTable } from "@corabase/server/schema";
import { reviewRls } from "@corabase/plugin-review/config";
import { postsReview } from "../review";

export const posts = defineTable("posts", {
    columns: {
        id: col.uuid().primaryKey().defaultRandom(),
        title: col.text().notNull(),
        status: col.enum(["draft", "published", "rejected"]).notNull().default("draft")
    },
    rls: [
        { operations: ["select", "insert", "update"], roles: ["agent", "editor"] },
        ...reviewRls("posts", postsReview)
    ]
});
```

An agent role may then insert a row only as `draft`, and update a row only while it is `draft` and stays `draft`. Postgres refuses anything else, through the API or any other way in under the user role. The trusted server context, the `admin` role and the reviewer roles pass untouched.

## Add the queue to the admin panel

```tsx
import { useReviewPlugin } from "@corabase/plugin-review";
import type { ReviewConfig } from "@corabase/plugin-review/config";

// The same declaration as backend/review.ts: the frontend cannot import values from backend/.
const review: ReviewConfig = {
    collections: {
        orders: { mode: "staged-table", agentRoles: ["agent"], reviewerRoles: ["ops"] }
    }
};

const reviewPlugin = useReviewPlugin(review);
// <Corabase plugins={[reviewPlugin]} … />
```

Every reviewed table gets a **Review queue (N)** button beside its view switcher. It opens the queue:

- a staged change shows whether it inserts, updates or deletes, who proposed it, the reason they gave, and a field-by-field diff with the old value struck through and the new one beside it;
- a state-field row shows its fields, and Approve and Reject set its state.

| Key | What it does |
|---|---|
| `j` / `k` | Next, previous |
| `a` | Approve |
| `r` | Reject |
| Space | Add the entry to a selection, which the buttons at the bottom decide in one batch |

A note typed at the bottom is saved with the decision.

The queue shows 100 entries at a time, as many as one batch may decide, with arrows to the rest. A value longer than 240 characters starts cut, with a button that shows all of it.

The function checks the configuration against the backend's tables on its first request, and answers `500 REVIEW_CONFIG_INVALID` naming every problem: a column that does not exist or does not hold text, or a value outside its enum.
