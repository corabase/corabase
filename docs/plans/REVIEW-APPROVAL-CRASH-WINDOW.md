# Closing the review queue's crash window: proposal

2026-12-22. Nothing here is built. It covers `packages/plugin-review`, `decide` and `apply` in `src/server/service.ts`.

## The gap

An approval takes two transactions on two connections:

1. The change is marked `approved` in `cora.staged_changes`, on the owner connection.
2. The row is written with `driver.batchWrite`, under the reviewer's row-level security.

If step 2 answers an error, the change goes back to `pending`. That leaves two gaps:

| What happens | The queue says | The row | Consequence |
|---|---|---|---|
| The server stops after 1 and before 2 commits, or the reopen itself fails | `approved` | unchanged | The change is lost, and nobody is told |
| The connection drops while 2 commits, so a committed write looks failed | `pending` | written | An update or a delete is flagged as stale. An insert with no `recordId` can be approved again and written twice |

Two reviewers approving at once is not affected: the claim in step 1 is one conditional `UPDATE`.

## What does not close it

- **An `applying` state with a timeout alone.** The sweep finds the change but cannot tell whether its write committed. Comparing the row settles most updates, and settles no insert without an id.
- **Marking the change inside the reviewer's transaction.** That transaction runs as `cora_user`, which holds nothing on `cora.staged_changes`. A grant or a `SECURITY DEFINER` function would let SQL run as the caller approve changes.

## Recommendation: record the write's transaction id

Postgres can say afterwards whether a transaction committed (`pg_xact_status`, Postgres 13 and later). So the approval records which transaction carries its write, before that transaction may commit.

1. **Claim.** `pending` becomes `applying`, with a fresh `claim_token` and `claimed_at`.
2. **Write.** `batchWrite` runs the operations. As the last step in its transaction it reads `pg_current_xact_id()` and awaits a callback with it.
3. **Record.** The callback, on the owner connection, runs `UPDATE … SET apply_xid = $xid WHERE id = ANY($ids) AND status = 'applying' AND claim_token = $token`. If it does not reach every claimed change, it throws and the write rolls back.
4. **Finish.** After the commit, `applying` becomes `approved`. On an error, the change is settled by the rule below instead of being reopened blindly.

A change left in `applying` is settled when the queue is next read or decided, so no scheduled job is needed:

| `apply_xid` | `pg_xact_status` | Settled as |
|---|---|---|
| set | `committed` | `approved` |
| set | `aborted` | `pending` |
| set | `in progress` | left alone |
| set | `NULL` (too old to know) | left in `applying`, shown to an admin |
| not set, claimed over a minute ago | not asked | `pending`; a write still running then fails step 3 and rolls back |

Step 3 closes both gaps: no write commits without its id on record, and no write commits after its claim was taken back. The owner connection must reach the same database as the write, as it does today.

## Why it is not built yet

It is about a day of work for a person, and it needs three decisions:

1. **A new hook on the driver interface.** `BatchWriteProps` in `@corabase/types` gains something like `beforeCommit?: (tx: { transactionId: string }) => Promise<void>`. It is marked `@internal`, but the interface is what driver authors implement, and the 1.0 lock is being settled on another branch. A driver without it keeps today's behaviour.
2. **A fourth status callers can see.** `applying` appears in the API and MCP answers and needs a label in the queue. The alternative is to answer it as `pending` with approval refused.
3. **A change to an existing table.** `cora.staged_changes` is created on first use with a `CHECK` on `status`. It needs three new columns and a wider `CHECK`, applied idempotently at the same point. The package is private, so doing this before publishing avoids a migration for users.

## Tests it needs

- Stop between claim and write: the change returns to `pending` and can be approved.
- Commit, then lose the answer: the change settles as `approved`, and the insert exists once.
- Take the claim back while the write is running: the write rolls back.
- Roll back after the id was recorded: the change returns to `pending`.
