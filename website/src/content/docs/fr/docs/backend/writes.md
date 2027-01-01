---
sourceHash: 165eeb0e0e70514d
title: Écriture via REST
sidebar_label: Écriture via REST
description: Clés d'idempotence, écritures conditionnelles avec ETag et If-Match, opérations de champ, upserts sur clé naturelle, return=minimal et lots multi-tables.
---

Les verbes sont détaillés sur la page [REST API](/docs/backend/api/). Celle-ci traite des cinq éléments qu'une écriture peut *demander* au-delà de son verbe, ainsi que du point de terminaison qui écrit sur plusieurs tables à la fois. Tous sont activables à la demande par requête : une écriture qui ne demande rien de tout cela se comporte exactement comme d'habitude.

## Écriture

Au-delà des verbes, les routes d'écriture acceptent cinq éléments qui modifient le comportement d'une écriture. Tous les cinq sont activables par requête, donc rien ici ne modifie ce que fait une requête qui ne les demande pas. Les routes imbriquées (`/api/data/authors/42/posts`) exécutent le même code d'écriture que les routes racines, donc tout ce qui figure dans cette section s'applique également à elles, à l'exception de `?onConflict=`.

Le corps d'une écriture doit être un objet JSON. `null`, un nombre, une chaîne ou un tableau renvoie un `400 BAD_REQUEST`.

Une écriture accepte les valeurs documentées par l'API REST et rien d'autre — la même structure que celle renvoyée par une lecture : une relation to-one (`belongsTo`, `hasOne`, un `via` to-one) sous la forme de la clé de la ligne liée ou `null`, une relation to-many sous la forme d'une liste de clés ou d'objets `{ id, _pivot? }`, une date sous forme de texte ISO, un vecteur sous forme de liste de nombres, un géopoint sous la forme `{ latitude, longitude }`, un `bytea` sous forme de texte base64 (une URL `data:` est également acceptée). Une relation to-one écrite sous forme d'objet (`{ "author": { "id": 5 } }`) renvoie une erreur `400 VALIDATION_INVALID_VALUE` ("'posts.author' links one 'authors' row: write that row's key …"), tout comme un vecteur écrit sous la forme `{ "value": [...] }`. En processus, `corabase.dataAsAdmin` accepte également un `Date` et un `Buffer` / `Uint8Array`.

N'envoyez que les champs que vous modifiez. JSON ne peut pas transporter toutes les valeurs qu'une colonne peut contenir : `NaN` et l'infini, un décimal de plus d'environ 17 chiffres, les microsecondes d'un horodatage, et un `null` JSON stocké dans une colonne JSON. Une ligne lue puis réécrite en entier les perd, même dans des champs que personne n'a modifiés.

Écrire une relation `hasMany` ou `hasOne` depuis le parent (`{ "replies": [1, 2] }` sur un thread) définit la clé étrangère sur les lignes enfants, et est donc soumis aux règles de cette clé : une colonne clé qui est `.readOnly()`, `.private()` ou restreinte par `access.write` la refuse (`400 VALIDATION_EXCLUDED_FIELDS` / `FIELD_NOT_WRITABLE`, "Writing 'replies' on 'threads' sets 'threadId' on the rows of 'replies'"), tout comme le ferait une écriture de la clé directement sur l'enfant.

Une mise à jour ne peut pas modifier la clé d'une ligne. Un corps qui spécifie la clé avec une autre valeur renvoie une erreur `400 KEY_IMMUTABLE`, avant l'exécution de tout hook et sans rien écrire, quelle que soit la provenance de la mise à jour : REST, socket temps réel, MCP ou le `corabase.dataAsAdmin` intra-processus. La clé que possède déjà la ligne est acceptée, comme lorsqu'un formulaire renvoie la ligne entière. Pour déplacer une ligne vers une nouvelle clé, créez-la au nouvel emplacement et supprimez l'ancienne.

### Idempotence

`Idempotency-Key: <uuid>` sur n'importe quelle écriture signifie « si vous avez déjà répondu à cette requête exacte, répondez-y à nouveau plutôt que de l'exécuter deux fois ».

```bash
curl -X POST /api/data/orders \
     -H "Idempotency-Key: 1f0f…" \
     -d '{"total": 40}'
```

Un client qui ne reçoit jamais de réponse ne peut pas savoir si l'écriture a été validée, il réessaie donc — et sans clé, le serveur ne peut distinguer cette nouvelle tentative d'une deuxième véritable écriture. Sur une table avec un identifiant attribué par le serveur, cela crée une ligne en double, car l'identifiant inventé par le client n'a jamais été utilisé.

Une clé désigne **une seule requête** : elle enregistre la méthode, le chemin, la chaîne de requête (query string) et le corps pour lesquels elle a été revendiquée. Renvoyez cette requête exacte et sa réponse sera rejouée ; envoyez-en une différente sous la même clé et elle sera refusée avec `IDEMPOTENCY_KEY_REUSED` (422) au lieu de recevoir le résultat de la première. Une nouvelle tentative qui arrive alors que la première est toujours en cours reçoit `IDEMPOTENCY_KEY_IN_PROGRESS` (409) — renvoyez-la une fois la première terminée. La chaîne de requête compte car elle modifie l'action de la requête : `DELETE /api/data/posts/5?hard=true` sous la clé d'une suppression réversible antérieure est une requête différente, pas un rejeu. L'ordre de ses paramètres n'a pas d'importance.

Pris en charge sur `POST`, `PATCH`, `DELETE`, sur les trois routes `/bulk` et sur `/_batch`. Quand aucune réponse n'est arrivée, renvoyez la même clé : l'écriture est faite une seule fois, avec ce que ses hooks ont écrit via `context.data`. Après `504 WRITE_OUTCOME_UNKNOWN`, renvoyez l'écriture avec la clé de `details.idempotencyKey`, qui s'y trouve même quand le SDK l'a créée pour vous. Si elle n'y est pas, vérifiez si l'écriture a été enregistrée avant de la renvoyer : aucune clé n'a été envoyée, ou elle n'a pas été conservée, comme pour un appelant qui n'est pas connecté et pour une écriture qui crée des utilisateurs. (Une table d'[une autre base de données](/docs/backend/multiple-sources/#what-a-second-database-does-not-share) a une lacune.)

Ce qu'un hook écrit dans une transaction à lui (`db.transaction`, et non `context.data`) sort de cette promesse. Quand son issue n'est pas connue, le `504` ne nomme aucune clé, et renvoyer la requête, même sous la même clé, exécute le hook une nouvelle fois. Le [client hors ligne](/docs/sdk/offline/) la renvoie, lui : faites donc en sorte qu'un tel hook puisse s'exécuter deux fois sans risque.

Les clés ont une durée de vie de 24 heures et sont limitées à l'appelant connecté ; une requête non authentifiée n'ayant pas d'entité principale à laquelle s'associer, l'en-tête y est ignoré. Quand la base de données ne peut pas dire si une clé a servi, l'écriture est refusée avec un `503` : renvoyez-la avec la même clé. Si une base de données n'a jamais conservé de clé pour ce serveur, et refuse de le faire, l'en-tête est ignoré ; le log le dit une fois. Une clé de 255 caractères au plus tient toujours. Une clé plus longue que ce que la base de données peut conserver est refusée avec `IDEMPOTENCY_KEY_TOO_LONG` (400), et rien n'est écrit.

`DELETE` est le cas qui mérite une double lecture. Rejouée sans clé, la deuxième tentative constate que la ligne n'existe plus et renvoie `404` — ce qu'un client qui réessaie interprète comme un échec définitif pour une suppression qui a en réalité réussi. Avec une clé, elle rejoue le `204`.

### Concurrence optimiste : `ETag` et `If-Match`

`GET /api/data/:slug/:id` renvoie un `ETag`, tout comme le `GET` imbriqué sur une seule ligne. Renvoyez-le dans `If-Match` lors d'un `PATCH` ou `DELETE` ultérieur et l'écriture sera refusée avec un code `412` si la ligne a été modifiée entre-temps.

Un `PATCH` réussi répond avec l'`ETag` de la version qu'il a écrite, de sorte que l'écriture conditionnelle suivante ne nécessite aucune lecture préalable. Le tag accompagne également une réponse `204` renvoyée pour `Prefer: return=minimal`, et une réponse rejouée pour une `Idempotency-Key` porte le même tag que la première. Un abonnement en temps réel aux lignes porte le même tag sur chaque trame (voir [Temps réel](/docs/backend/realtime/)).

```bash
# read
curl -i /api/data/docs/d1
# → ETag: "9f2c…"

# write, conditionally
curl -X PATCH /api/data/docs/d1 \
     -H 'If-Match: "9f2c…"' \
     -d '{"title": "Second draft"}'
# → 412 PRECONDITION_FAILED if somebody else edited it first
```

Sans cela, le schéma lecture-modification-écriture applique la règle du « dernier arrivant gagne » sur tout ce que la seconde écriture n'a pas envoyé : deux éditeurs à une seconde d'intervalle réussissent tous les deux et la modification du premier disparaît sans la moindre erreur.

Le tag est dérivé d'une colonne d'horodatage avec `.onUpdateNow()` lorsque la table en déclare une — cette colonne *est* déjà une version — et d'un hachage stable de la ligne dans le cas contraire. `If-Match: *` affirme uniquement que la ligne existe. Rien n'est écrit lorsque la précondition échoue.

Le formulaire d'enregistrement de l'administration enregistre avec `If-Match` : une sauvegarde effectuée par rapport à une version que quelqu'un a remplacée depuis est refusée, le formulaire l'indique, et la modification reste dans le formulaire, rebasée sur la nouvelle version avec les champs en conflit mis en évidence.

Le tag est comparé au sein de la transaction propre à l'écriture, après le verrouillage de la ligne. Deux écritures portant le même tag ne peuvent pas réussir toutes les deux : la seconde attend que la première soit validée, lit ce qu'elle a écrit et est refusée avec un code `412`.

### Opérations sur les champs

La valeur d'une colonne dans le corps d'un `PATCH` peut être une opération sur la valeur stockée plutôt qu'une valeur brute :

```bash
curl -X PATCH /api/data/posts/p1 -d '{
  "views": { "$inc": 1 },
  "tags":  { "$push": "featured" },
  "meta":  { "$merge": { "seen": true } }
}'
```

| Opérateur | Type de colonne | Devient |
|----------|---------------|---------|
| `$inc` | nombre | `SET col = COALESCE(col, 0) + n` |
| `$push` | tableau | `array_append(col, …)`, ou une concaténation jsonb |
| `$pull` | tableau | `array_remove(col, …)`, ou une ré-agrégation jsonb |
| `$merge` | objet JSON | `col || '…'::jsonb` (une fusion **superficielle**) |

L'intérêt réside dans la lecture que l'appelant n'a plus besoin d'effectuer. Exprimer `views + 1` sous forme de valeur implique de la lire au préalable, et deux requêtes qui lisent chacune `4`, ajoutent un et écrivent `5` finissent à `5` — sans que rien dans aucune réponse n'indique qu'un incrément a été perdu. Compilée dans l'instruction, l'opération arithmétique a lieu sous le verrou de la ligne et ne peut rien perdre.

Exactement un opérateur par champ. Un opérateur sur un type de colonne pour lequel il n'est pas défini, un `$operator` inconnu ou un opérande au format incorrect renvoie un `400` (`INVALID_FIELD_OPERATION`) indiquant le champ concerné — une faute de frappe n'est jamais écrite dans la colonne sous forme de document JSON.

Une colonne d'objet JSON fait exception, car sa valeur *est* un document JSON et peut comporter ses propres clés en `$` — le `$schema` et `$id` d'un schéma JSON, un document exporté depuis une autre base de données. Sur une telle colonne, seul un objet comportant exactement une clé correspondant à l'un des opérateurs ci-dessus est une opération ; tout autre objet est stocké tel qu'envoyé, clés en `$` incluses. Ainsi, `{ "meta": { "$merge": { … } } }` fusionne, et `{ "meta": { "$schema": "https://json-schema.org/draft/2020-12/schema" } }` est stocké. Un opérateur mal orthographié y est donc également stocké ; sur tous les autres types, il reste refusé. Le client hors ligne n'ayant pas de schéma pour distinguer une telle colonne d'une autre, il refuse hors ligne une telle valeur en tant qu'opération de champ ; envoyez-la une fois la connexion rétablie.

Les opérations s'appliquent uniquement aux mises à jour : sur une ligne qui n'existe pas encore, il n'y a rien sur quoi opérer, elles sont donc refusées sur `POST`, sur les créations `/bulk` et sur les upserts.

Une opération est soumise aux règles `.validate()` de la colonne tout comme le serait une valeur. Les éléments ajoutés par push sont évalués selon les règles applicables aux éléments, les clés fusionnées selon les colonnes propres de l'objet, et la valeur *produite* par une opération selon les limites déclarées : `min`, `max`, `moreThan`, `lessThan`, `positive` et `negative` pour un nombre, `minItems` et `maxItems` pour un tableau. Cette dernière vérification est une condition sur le même `UPDATE`, et non une lecture préalable. Sur `stock: col.integer().validate({ min: 0 })`, `{ "stock": { "$inc": -1 } }` réussit tant que le stock est d'au moins 1 et est refusé à 0 avec le `400` (`VALIDATION_CONSTRAINT`) que recevrait `{ "stock": -1 }`, en nommant le champ et la contrainte. Deux décrémentations concurrentes d'un stock de 1 ne peuvent pas réussir toutes les deux, car la seconde est évaluée par rapport à la ligne validée par la première. Un nombre non défini équivaut à `0` et un tableau non défini à un tableau vide. Une opération refusée n'écrit rien, pas même les valeurs simples situées à côté dans le corps. Comme la vérification fait partie de l'instruction, elle s'applique également aux écritures en processus via `corabase.dataAsAdmin`, qui contournent la validation au niveau de la requête.

### Upsert sur une clé naturelle

`POST /api/data/:slug?onConflict=sku` insère la ligne ou met à jour celle qui contient déjà ce SKU, au lieu d'échouer. La route bulk accepte la même cible sous la forme de `onConflict` aux côtés de `upsert: true`, tout comme chaque opération `upsert` d'un lot. Avant 0.43, le paramètre de requête s'écrivait `?on_conflict=` ; un backend lit encore cette graphie quand `onConflict` est absent.

```bash
curl -X POST '/api/data/products?onConflict=sku' \
     -d '{"sku": "LAMP-01", "name": "Desk lamp", "price": 39}'

curl -X POST /api/data/products/bulk -d '{
  "rows": [ … ],
  "upsert": true,
  "onConflict": ["tenant_id", "sku"]
}'
```

La cible doit comporter une garantie d'unicité sur laquelle la base de données peut faire correspondre les enregistrements : la clé primaire (valeur par défaut si aucune n'est spécifiée), une colonne déclarée `.unique()`, ou les colonnes d'un [index](/docs/backend/indexes/) `unique: true`. Tout autre élément renvoie un `400` (`INVALID_CONFLICT_TARGET`) listant les cibles existantes — sinon, Postgres répondrait *there is no unique or exclusion constraint matching the ON CONFLICT specification* depuis l'intérieur d'une transaction qui a déjà commencé à s'exécuter.

Nommer une cible sans `upsert: true` lors d'une écriture bulk renvoie également un `400` : l'ignorer silencieusement transformerait un import rejouable en un import créant des doublons.

Sur une table avec un historique ou des hooks d'enregistrement, un trigger `BEFORE INSERT` de votre main peut s'exécuter deux fois lors d'un upsert d'une ligne déjà présente.

`?onConflict=` est refusé lors d'une création imbriquée (`INVALID_CONFLICT_TARGET`). La ligne correspondante pourrait appartenir à un autre parent, et l'upsert la déplacerait sous celui-ci. Envoyez l'upsert sur la route propre à la table.

Un upsert qui rencontre une ligne stockée constitue une mise à jour de celle-ci. Le serveur lit la ligne désignée par la clé, dans le périmètre de l'appelant et au sein de la transaction d'écriture, puis exécute la mise à jour habituelle : les champs présents dans le corps sont écrits, ceux laissés de côté conservent leurs valeurs enregistrées plutôt que d'être réinitialisés à leur `.default()`, `beforeSave` et `afterSave` reçoivent `status: "existing"` avec les valeurs précédentes, et l'historique enregistre une mise à jour. Une ligne que la lecture ne pouvait pas voir, ou une ligne insérée simultanément, est tout de même interceptée par `ON CONFLICT … DO UPDATE`, qui ne définit que ce que le corps et les hooks ont écrit, ainsi que les horodatages `.onUpdateNow()`. Une clé désignant une ligne située en dehors du périmètre `beforeQuery` de l'appelant renvoie un `404`. Une clé appartenant à une ligne dans la [corbeille](/docs/collections/soft-delete/) renvoie `409 ROW_IN_TRASH` et n'écrit rien : restaurez d'abord la ligne ou purgez-la.

Une ligne qui existait déjà conserve son horodatage `.onCreateNow()` et son créateur `.onCreateUser()`. Un conflit signifie que la création de la ligne appartient au passé, et une réimportation nocturne qui réinitialiserait `createdAt` sur tout ce qu'elle touche fausserait toutes les requêtes du type « nouveautés de la semaine ».

#### Pas sur la table d'authentification

La table d'authentification (déclarée avec `defineAuthTable`) refuse les upserts par tous les moyens d'accès — `?onConflict=`, `/bulk` avec `upsert: true`, une opération `upsert` dans `_batch`, la méthode `upsert()` du SDK et le socket temps réel — avec un code `400` (`INVALID_CONFLICT_TARGET`). Ses lignes représentent les utilisateurs, et en créer un ou en modifier un répond à des règles différentes : une création hache le mot de passe, normalise l'e-mail, exécute `onCreateUser` et envoie l'invitation, tandis qu'une mise à jour ne peut pas rétrograder le dernier administrateur. Un upsert ne sait de quel cas il s'agit qu'au cours de l'écriture, trop tard pour appliquer l'un ou l'autre. Créez les utilisateurs avec un simple `POST` et modifiez-les avec `PATCH`.

### `Prefer: return=minimal`

Par défaut, chaque écriture renvoie la ligne complète, ce qui permet de transmettre ce que le serveur a déterminé — un identifiant incrémentiel, un horodatage `.onCreateNow()`, ou tout ce que `beforeSave` a réécrit. Envoyez `Prefer: return=minimal` lorsque vous n'en avez pas besoin :

```bash
curl -X POST /api/data/events \
     -H "Prefer: return=minimal" \
     -d '{"kind": "page_view"}'
# → 204 No Content, Preference-Applied: return=minimal
```

Une écriture simple renvoie `204`. Une écriture `/bulk` ou `/_batch` renvoie `200` en transmettant les **identifiants** plutôt que les lignes — lors d'une création, l'identifiant est la seule chose que l'appelant ne peut pas calculer, de sorte que l'ignorer obligerait à relire la table à partir d'une clé naturelle pour savoir ce qui vient d'être écrit. Une clé sur une seule colonne est retournée sous forme de scalaire ; une clé composite sous forme d'objet regroupant ses colonnes.

#### Tables auxquelles un appelant peut ajouter sans pouvoir lire

Un formulaire de contact ou une boîte à commentaires permet d'ajouter des lignes, mais pas de les lire :

```typescript
rls: [{ operation: "insert", ownerField: "userId" }]
```

Répondre avec une nouvelle ligne suppose de la lire, et Postgres le refuse à un appelant dont les règles la masquent. La forme par défaut de l'insertion est donc un `403` (`WRITE_DENIED`) qui n'ajoute rien. Envoyez `Prefer: return=minimal` (`returning: false` dans le SDK) et la ligne est ajoutée. Cela fonctionne pour une création simple, pour `/bulk` et pour les créations d'un `/_batch`. La règle d'insertion s'applique toujours : une ligne au nom de quelqu'un d'autre est refusée sous les deux formes.

L'appelant ne reçoit jamais une telle ligne. Une création simple répond `204`, une création en masse les nouvelles clés, et la lecture de la table reste vide. Côté serveur :

- **Les hooks et l'historique reçoivent la ligne telle qu'elle a été insérée** : les valeurs envoyées, complétées par les valeurs par défaut et la clé. Une colonne générée en est absente, et une modification effectuée par un trigger de la base de données n'apparaît pas, car rien ne relit la ligne enregistrée. `afterRead` ne s'exécute pas.
- **Les abonnés temps réel sont prévenus comme d'habitude.** Chacun relit la table selon ses propres règles, si bien que la liste ouverte d'un administrateur affiche la nouvelle ligne.

Un upsert (`?onConflict=`, `upsert: true`) doit lire la ligne qu'il pourrait remplacer ; il reste donc refusé sous les deux formes.

## Lots multi-tables

Chaque opération désigne sa table avec `table` (auparavant `collection`).

`POST /api/data/_batch` effectue des écritures sur plusieurs tables au sein d'une seule transaction, sous le rôle propre de l'appelant, avec la même validation, les mêmes hooks et la même sécurité au niveau des lignes que ceux que la route unitaire de chaque opération appliquerait.

```json
POST /api/data/_batch
{
  "operations": [
    { "op": "create", "table": "orders",
      "values": { "total": 40 }, "ref": "order" },
    { "op": "create", "table": "order_items",
      "values": { "orderId": { "$ref": "order.id" }, "sku": "A-1" } },
    { "op": "update", "table": "stock",
      "id": "A-1", "values": { "count": { "$inc": -1 } } },
    { "op": "delete", "table": "carts", "id": "c-9" }
  ]
}
```

```json
{
  "data": [ { "id": 31, "total": 40 }, { "id": 88, … }, { … }, null ],
  "meta": { "operations": 4 }
}
```

`op` peut valoir `create`, `update`, `upsert` ou `delete`. `update` et `delete` nécessitent un `id` ; `create`, `update` et `upsert` nécessitent `values` ; `upsert` peut spécifier une cible `onConflict` selon les mêmes conditions que ci-dessus. `data` est aligné sur `operations` — la ligne écrite pour un create, update ou upsert, et `null` pour un delete — de sorte qu'un index dans l'un correspond à un index dans l'autre.

### `$ref` : pointer vers une ligne créée par le même lot

Une opération peut se nommer via `ref`, et toute opération ultérieure peut insérer `{ "$ref": "<name>.<field>" }` là où une valeur est attendue — dans `values` à n'importe quelle profondeur, ou comme `id`. Elle se résout par la valeur de ce champ dans la ligne écrite par l'opération nommée.

C'est la raison d'être de ce point de terminaison par rapport à une simple boucle : la clé étrangère d'un enfant ne peut être connue avant l'insertion du parent, de sorte que sans cela, le parent et les enfants devraient faire l'objet de requêtes distinctes — précisément la séquence susceptible d'échouer à mi-chemin. Seules les références **vers l'arrière** sont résolues ; une référence vers l'avant est refusée avant même l'ouverture de la transaction.

### Ce qui est vérifié avant toute écriture

La structure, les tables inconnues, les champs inconnus, les contraintes de valeur, les opérations sur les champs, les cibles de conflit et l'accessibilité des `$ref` sont tous validés avant l'ouverture de la transaction. Un lot s'exécute selon le principe du tout ou rien, et découvrir une coquille à l'opération 40 coûterait autrement l'annulation des 39 écritures précédentes.

Le nombre d'opérations est plafonné à la même limite qu'une écriture bulk (1000 par défaut), étant donné qu'un lot conserve ses verrous pendant toute la durée de la transaction. Les hooks de chaque opération s'exécutent à l'intérieur, les uns après les autres ; un hook lent est donc pénalisant pour chaque ligne pendant que la transaction est ouverte : 100 lignes dont le `beforeSave` attend 50 ms monopolisent une connexion, ainsi que les verrous de chaque ligne écrite jusque-là, pendant 5,3 s. Il en va de même pour une écriture `/bulk`. Voir [Un hook monopolise une connexion](/docs/collections/context-data-api/#a-hook-holds-a-connection). Un pilote incapable de rendre le lot atomique répond `BATCH_UNSUPPORTED` au lieu de se rabattre sur une boucle d'écritures individuelles — ce qui n'offrirait ni l'atomicité ni l'aller-retour unique recherchés avec un lot.

Un `update` ou un `delete` ciblant une ligne inexistante fait échouer l'ensemble du lot avec un code `404`, pour la même raison qu'une écriture partielle est refusée partout ailleurs : un état partiellement appliqué ne permet aucune récupération satisfaisante.
