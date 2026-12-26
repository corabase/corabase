---
sourceHash: dbb5431214c4d495
title: File de révision
sidebar_label: File de révision
description: Laissez des agents proposer des insertions, des mises à jour et des suppressions que des personnes approuvent dans le panneau d'administration, avec @corabase/plugin-review.
draft: true
---

`@corabase/plugin-review` place une personne entre un agent et vos données. L'agent propose un changement. Rien ne bouge dans la table tant qu'une personne chargée de réviser cette table ne l'a pas approuvé dans le panneau d'administration.

C'est un plugin, en dehors des paquets de base, avec trois points d'entrée :

| Entrée | Chargée par | Ce qu'elle contient |
|---|---|---|
| `@corabase/plugin-review/config` | les fichiers de tables, la fonction, le panneau | Les types de configuration, `reviewRls()`, les vérifications de la configuration |
| `@corabase/plugin-review/server` | le backend | `reviewFunction()` : proposer, lister, approuver, rejeter. `reviewTools()` : la même chose via MCP |
| `@corabase/plugin-review` | le panneau d'administration | `useReviewPlugin()` : la file de révision |

Il y a deux façons de réviser une table.

- **Table de propositions.** Une proposition est enregistrée dans `cora.staged_changes`, à côté de la table. La ligne reste intacte jusqu'à ce qu'un réviseur approuve, et l'approbation exécute l'écriture sous la sécurité au niveau des lignes du réviseur lui-même.
- **Champ d'état.** La ligne porte son propre état de révision dans une colonne comme `status`. Un rôle d'agent ne peut écrire que des lignes dans l'état en attente, ce que Postgres impose avec une politique restrictive. Un réviseur approuve en donnant à la colonne la valeur approuvée.

## Déclarer la révision une seule fois

Le serveur et le panneau d'administration lisent le même objet : gardez-le donc dans un seul fichier. Ses clés sont les slugs des tables :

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

Le rôle `admin` peut toujours réviser. Pour une table de propositions, les `agentRoles` sont les rôles qui peuvent proposer en plus des réviseurs. Omettez-les, et tout appelant connecté le peut. Pour un champ d'état, les `agentRoles` sont les rôles tenus à `pendingValue`. Omettez-les, et tout appelant qui n'est pas réviseur l'est.

## Table de propositions : enregistrer la fonction

```typescript
// backend/functions/review.ts
import { reviewFunction } from "@corabase/plugin-review/server";
import { review } from "../review";

export default reviewFunction(review);
```

Le nom du fichier est le nom de la fonction : ses routes répondent donc sous `/api/functions/review`. [Fonctions personnalisées](/docs/backend/custom-functions) explique comment les fonctions sont chargées. Définissez `functionName` dans la configuration si vous l'enregistrez sous un autre nom.

C'est toujours le `rls` de la table qui décide qui atteint ses lignes. L'agent doit pouvoir lire une ligne pour y proposer un changement, et le réviseur doit pouvoir la lire et l'écrire. Avec `rls: "admin-only"`, l'agent reçoit un `404` et seuls les administrateurs peuvent approuver :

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

| Route | Ce qu'elle fait |
|---|---|
| `POST /changes` | Proposer `{ collection, operation, recordId?, data?, reason? }`. `operation` vaut `insert`, `update` ou `delete`. Répond `201` avec le changement en attente |
| `GET /changes?collection=&status=` | Les changements que l'appelant révise, et ses propres propositions |
| `GET /changes/count?collection=&status=` | Leur nombre |
| `POST /changes/:id/approve` | Appliquer un changement. `{ note }` optionnel |
| `POST /changes/:id/reject` | Rejeter un changement. `{ note }` optionnel |
| `POST /changes/batch` | `{ action, ids, note? }` : une approbation applique tous les changements dans une seule transaction, ou aucun |

`cora.staged_changes` est créée à la première utilisation. Le rôle de base de données des utilisateurs finaux n'a aucun droit sur elle : les propositions se lisent et se décident donc uniquement par le plugin.

Un backend avec [`CORABASE_PROVISION=false`](/docs/getting-started/configuration) ne crée rien, et répond `503 REVIEW_STORE_MISSING` tant que la table n'existe pas. Créez-la avec le rôle qui possède le schéma `cora`, et laissez le rôle du backend y lire, insérer et mettre à jour :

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

### Donner à l'agent une clé qui ne peut que proposer

`data:stage` permet à un identifiant de proposer des changements et rien d'autre. Les écritures REST, en masse, par lot, en temps réel et via MCP demandent `data:write` ou `data:delete` : une clé qui ne les a pas est donc refusée partout avec `403 SCOPE_MISSING`. Restreignez-la à une table comme on restreint toute portée de données. `ADMIN_TOKEN` est le jeton d'accès d'un administrateur :

```bash
CORABASE_URL=http://localhost:3001
ADMIN_TOKEN="<an administrator's access token>"
curl -X POST "$CORABASE_URL/api/admin/api-keys" \
  -H "Authorization: Bearer $ADMIN_TOKEN" -H "Content-Type: application/json" \
  -d '{ "name": "outreach-agent", "scopes": ["data:read:orders", "data:stage:orders"], "roles": ["agent"] }'
```

La clé peut aussi lire le schéma de ses tables (leurs colonnes, leurs types et leurs relations), dont elle a besoin pour proposer. Lire les lignes demande `data:read`.

L'agent propose avec la clé qu'il a reçue :

```bash
AGENT_KEY="<the rk_live_ key created above>"
curl -X POST "$CORABASE_URL/api/functions/review/changes" \
  -H "Authorization: Bearer $AGENT_KEY" -H "Content-Type: application/json" \
  -d '{ "collection": "orders", "operation": "update", "recordId": "42", "data": { "total": 150 }, "reason": "Upsell accepted" }'
```

N'ajoutez pas `functions:invoke` : la fonction de révision accepte `data:stage` à lui seul, et `functions:invoke` permettrait à la clé d'appeler vos autres fonctions, qui peuvent faire tout ce que fait leur code.

### Laisser un assistant proposer via MCP

`reviewTools()` ajoute `propose_change` et `list_proposed_changes` à [`/mcp`](/docs/ai/remote-mcp), ainsi que `list_review_queue`, décrit [plus bas](#lire-la-file-dans-lapplication-dun-assistant) :

```typescript
import { createCorabaseBackend } from "@corabase/server";
import { reviewTools } from "@corabase/plugin-review/server";
import { review } from "./review";

createCorabaseBackend({
    ...options, // the rest of your backend config
    mcp: { extraTools: reviewTools(review) }
});
```

Proposer, et lister ce qui a été proposé, demandent `data:stage`. Le point de terminaison offre alors cette portée sur sa page de consentement, et un client qui ne nomme aucune portée obtient `data:read data:stage` : il peut lire et proposer, et ne voit jamais les outils qui écrivent. Un assistant est enregistré comme lui-même : la personne pour qui il travaille peut donc approuver ce qu'il a proposé.

### Lire la file dans l'application d'un assistant

`show_table` ouvre une table dans la conversation, dans un client qui affiche les MCP Apps. Si votre projet construit son propre panneau d'administration, le bouton **Review queue (N)** y est aussi, et ouvre la file en lecture : les mêmes changements, raisons et différences que le panneau montre à cette personne. Il lit à travers `list_review_queue`, qui demande `data:read` sur la table. L'assistant peut l'appeler aussi, pour dire ce qui attend.

Personne n'approuve ni ne rejette là. La vue utilise la connexion de l'assistant lui-même : le serveur ne pourrait donc pas distinguer votre clic d'une approbation par l'assistant de ce qu'il a proposé. La file renvoie plutôt au panneau d'administration, à l'adresse `FRONTEND_URL`. Si votre panneau est ailleurs, indiquez où :

```typescript
reviewTools(review, { panelUrl: "https://example.com/admin" })
```

Sans l'un ni l'autre, la file dit de décider dans le panneau d'administration et n'affiche aucun lien. Le bouton n'apparaît pas quand le serveur connecté n'a pas `list_review_queue`.

### Ce qui est vérifié, et quand

Une proposition est tenue aux mêmes règles qu'une écriture REST : colonnes privées, en lecture seule et générées, `access.write`, validation des colonnes et opérations sur les champs. Elle est jugée avec les rôles de celui qui propose quand elle est faite, et avec ceux du réviseur quand elle est approuvée. Un `$ref`, qui nomme une opération précédente d'un lot, est refusé.

Une insertion peut nommer l'identifiant de sa ligne dans `recordId`, dans `data`, ou dans les deux. La ligne est écrite avec cet identifiant. Deux identifiants différents répondent `400 RECORD_ID_MISMATCH`.

Une approbation est une écriture du réviseur. Elle s'exécute sous sa sécurité au niveau des lignes, et les hooks de la table s'exécutent avec le réviseur comme appelant. Un réviseur qui n'a pas le droit d'écrire la ligne ne peut pas approuver le changement, qui reste en attente.

| Réponse | Quand |
|---|---|
| `409 STALE_CHANGE` | La ligne ne contient plus ce qu'a vu celui qui propose. Chaque colonne est comparée, ainsi que les liens de chaque relation que le changement définit, tels que le serveur les lit. La file marque un tel changement avec ce qui a bougé, et il ne peut qu'être rejeté |
| `409 ALREADY_DECIDED` | Le changement a déjà été décidé. Deux approbations simultanées l'appliquent une seule fois |
| `403 HUMAN_REVIEW_REQUIRED` | Une clé d'API a tenté de décider. À autoriser avec `allowApiKeyDecisions: true` |
| `403 SELF_APPROVAL` | L'appelant a proposé le changement. À autoriser avec `allowSelfApproval: true` |
| `403 CHANGE_NOT_FULLY_VISIBLE` | Le changement définit une colonne que le réviseur n'a pas le droit de lire, ou remplace des liens vers des lignes qu'il ne peut pas lire |
| `429 TOO_MANY_PENDING` | Celui qui propose a déjà 200 changements en attente. Fixez une autre limite avec `maxPendingPerProposer` |
| `404` | Le réviseur n'a pas le droit de lire la ligne concernée par le changement |

Les réviseurs voient ce que leur propre sécurité au niveau des lignes les laisse lire. Sur une table avec un [tenant](/docs/collections/tenancy), une proposition appartient au tenant de celui qui propose, et seuls les réviseurs de ce tenant et les administrateurs la voient. Un changement dont la ligne a été supprimée depuis est montré aux administrateurs.

Une insertion proposée n'a pas encore de ligne à lire : le `rls` de la table est donc jugé sur les valeurs qu'elle propose. Une insertion n'est montrée qu'aux administrateurs quand cela ne peut pas être décidé : une règle en SQL brut, une règle qui consulte une autre table, une règle sur une colonne que la proposition omet, ou des politiques tenues en dehors de Corabase.

Un réviseur peut rejeter sa propre proposition. Quelqu'un qui ne fait que proposer ne peut pas en retirer une.

Une colonne qu'un hook ou une valeur par défaut remplit, comme « créé par », contient le réviseur, puisque c'est lui qui a fait l'écriture. L'auteur de la proposition est conservé avec le changement dans `cora.staged_changes`.

Deux défaillances laissent la file et la ligne en désaccord :

- Si le serveur s'arrête entre le moment où il marque un changement comme approuvé et celui où il écrit la ligne, le changement reste approuvé et la ligne est inchangée.
- Si la connexion à la base de données tombe pendant le commit de l'écriture, le changement revient dans la file alors que la ligne a été écrite. Une mise à jour ou une suppression est alors signalée comme périmée. Une insertion qui ne nomme pas de `recordId` ne l'est pas : cherchez donc la ligne avant de l'approuver de nouveau.

## Champ d'état : ajouter la politique

`reviewRls()` construit la politique restrictive. Étalez-la dans le `rls` de la table, après les règles qui autorisent l'agent à écrire :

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

Un rôle d'agent ne peut alors insérer une ligne qu'en `draft`, et ne mettre à jour une ligne que tant qu'elle est en `draft` et reste en `draft`. Postgres refuse tout le reste, par l'API ou par toute autre voie sous le rôle utilisateur. Le contexte serveur de confiance, le rôle `admin` et les rôles de réviseur passent sans restriction.

## Ajouter la file au panneau d'administration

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

Chaque table révisée reçoit un bouton **Review queue (N)** à côté de son sélecteur de vue. Il ouvre la file :

- un changement proposé montre s'il insère, met à jour ou supprime, qui l'a proposé, la raison donnée, et une différence champ par champ avec l'ancienne valeur barrée et la nouvelle à côté ;
- une ligne à champ d'état montre ses champs, et Approve et Reject définissent son état.

| Touche | Ce qu'elle fait |
|---|---|
| `j` / `k` | Suivant, précédent |
| `a` | Approuver |
| `r` | Rejeter |
| Espace | Ajouter l'entrée à une sélection, que les boutons du bas décident en un seul lot |

Une note saisie en bas est enregistrée avec la décision.

La file affiche 100 entrées à la fois, autant qu'un lot peut en décider, avec des flèches vers la suite. Une valeur de plus de 240 caractères est d'abord coupée, avec un bouton qui l'affiche en entier.

La fonction compare la configuration aux tables du backend à sa première requête, et répond `500 REVIEW_CONFIG_INVALID` en nommant chaque problème : une colonne qui n'existe pas ou ne contient pas de texte, ou une valeur hors de son enum.
