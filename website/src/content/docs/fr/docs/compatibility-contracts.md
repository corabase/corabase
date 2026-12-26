---
sourceHash: 3755a6df7682eba2
slug: fr/docs/compatibility-contracts
title: Contrats versionnés
description: Les six contrats versionnés entre un projet Corabase, son bundle, le runtime et sa base de données — ce que signifie chaque numéro, comment une incompatibilité échoue et quand il est incrémenté.
---

Les six contrats de [Compatibilité](/docs/compatibility/#the-versioned-contracts), un par
un : ce que signifie chaque numéro, ce qui se passe quand deux côtés ne sont pas d'accord,
et quand il est incrémenté.

## 1 — `corabase` dans `corabase.json`

Une plage semver, interprétée comme le champ `engines` d'un `package.json` : indique
quelles versions de runtime ce projet accepte. Nommé délibérément `corabase` plutôt
que `runtime`, car `runtime` désigne déjà *l'entité qui possède le processus*
(`managed` | `custom`) sur une application. Un manifeste
écrit avant le renommage en Corabase indique `rebase`, qui est toujours lu.

## 2 — `BUNDLE_FORMAT_VERSION` (actuellement 3)

L'agencement sur disque d'un bundle compilé. Un runtime refuse un bundle dont le
format est plus récent que le sien, et lit un format plus ancien lorsque la
disposition le permet, ce qui permet à l'offre managée de basculer un tenant sur
une nouvelle image sans obliger quiconque à recompiler son projet.

- **1** — `mode: "cms" | "baas" | "static"`, `entry.static` sous forme d'un dossier
  unique, `entry.admin` pour une interface d'administration embarquée.
- **2** — `kind: "backend" | "static"`, `entry.static` sous forme de liste, `entry.admin`
  supprimé.
- **3** (0.31) — le schéma est `entry.tables`, le `backend/schema` compilé, aux
  côtés de `entry.resources`, `entry.storage` et `entry.hooks` ; `entry.config`,
  `entry.collections` et `entry.usersCollection` ont disparu. **Les formats 1 et 2
  sont refusés, et non mis à niveau** : ils transportent `config/collections`, qu'un
  runtime lisant `backend/schema` ne sait pas interpréter, et en démarrer un
  entraînerait une introspection de la base de données servant une API différente.
  Le refus mentionne `cora migrate collections-to-tables` ; migrez le code source
  et recompilez. C'était la seule rupture de rétrocompatibilité, opérée conjointement
  avec la montée de version du contrat de runtime ci-dessous.

**Incrémentez-le lorsque** l'agencement change de telle sorte qu'un runtime plus
ancien interpréterait incorrectement un bundle plus récent. Cette incrémentation
est ce qui transforme un « démarre et ne sert rien » en un refus net de démarrage.

## 3 — `RUNTIME_CONTRACT_VERSION` (actuellement 1)

La version majeure du contrat bundle↔runtime. Distincte de la version du paquet
`@corabase/server`, qui peut publier de nombreuses versions mineures et correctifs
pendant que celle-ci reste inchangée.

**Elle reste à 1 et n'est jamais incrémentée.** Le contrat 1 est la promesse que
chaque image runtime exécute chaque bundle déjà déployé dessus. Quand une modification
du framework casserait un ancien bundle sur une image plus récente, l'image s'adapte au
bundle qu'elle charge (elle lit les versions propres au bundle et se comporte en
conséquence) ; elle ne refuse jamais un bundle compilé pour le contrat 1 et ne le fait
jamais tourner en boucle de plantages. Une modification qu'un ancien bundle ne peut pas
supporter est repensée jusqu'à ce qu'il le puisse, ou relève de
`BUNDLE_FORMAT_VERSION` s'il s'agit d'un changement d'agencement, jamais de ce numéro.

Son histoire explique les deux numéros qu'un runtime reconnaît encore. La 0.31 est
passée au contrat 2 avec le format de bundle 3, quand le modèle de schéma a changé et
que le bundle de chaque tenant a été recompilé à partir des sources migrées. La 0.40.0
a appelé 3 le premier contrat de Corabase, quand le côté base de données est passé à
`cora`. La 0.41.0 a fait recommencer la numérotation de Corabase à 1 pour ce même
contrat : un bundle qui indique 3 est donc lu comme 1. Un bundle du contrat 2 a été
compilé avant la 0.40, contre un côté base de données encore nommé `rebase`, et c'est
le seul bundle refusé : le message invite son propriétaire à le reconstruire avec
`cora build`.

## 4 — `AUTH_SCHEMA_VERSION` (actuellement 3)

Gravé dans `cora.schema_meta` et comparé au démarrage. Un runtime **refuse de démarrer** sur une base de données migrée par une version plus récente du framework, plutôt que d'opérer sur une structure qu'il ne comprend pas — lors d'un déploiement progressif (rolling deploy), c'est la différence entre la moitié du parc qui renvoie des erreurs et la moitié du parc qui corrompt des données. Un runtime déjà en marche quand un plus récent migre la base continue de servir : `/health` reste à 200 et indique `notices: ["auth_schema_newer"]`. Deux autres avis nomment l'état de la base de données elle-même : `database_read_only` et `database_disk_full`.

La migration vers une version plus récente est automatique :
`ensureAuthTablesExist` met à niveau une base de données plus ancienne. Notez que ce
bloc de migration est délibérément enveloppé dans un `try/catch` et consigne des logs
au lieu de lever une exception — un démarrage en mode dégradé vaut mieux qu'une boucle
infinie de crashs — par conséquent, **« il a démarré » ne prouve rien**. Chaque
assertion dans la suite de tests de mise à niveau vérifie le catalogue ou les données.

**Incrémentez-le lorsqu'une** migration ne doit en aucun cas être ignorée par un
runtime plus ancien. Ne l'incrémentez pas pour une colonne additive et rétrocompatible ;
un cas pratique illustrant cet arbitrage est disponible dans
`packages/server-postgres/src/auth/ensure-tables.ts`.

## 5 — `manifest.schemaVersion`

Un hachage des descripteurs de tables compilés (`v2:…` depuis la 0.31), inscrit
dans le manifeste du bundle et renvoyé par un SDK généré dans l'en-tête
`x-corabase-schema` (`SCHEMA_VERSION_HEADER`). Il existe pour permettre à la plateforme
d'indiquer « cette application a été compilée avec un schéma plus ancien » au lieu
d'échouer mystérieusement dès la première requête.

`cora generate-sdk` écrit cette valeur dans `schema.meta.ts` ; passez-la au
client pour qu'il la transmette :

```typescript
import { SCHEMA_VERSION } from "./generated/sdk/schema.meta";

const corabase = createCorabaseClient<Database>({
    baseUrl: "http://localhost:3001",
    tables: tablesDictionary,
    schemaVersion: SCHEMA_VERSION,
});
```

Le backend lit cet en-tête sur chaque requête de données. Un écart de version ne
refuse jamais un appel — un SDK en retard d'un schéma reste généralement compatible,
et déployer le backend avant le frontend est l'ordre de déploiement classique — mais
lorsqu'une requête échoue avec une erreur 400 ou 404, l'erreur porte cet écart
comme cause :

```json
{
  "error": {
    "code": "BAD_REQUEST",
    "message": "Unknown field \"authorName\" on table \"posts\"",
    "cause": {
      "code": "CLIENT_SCHEMA_STALE",
      "clientSchema": "v2:0e1c…",
      "serverSchema": "v2:9ab4…",
      "message": "This client was generated against schema v2:0e1c…; this backend serves v2:9ab4…"
    }
  }
}
```

Ainsi, une colonne renommée se signale par « votre SDK est obsolète, régénérez-le »
plutôt que par un champ dont vos propres types affirment l'existence. Une requête
qui réussit n'en est jamais informée.
`CLIENT_SCHEMA_STALE` est envoyé à un SDK 0.43 ou ultérieur ; un appelant plus ancien lit la même cause sous le nom `SCHEMA_DRIFT`, comme avant (voir ci-dessous).

Cela ne couvre **que les tables** — leurs descripteurs compilés, dans lesquels un
hook se résume à un drapeau de présence. Le code d'un hook ou la modification d'une
fonction ne modifie pas le contrat du client et ne doit pas invalider tous les SDK
générés. Comme la version 0.31 a déplacé le hachage des collections vers les
descripteurs, chaque base de données marquée `v1:` signale ce changement une fois,
avec la réactualisation de l'empreinte (démarrage du propriétaire du schéma, ou
`cora db push`), et chaque SDK généré apparaît comme obsolète une fois.

### Qui appelle

Trois signaux d'identification supplémentaires, dont aucun ne bloque quoi que ce
soit à lui seul :

- **`GET /api/meta/schema-version`** ne nécessite pas d'authentification et renvoie
  le `schemaVersion` du projet *ainsi que* son `runtime` (`version` et `contract`).
  Un job de CI comparant son SDK généré avec un projet en production n'a pas besoin
  d'identifiants, tout comme un client souhaitant savoir à quel runtime il s'adresse.
- **`x-corabase-client: js/<version>`** accompagne chaque requête envoyée par
  `@corabase/client`, et figure en tant que `client` dans la trame `AUTHENTICATE` du
  socket temps réel. Le serveur ne refuse rien à cause de lui. C'est
  ce qui permet à un serveur de savoir quels SDK l'appellent encore avant qu'une forme
  réseau ne change ; une requête qui ne le porte pas vient d'un SDK antérieur à la 0.43
  ou d'autre chose.

  Il décide aussi de la forme d'une réponse là où une forme a changé pour 1.0. Un frontend déployé garde le SDK avec lequel il a été compilé pendant que le runtime sous lui est mis à jour : un serveur ne répond donc une forme modifiée qu'à un SDK qui la lit, `js/<version>` supérieur ou égal à `0.43.0-0` (`NEW_WIRE_SHAPES_SINCE` dans `@corabase/server` ; toute préversion 0.43 et toute release candidate 1.0 comptent). Tous les autres, y compris un appelant sans l'en-tête, reçoivent pendant toute la 1.x les réponses d'avant 0.43. Voici ce que cela couvre :

  | | Un SDK 0.43 ou ultérieur | Tous les autres |
  | --- | --- | --- |
  | Base en retard sur le code (`42P01`, `42703`) | `DATABASE_SCHEMA_STALE` | `SCHEMA_DRIFT` |
  | Un `x-corabase-schema` périmé, en `cause.code` | `CLIENT_SCHEMA_STALE` | `SCHEMA_DRIFT` |
  | `GET /api/storage/list` | `{ data: { prefixes, items }, meta: { limit, hasMore, nextCursor? } }` | `{ data: { prefixes, items, nextPageToken? } }` |
  | `GET /api/storage/metadata/` sans objet | enveloppe `404`, `NOT_FOUND` | `404 { data: null, fileNotFound: true }` |
  | `DELETE /api/storage/file/` sans fichier | enveloppe `400`, `BAD_REQUEST` | `200 { message: "No file to delete" }` |
  | Trame de socket `error` | `payload.error` vaut `{ message, code }` ; champs de routage en tête seulement | `payload.error` est une simple chaîne quand il n'y a pas de code, répétée en `error` en tête ; `channel` aussi dans `payload` |
  | Trame de socket `ERROR` sur un canal | `channel` en tête seulement | `channel` en tête et dans `payload` |

  Le socket décide d'après le `client` de la trame `AUTHENTICATE` ; un socket non connecté reçoit les réponses d'avant 0.43. Les noms de requête ne sont pas conditionnés : un serveur lit la graphie 1.0 et la précédente (`limit` et `maxResults`, `after` et `pageToken` pour un listage de stockage ; `vectorSearch` et `vector_search`, `vectorDistance` et `vector_distance`, `vectorThreshold` et `vector_threshold`, `onConflict` et `on_conflict` pour l'API de données). L'enveloppe et la trame d'erreur du socket sont publiées sous forme de JSON Schemas : `https://corabase.dev/schemas/error-envelope.json` et `https://corabase.dev/schemas/socket-error-frame.json`.
- **`User-Agent: corabase-cli/<version>`** accompagne chaque requête `cora cloud`.
  Le format réseau du plan de contrôle évolue plus vite que ce qui est publié sur
  npm, il doit donc pouvoir répondre `CLI_TOO_OLD` avec la version minimale requise
  à un client trop ancien — ce qu'il ne peut faire que pour un appelant qui
  déclare son identité.

## 6 — Identifiants dérivés de base de données

Chaque nom que ce framework détermine par lui-même plutôt que par configuration
explicite : une colonne de clé étrangère, une contrainte de clé étrangère, une
table de jonction et ses deux colonnes de clés, un type enum, un nom de politique,
la colonne en `snake_case` issue d'une clé de colonne en `camelCase`. Depuis la 0.31,
les tables sont déclarées avec `defineTable`, qui dérive exactement les mêmes noms
que ceux qu'une collection dérivait pour un schéma équivalent ; `cora migrate collections-to-tables` le prouve pour chaque projet en comparant le SQL généré
octet par octet.

> **Un identifiant dérivé est figé dès l'instant où une version l'émet.**

Pas « figé jusqu'à la prochaine majeure » — figé définitivement. La logique diffère
des cinq autres contrats et est plus contraignante. Les autres sont versionnés,
donc une incompatibilité peut être *détectée* et refusée. Pas celui-ci : le nom est
écrit dans la base de données d'un client le jour de son déploiement, et il n'y a
aucun marquage de version sur une colonne. Chaque base de données provisionnée par
chaque version jamais publiée conserve les noms qu'elle a dérivés, et aucun code
dans ce dépôt ne peut aller renommer l'ensemble de ces colonnes.

La version 0.13 en est un exemple concret. `generateForeignKeyName` a appris à
singulariser correctement les noms — `categorie_id` → `category_id`, `addres_id` →
`address_id` — ce qui constitue indiscutablement une meilleure dérivation, mais
a brisé toutes les bases de données existantes qui contenaient un pluriel irrégulier.
Le mécanisme d'initialisation au démarrage a migré la colonne, préservant ainsi
les données ; en revanche, le fichier `schema.generated.ts` versionné dans le projet
ne l'a pas été, et le démarrage a échoué sur une colonne qui existait pourtant. Trois
commits, un nouveau test d'intégration et une entrée permanente dans les notes de
mise à niveau, tout cela en échange d'un nom de colonne plus élégant que personne
n'avait demandé.

**Si une dérivation est véritablement erronée**, elle est modifiée uniquement
pour les tables créées *ultérieurement*, via une stratégie de nommage consignée
dans le projet — jamais rétroactivement, et jamais comme effet secondaire de
l'amélioration de la fonction sous-jacente.

**La seule dérogation légitime** est une modification qui aligne le code sur un
nom que la base de données *possède déjà*. L'exemple concret est la troncature des
identifiants : Postgres tronque silencieusement les identifiants à 63 octets, de sorte
qu'un nom de contrainte dérivé plus long n'a jamais été le nom présent dans le
catalogue — la dérivation décrivait un objet qui n'existait pas sous cette orthographe,
et le processus d'initialisation réémettait `ADD CONSTRAINT` à chaque démarrage
parce que sa comparaison ne pouvait jamais concorder. Tronquer à la construction
modifie ce que ce dépôt *dérive*, sans rien changer à ce qu'une base de données
déployée *contient*. C'est le test à appliquer : non pas « le nouveau nom est-il
meilleur », mais « une base de données existante doit-elle être modifiée ».

L'autre cas où un nom peut changer concerne un ensemble de noms qui ne pourraient
jamais coexister. Une règle couvrant plusieurs opérations sur une table de 42 octets
ou plus dérivait `<table>_default_admin_write_insert`, `_update` et `_delete`, et
tous trois étaient tronqués aux mêmes 63 octets. Postgres n'enregistrait qu'une seule
politique, DELETE, et refusait chaque INSERT et UPDATE administrateur. C'est
uniquement lorsque les noms d'une règle entrent ainsi en collision qu'ils sont
dérivés avec le suffixe en priorité, sous la forme `<head>_<hash8>_<op>`. Chaque nom
fonctionnel aujourd'hui conserve son orthographe. Le prochain démarrage ou push
supprime la politique tronquée unique et crée une politique pour chaque opération.

Deux noms de ce genre sont dans chaque base qui a des colonnes de recherche : `rebase_search_text` et `rebase_search_unaccent`, des fonctions de `public` qu'appellent les expressions mêmes des colonnes. Elles gardent ces noms.

La seule opération toujours sûre consiste à *reconnaître* un ancien nom afin de le
migrer : `legacyForeignKeyName` existe pour être détecté, jamais pour être généré,
et la référence fige également ces détections. En abandonner une annule silencieusement
la migration de chaque base de données portant encore cette orthographe.

**La barrière de contrôle.** `tooling/scripts/derived-names.mts` soumet un jeu d'essai
de cas complexes de nommage — pluriels irréguliers, terminaison en `ss`, acronymes,
jonction depuis un slug au pluriel, surcharges explicites, slug suffisamment long
pour être tronqué — aux deux générateurs de DDL de schéma, et produit chaque
identifiant nommé par l'un ou l'autre :

```bash
pnpm check:derived-names
```

Une ligne modifiée ou supprimée échoue en tant que rupture de contrat, en affichant
l'ancienne et la nouvelle orthographe côte à côte. Un changement purement additif
échoue également, mais avec un message demandant de « régénérer » — afin que la
référence de base ne dérive sous les pieds de personne.

Cela garantit également que `cora db push` et l'initialisation au boot du runtime
managé dérivent exactement les *mêmes* noms, ce qui constitue un second contrat
dissimulé dans le premier : ils compilent les mêmes tables via du code différent,
et un projet poussé une fois puis démarré plus tard ne doit pas se retrouver avec
deux schémas distincts.

## Voir aussi

- [Compatibilité](/docs/compatibility/) — ce que promet la 1.0, et ce qui n'est pas figé
- [Barrières de compatibilité](/docs/compatibility-gates/) — les tests qui tiennent ces contrats
- [Runtime et Bundles](/docs/architecture/runtime-and-bundles/) — comment un bundle et un runtime se rencontrent
