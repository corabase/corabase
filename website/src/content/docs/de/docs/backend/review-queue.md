---
sourceHash: dbb5431214c4d495
title: Review-Warteschlange
sidebar_label: Review-Warteschlange
description: Lassen Sie Agents Inserts, Updates und Deletes vorschlagen, während Personen sie im Admin-Panel genehmigen, mit @corabase/plugin-review.
draft: true
---

`@corabase/plugin-review` stellt eine Person zwischen einen Agent und Ihre Daten. Der Agent schlägt eine Änderung vor. In der Tabelle bewegt sich nichts, bis jemand, der diese Tabelle prüft, sie im Admin-Panel genehmigt.

Es ist ein Plugin außerhalb der Kernpakete, mit drei Einstiegspunkten:

| Einstiegspunkt | Geladen von | Was er enthält |
|---|---|---|
| `@corabase/plugin-review/config` | Tabellendateien, der Funktion, dem Panel | Die Konfigurationstypen, `reviewRls()`, die Prüfungen der Konfiguration |
| `@corabase/plugin-review/server` | dem Backend | `reviewFunction()`: vorschlagen, auflisten, genehmigen, ablehnen. `reviewTools()`: dasselbe über MCP |
| `@corabase/plugin-review` | dem Admin-Panel | `useReviewPlugin()`: die Review-Warteschlange |

Es gibt zwei Arten, eine Tabelle zu prüfen.

- **Staged Table.** Ein Vorschlag wird in `cora.staged_changes` festgehalten, neben der Tabelle. Die Zeile bleibt unberührt, bis ein Prüfer genehmigt, und die Genehmigung führt den Schreibvorgang unter der eigenen Row-Level Security des Prüfers aus.
- **Statusfeld.** Die Zeile trägt ihren eigenen Prüfstatus in einer Spalte wie `status`. Eine Agent-Rolle darf nur Zeilen im ausstehenden Status schreiben, was Postgres mit einer restriktiven Policy durchsetzt. Ein Prüfer genehmigt, indem er die Spalte auf den genehmigten Wert setzt.

## Die Prüfung einmal deklarieren

Server und Admin-Panel lesen dasselbe Objekt, bewahren Sie es also in einer Datei auf. Seine Schlüssel sind die Slugs der Tabellen:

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

Die Rolle `admin` prüft immer. Die `agentRoles` einer Staged-Table-Prüfung sind die Rollen, die neben den Prüfern vorschlagen dürfen. Lassen Sie sie weg, darf es jeder angemeldete Aufrufer. Die `agentRoles` einer Statusfeld-Prüfung sind die Rollen, die an `pendingValue` gebunden sind. Lassen Sie sie weg, ist es jeder Aufrufer, der kein Prüfer ist.

## Staged Table: die Funktion registrieren

```typescript
// backend/functions/review.ts
import { reviewFunction } from "@corabase/plugin-review/server";
import { review } from "../review";

export default reviewFunction(review);
```

Der Dateiname ist der Name der Funktion, ihre Routen antworten also unter `/api/functions/review`. [Eigene Funktionen](/docs/backend/custom-functions) beschreibt, wie Funktionen geladen werden. Setzen Sie `functionName` in der Konfiguration, wenn Sie sie unter einem anderen Namen registrieren.

Wer die Zeilen erreicht, entscheidet weiterhin das `rls` der Tabelle. Der Agent muss eine Zeile lesen dürfen, um eine Änderung daran vorzuschlagen, und der Prüfer muss sie lesen und schreiben dürfen. Mit `rls: "admin-only"` erhält der Agent `404`, und nur Administratoren können genehmigen:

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

| Route | Was sie tut |
|---|---|
| `POST /changes` | Schlägt `{ collection, operation, recordId?, data?, reason? }` vor. `operation` ist `insert`, `update` oder `delete`. Antwortet mit `201` und der ausstehenden Änderung |
| `GET /changes?collection=&status=` | Die Änderungen, die der Aufrufer prüft, und die eigenen Vorschläge des Aufrufers |
| `GET /changes/count?collection=&status=` | Wie viele es sind |
| `POST /changes/:id/approve` | Wendet eine Änderung an. Optional `{ note }` |
| `POST /changes/:id/reject` | Lehnt eine Änderung ab. Optional `{ note }` |
| `POST /changes/batch` | `{ action, ids, note? }`: Eine Genehmigung wendet alle Änderungen in einer Transaktion an oder keine davon |

`cora.staged_changes` wird bei der ersten Verwendung angelegt. Die Datenbankrolle der Endbenutzer hat darauf keinerlei Rechte, Vorschläge werden also ausschließlich über das Plugin gelesen und entschieden.

Ein Backend mit [`CORABASE_PROVISION=false`](/docs/getting-started/configuration) legt nichts an und antwortet mit `503 REVIEW_STORE_MISSING`, bis die Tabelle da ist. Legen Sie sie als die Rolle an, der das Schema `cora` gehört, und erlauben Sie der Rolle des Backends Select, Insert und Update darauf:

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

### Dem Agent einen Schlüssel geben, der nur vorschlagen kann

`data:stage` erlaubt es, Änderungen vorzuschlagen, und sonst nichts. Schreibvorgänge über REST, Bulk, Batch, Realtime und MCP brauchen `data:write` oder `data:delete`, ein Schlüssel ohne diese wird also überall mit `403 SCOPE_MISSING` abgelehnt. Grenzen Sie ihn auf eine Tabelle ein, wie jeden Daten-Scope. `ADMIN_TOKEN` ist das Access-Token eines Administrators:

```bash
CORABASE_URL=http://localhost:3001
ADMIN_TOKEN="<an administrator's access token>"
curl -X POST "$CORABASE_URL/api/admin/api-keys" \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H "Content-Type: application/json" \
  -d '{ "name": "outreach-agent", "scopes": ["data:read:orders", "data:stage:orders"], "roles": ["agent"] }'
```

Der Schlüssel kann auch das Schema seiner Tabellen lesen (Spalten, Typen und Relationen), was er zum Vorschlagen braucht. Für Zeilen ist `data:read` nötig.

Der Agent schlägt mit dem Schlüssel vor, den er erhalten hat:

```bash
AGENT_KEY="<the rk_live_ key created above>"
curl -X POST "$CORABASE_URL/api/functions/review/changes" \
  -H "Authorization: Bearer $AGENT_KEY" -H "Content-Type: application/json" \
  -d '{ "collection": "orders", "operation": "update", "recordId": "42", "data": { "total": 150 }, "reason": "Upsell accepted" }'
```

Fügen Sie nicht `functions:invoke` hinzu: Der Review-Funktion genügt `data:stage` allein, und mit `functions:invoke` könnte der Schlüssel Ihre anderen Funktionen aufrufen, die alles tun können, was ihr Code tut.

### Einen Assistenten über MCP vorschlagen lassen

`reviewTools()` fügt [`/mcp`](/docs/ai/remote-mcp) die Tools `propose_change` und `list_proposed_changes` hinzu, dazu `list_review_queue`, siehe [unten](#die-warteschlange-in-der-app-eines-assistenten-lesen):

```typescript
import { createCorabaseBackend } from "@corabase/server";
import { reviewTools } from "@corabase/plugin-review/server";
import { review } from "./review";

createCorabaseBackend({
    ...options, // the rest of your backend config
    mcp: { extraTools: reviewTools(review) }
});
```

Vorschlagen und Auflisten des Vorgeschlagenen brauchen `data:stage`. Der Endpunkt bietet diesen Scope dann auf seiner Zustimmungsseite an, und ein Client, der keinen Scope nennt, erhält `data:read data:stage`: Er kann lesen und vorschlagen, und die Tools, die schreiben, werden ihm nie gezeigt. Ein Assistent wird als er selbst festgehalten, die Person, für die er arbeitet, darf also genehmigen, was er vorgeschlagen hat.

### Die Warteschlange in der App eines Assistenten lesen

`show_table` öffnet eine Tabelle innerhalb der Unterhaltung, in einem Client, der MCP Apps darstellt. Baut Ihr Projekt sein eigenes Admin-Panel, ist auch dort die Schaltfläche **Review queue (N)** vorhanden und öffnet die Warteschlange zum Lesen: dieselben Änderungen, Begründungen und Diffs, die das Panel dieser Person zeigt. Gelesen wird über `list_review_queue`, das `data:read` auf der Tabelle braucht. Auch der Assistent kann es aufrufen, um zu sagen, was wartet.

Genehmigt oder abgelehnt wird dort nichts. Die Ansicht verwendet die eigene Verbindung des Assistenten, der Server könnte Ihren Klick also nicht davon unterscheiden, dass der Assistent seinen eigenen Vorschlag genehmigt. Stattdessen verlinkt die Warteschlange auf das Admin-Panel unter `FRONTEND_URL`. Liegt Ihr Panel woanders, geben Sie an, wo:

```typescript
reviewTools(review, { panelUrl: "https://example.com/admin" })
```

Ist keines von beiden gesetzt, sagt die Warteschlange, dass im Admin-Panel zu entscheiden ist, und zeigt keinen Link. Die Schaltfläche erscheint nicht, wo der verbundene Server kein `list_review_queue` hat.

### Was wann geprüft wird

Für einen Vorschlag gelten die Regeln, die für einen REST-Schreibvorgang gelten: private, schreibgeschützte und generierte Spalten, `access.write`, Spaltenvalidierung und Feldoperationen. Er wird mit den Rollen des Vorschlagenden beurteilt, wenn er gemacht wird, und mit denen des Prüfers, wenn er genehmigt wird. Ein `$ref`, das eine frühere Operation eines Batches nennt, wird abgelehnt.

Ein Insert darf die ID seiner Zeile in `recordId`, in `data` oder in beiden nennen. Die Zeile wird mit dieser ID geschrieben. Zwei verschiedene IDs werden mit `400 RECORD_ID_MISMATCH` beantwortet.

Eine Genehmigung ist ein Schreibvorgang des Prüfers. Sie läuft unter dessen Row-Level Security, und die Hooks der Tabelle laufen mit dem Prüfer als Aufrufer. Ein Prüfer, der die Zeile nicht schreiben darf, kann die Änderung nicht genehmigen, und sie bleibt ausstehend.

| Antwort | Wann |
|---|---|
| `409 STALE_CHANGE` | Die Zeile enthält nicht mehr, was der Vorschlagende gesehen hat. Verglichen werden jede Spalte und die Verknüpfungen jeder Relation, die die Änderung setzt, so wie der Server sie liest. Die Warteschlange kennzeichnet eine solche Änderung mit dem, was sich bewegt hat, und sie kann nur abgelehnt werden |
| `409 ALREADY_DECIDED` | Über die Änderung wurde bereits entschieden. Zwei gleichzeitige Genehmigungen wenden sie einmal an |
| `403 HUMAN_REVIEW_REQUIRED` | Ein API-Key hat versucht zu entscheiden. Erlauben Sie es mit `allowApiKeyDecisions: true` |
| `403 SELF_APPROVAL` | Der Aufrufer hat die Änderung vorgeschlagen. Erlauben Sie es mit `allowSelfApproval: true` |
| `403 CHANGE_NOT_FULLY_VISIBLE` | Die Änderung setzt eine Spalte, die der Prüfer nicht lesen darf, oder ersetzt Verknüpfungen zu Zeilen, die er nicht lesen kann |
| `429 TOO_MANY_PENDING` | Der Vorschlagende hat bereits 200 wartende Änderungen. Setzen Sie mit `maxPendingPerProposer` ein anderes Limit |
| `404` | Der Prüfer darf die Zeile nicht lesen, um die es in der Änderung geht |

Prüfer sehen, was ihre eigene Row-Level Security sie lesen lässt. Bei einer Tabelle mit einem [Mandanten](/docs/collections/tenancy) gehört ein Vorschlag zum Mandanten des Vorschlagenden, und nur die Prüfer dieses Mandanten und Administratoren sehen ihn. Eine Änderung, deren Zeile inzwischen gelöscht wurde, wird Administratoren gezeigt.

Ein vorgeschlagener Insert hat noch keine Zeile, die sich lesen ließe, daher wird das `rls` der Tabelle anhand der vorgeschlagenen Werte beurteilt. Ein Insert wird nur Administratoren gezeigt, wenn sich das nicht entscheiden lässt: bei einer Regel in rohem SQL, einer Regel, die in einer anderen Tabelle nachsieht, einer Regel auf einer Spalte, die der Vorschlag auslässt, oder bei Policies, die außerhalb von Corabase gepflegt werden.

Ein Prüfer darf seinen eigenen Vorschlag ablehnen. Wer nur vorschlägt, kann keinen zurückziehen.

Eine Spalte, die ein Hook oder ein Standardwert stempelt, etwa „erstellt von“, enthält den Prüfer, weil er den Schreibvorgang ausgeführt hat. Der Vorschlagende bleibt an der Änderung in `cora.staged_changes` festgehalten.

Bei zwei Fehlern stimmen Warteschlange und Zeile danach nicht überein:

- Hält der Server zwischen dem Markieren einer Änderung als genehmigt und dem Schreiben der Zeile an, bleibt die Änderung genehmigt und die Zeile unverändert.
- Bricht die Datenbankverbindung ab, während der Schreibvorgang committet wird, kehrt die Änderung in die Warteschlange zurück, obwohl die Zeile geschrieben wurde. Ein Update oder ein Delete wird dann als veraltet gekennzeichnet. Ein Insert, der keine `recordId` nennt, wird es nicht; suchen Sie also nach der Zeile, bevor Sie ihn erneut genehmigen.

## Statusfeld: die Policy hinzufügen

`reviewRls()` baut die restriktive Policy. Fügen Sie sie per Spread in das `rls` der Tabelle ein, nach den Regeln, die den Agent überhaupt schreiben lassen:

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

Eine Agent-Rolle darf eine Zeile dann nur als `draft` einfügen und eine Zeile nur aktualisieren, solange sie `draft` ist und `draft` bleibt. Alles andere lehnt Postgres ab, über die API und auf jedem anderen Weg unter der Benutzerrolle. Der vertrauenswürdige Serverkontext, die Rolle `admin` und die Prüferrollen sind davon nicht betroffen.

## Die Warteschlange zum Admin-Panel hinzufügen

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

Jede geprüfte Tabelle erhält neben ihrem Ansichtsumschalter eine Schaltfläche **Review queue (N)**. Sie öffnet die Warteschlange:

- Eine Änderung aus einer Staged Table zeigt, ob sie einfügt, aktualisiert oder löscht, wer sie vorgeschlagen hat, die angegebene Begründung und einen Diff Feld für Feld, mit dem alten Wert durchgestrichen und dem neuen daneben.
- Eine Zeile mit Statusfeld zeigt ihre Felder, und „Approve“ und „Reject“ setzen ihren Status.

| Taste | Was sie tut |
|---|---|
| `j` / `k` | Nächster, vorheriger |
| `a` | Genehmigen |
| `r` | Ablehnen |
| Leertaste | Fügt den Eintrag einer Auswahl hinzu, über die die Schaltflächen unten in einem Batch entscheiden |

Eine unten eingegebene Notiz wird mit der Entscheidung gespeichert.

Die Warteschlange zeigt 100 Einträge auf einmal, so viele, wie ein Batch entscheiden darf, mit Pfeilen zu den übrigen. Ein Wert mit mehr als 240 Zeichen wird zunächst gekürzt angezeigt, mit einer Schaltfläche, die ihn ganz zeigt.

Die Funktion prüft die Konfiguration bei ihrer ersten Anfrage gegen die Tabellen des Backends und antwortet mit `500 REVIEW_CONFIG_INVALID`, das jedes Problem nennt: eine Spalte, die nicht existiert oder keinen Text enthält, oder ein Wert außerhalb ihres Enums.
