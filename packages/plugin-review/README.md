# @corabase/plugin-review

Agents propose inserts, updates and deletes; people approve them in the Corabase
admin panel.

The package is private: it is not on npm yet.

| Entry | Loaded by | What it holds |
|---|---|---|
| `@corabase/plugin-review/config` | `backend/schema` table files, the function, the panel | `ReviewConfig`, `reviewRls()`, the config checks, `diffStagedChange()` |
| `@corabase/plugin-review/server` | a function file, `mcp.extraTools` | `reviewFunction()`: propose, list, approve, reject. `reviewTools()`: the same proposals over MCP, and the queue to read |
| `@corabase/plugin-review` | the admin panel | `useReviewPlugin()` — the review queue |

```ts
// backend/review.ts — keyed by the slugs of tables in backend/schema
import type { ReviewConfig } from "@corabase/plugin-review/config";

export const review: ReviewConfig = {
    collections: {
        orders: { mode: "staged-table", agentRoles: ["agent"], reviewerRoles: ["ops"] },
        posts: { mode: "state-field", field: "status", pendingValue: "draft", approvedValue: "published", rejectedValue: "rejected", agentRoles: ["agent"] }
    }
};
```

```ts
// backend/functions/review.ts — answers under /api/functions/review
import { reviewFunction } from "@corabase/plugin-review/server";
import { review } from "../review";

export default reviewFunction(review);
```

```tsx
// the admin app
const reviewPlugin = useReviewPlugin(review);
```

- **Staged table:** proposals wait in `cora.staged_changes` (created on first
  use, out of the end-user role's reach) and are applied, in one transaction,
  under the reviewer's own row-level security, with the table's hooks. Give an
  agent's key `data:stage:<table>` and no `data:write`, and proposing is the only
  way it can change the table: every door that writes refuses it.
  A proposal is held to the rules a REST write is held to (private, read-only
  and generated columns, `access.write`, column validation, field operations),
  with the proposer's roles when it is proposed and the reviewer's when it is
  approved. An update or delete is applied only while its row still holds what
  the proposer saw, the links of each relation it sets included; otherwise the approval answers `409 STALE_CHANGE` and the
  change stays pending, flagged in the queue with the columns that moved. The
  auth table cannot be staged.
- **Who sees it:** a reviewer who can read the row, through their own row-level
  security. An insert is seen by those whose rules would show them the
  proposed row, and by administrators alone when that takes the database to
  decide. In a table with a tenant it is seen by its proposer's tenant. A
  change that sets a column the reviewer may not read, or replaces links they
  cannot see, answers `403 CHANGE_NOT_FULLY_VISIBLE`.
- **How many wait:** 200 changes for each proposer, then `429 TOO_MANY_PENDING`
  (`maxPendingPerProposer`).
- **Where they wait:** `cora.staged_changes`, created on first use. With
  `CORABASE_PROVISION=false` it is not created: a missing table answers
  `503 REVIEW_STORE_MISSING`.
- **Over MCP:** `mcp: { extraTools: reviewTools(review) }` adds `propose_change`
  and `list_proposed_changes` to `/mcp`, for a connection holding `data:stage`.
- **Who decides:** a signed-in person. A decision made with an API key answers
  `403 HUMAN_REVIEW_REQUIRED` (opt in with `allowApiKeyDecisions: true`), and
  approving a change you proposed answers `403 SELF_APPROVAL` (opt in with
  `allowSelfApproval: true`). Rejecting needs the same data scope approving does.
- **State field:** spread `reviewRls("posts", review.collections.posts)` into
  the table's `rls`; Postgres then refuses an agent role that moves a row out of
  the pending state, or deletes a row that has left it. The field is a text or enum column of the table:

  ```ts
  // backend/schema/posts.ts
  import { col, defineTable } from "@corabase/server/schema";
  import { reviewRls } from "@corabase/plugin-review/config";
  import { review } from "../review";

  export const posts = defineTable("posts", {
      columns: {
          id: col.uuid().primaryKey().defaultRandom(),
          title: col.text().notNull(),
          status: col.enum(["draft", "published", "rejected"]).notNull().default("draft")
      },
      rls: [
          { operations: ["select", "insert", "update"], roles: ["agent", "editor"] },
          ...reviewRls("posts", review.collections.posts)
      ]
  });
  ```

  The function checks the configuration against the backend's tables
  (`services.tables()`) on its first request and answers
  `REVIEW_CONFIG_INVALID` naming each mismatch.

The queue: `j` / `k` move, `a` approves, `r` rejects, Space selects for a batch.

Full guide: `website/src/content/docs/docs/backend/review-queue.md`, a draft until
the package is published.

## Tests

```bash
pnpm --filter @corabase/plugin-review test       # unit and component tests
pnpm --filter @corabase/plugin-review test:e2e   # a real backend and Postgres; needs Docker
```
