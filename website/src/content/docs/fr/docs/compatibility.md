---
sourceHash: 949cde2490653c77
slug: fr/docs/compatibility
title: Compatibilité
description: Ce que Corabase garantit d'une version à l'autre et ce qu'il ne garantit pas — les six contrats versionnés, la façon dont chacun échoue et ce qui peut encore changer dans une version mineure.
---

Ce que Corabase garantit d'une version à l'autre, et ce qu'il ne garantit pas.

C'est le document à lire avant de modifier quoi que ce soit dont dépend déjà un
projet déployé ou un tenant Corabase Cloud en production. C'est également la réponse
honnête à la question : « si je développe sur Corabase aujourd'hui, qu'est-ce qui
risque de casser sous mes pieds plus tard ? »

## Ce que « bêta » signifie ici

Corabase est en bêta publique. La plupart des projets emploient ce terme pour signifier
que « tout peut casser », ce qui ne donne au lecteur aucune visibilité pour planifier
quoi que ce soit. Voici donc la limite réelle fixée par ce projet :

> **L'API sur laquelle vous écrivez du code peut changer lors d'une version mineure,
> avec une entrée dans le journal des modifications (changelog). Vos données ne
> peuvent pas se corrompre silencieusement.**

La première partie correspond au comportement ordinaire d'une version `0.x` et est
décrite ci-dessous. La seconde partie est celle qui mérite d'être examinée, car il
s'agit d'une affirmation sur des mécanismes plutôt que sur des intentions : les
contrats versionnés de la section suivante sont chacun gravés dans un artefact ou
une base de données, chacun est vérifié au démarrage ou à la réception, et chacun
**échoue de manière explicite et spécifique** plutôt que de se dégrader en silence.
Un push de schéma qui supprimerait une colonne est refusé par une barrière de
sécurité destructive (`packages/server-postgres/test/e2e/db-push-safety.test.ts`),
et le chemin de mise à niveau lui-même fait l'objet d'un test : `upgrade-e2e.test.ts`
restaure les bases de données telles que les anciennes versions les ont laissées,
exécute le chemin de migration actuel sur chacune d'elles et vérifie que les lignes
survivent — pas simplement que le démarrage s'est bien déroulé.

Ce que signifie réellement le statut bêta : des fonctionnalités manquent encore,
certains sous-systèmes sont plus récents que d'autres, et la manifestation d'une
imperfection se traduit par une absence ou une maladresse ergonomique, pas par une
corruption silencieuse de données. La maturité de chaque sous-système est publiée
et datée plutôt que laissée à découvrir — le tableau ci-dessous en est la publication.

## Maturité par sous-système

**Dernière révision le 15 décembre 2026, pour la version 0.42.0.** À relire à chaque
version mineure ; une évaluation qui n'a pas bougé depuis trois versions est soit
stabilisée, soit oubliée, et cette note est là pour s'assurer que la différence soit vérifiée.

Les trois niveaux d'évaluation signifient :

- **Stable** — la forme est fixée et couverte par un test de validation en CI.
  Elle peut encore s'enrichir de fonctionnalités ; elle ne subira pas de refonte
  au cours de la branche 0.x, et toute modification qui entraînerait une rupture
  sera annoncée dans le changelog.
- **Bêta** — fonctionne et est utilisé en production, mais comporte des aspects
  connus pour être perfectibles : une limite atteignable, un cas particulier maladroit,
  une décision de conception non encore tranchée. Ces aspérités sont explicitées
  dans les notes, car le mot « bêta » seul ne donne aucune information exploitable.
- **Expérimental** — livré pour pouvoir être utilisé et faire l'objet de retours.
  Attendez-vous à explorer des zones que personne n'a encore touchées.

| Sous-système | Évaluation | Sur quoi repose l'évaluation |
|---|---|---|
| API REST + SDK généré | Stable | Les routes, les noms de requête, les en-têtes et les cookies ont une référence (`contracts/surfaces/http.txt` et `wire.txt` ; une suppression fait échouer la CI ; voir [Les barrières qui protègent ces contrats](/docs/compatibility-gates/)) ; `client-sdk-e2e` pilote inscription → connexion → lectures sous RLS → rafraîchissement → stockage → temps réel de bout en bout |
| Auth — email/mot de passe, OAuth, OIDC, lien magique, code à usage unique | Stable | Douze fournisseurs OAuth intégrés. Le schéma d'authentification est un contrat versionné, gravé et vérifié au démarrage |
| Auth — MFA (TOTP) | Bêta | L'enrôlement, la vérification et la récupération fonctionnent et sont testés. La rotation de clé est implémentée pour la clé de chiffrement, et un administrateur réinitialise le facteur d'un utilisateur bloqué depuis les actions utilisateur de Studio (`DELETE /api/admin/users/:uid/mfa`) |
| Sécurité au niveau des lignes (RLS) | Stable | La clé de voûte du produit. `pnpm rls:check` audite une base de données active selon quinze vérifications, et la suite e2e RLS s'exécute à chaque push |
| Stockage | Stable | Local, S3 et GCS. Refus par défaut en production depuis la 0.17.0, et le scaffold fournit un hook d'autorisation |
| Temps réel | **Bêta** | Chaque trame est une lecture sous la portée RLS propre à son abonné. Les sockets d'un même utilisateur sur une même liste partagent cette lecture, et une liste filtrée sur une colonne de la ligne (`where owner == me`) n'est sollicitée que lorsqu'une écriture peut l'atteindre : 5 000 utilisateurs observant chacun leurs propres lignes coûtent **une** lecture par écriture, avec un délai de livraison de ~305 ms (mesuré, `tooling/scripts/bench-realtime-fanout.mts`). La limite concerne une liste filtrée uniquement par la RLS : une lecture par utilisateur distinct par écriture, de sorte que 5 000 utilisateurs sur la même liste non filtrée représentent 5 000 lectures et ~2,6 s pour terminer la diffusion (fan-out). Comportement correct à toute échelle ; filtrez sur la colonne lue par la politique pour rester à une seule lecture. Une liste dont la lecture échoue est relue jusqu'à ce qu'elle réponde, et les listes, les canaux et la présence se rétablissent d'eux-mêmes après un redémarrage de la base de données ou d'un serveur |
| Recherche vectorielle (pgvector) | Bêta | Chaque colonne vectorielle reçoit par défaut un index HNSW pour la distance cosinus, configurable par colonne via `col.vector({ dimensions, index })` (méthode, distances, paramètres de construction) ou désactivable, ce qui laisse un scan exact. pgvector ne peut pas indexer une colonne de plus de 2 000 dimensions, celles-ci restent donc non indexées et font l'objet d'un scan |
| Synchronisation hors ligne | Bêta | Les écritures en file portent des clés d'idempotence respectées par le serveur, et attendent à travers les pannes, les rechargements et une connexion expirée. Les tests du client jouent des suites aléatoires d'onglets, de pannes et de changements de compte contre un modèle où aucune écriture ne doit être perdue, doublée ou envoyée au nom de quelqu'un d'autre. En cas de conflit, le dernier écrivain l'emporte (last-write-wins) champ par champ, sauf si l'application passe `onConflict` |
| Historique des entités | Stable | Basé sur des instantanés (snapshots), validé par sa propre suite de tests. Un appelant voit les entrées de la ligne stockée maintenant, et non celles d'une ligne antérieure de même clé |
| Fonctions et crons | Stable | Le point d'entrée portable (`@corabase/server/functions`) est un contrat versionné disposant de sa propre section de surface d'API |
| Serveur MCP + compétences d'agent | Bêta | `@corabase/mcp` s'exécute via stdio : cinquante-trois outils, authentification par bearer token par projet, les outils destructifs refusent les cibles non locales sauf consentement explicite. Depuis la version 0.21, le serveur peut également monter un endpoint distant `/mcp` — OAuth 2.1, dix-sept outils de données (les quatre destinés aux applications sauvegardées étant expérimentaux), chaque appel s'exécutant sous la RLS propre à la personne connectée — désactivé sauf si `CORABASE_MCP_ENABLED=true`, et réservé à Postgres |
| Studio (SQL, schéma, RLS, explorateur d'API) | Bêta | Utilisé quotidiennement sur de vrais projets. La gestion des branches est présente dans le paquet open source et délibérément non exposée dans Corabase Cloud, car le basculement d'un déploiement actif sur une branche n'est pas encore pris en charge |
| CMS + panneau d'administration | Bêta | Complet pour le CRUD, les relations, les champs de stockage et les rôles. **La table de données n'a pas de sémantique de grille** — pas de `role`, pas de `aria-rowindex`, `tabIndex` supprimé — les utilisateurs au clavier et avec lecteur d'écran ne peuvent donc pas manipuler la vue principale. Pas de brouillons, pas de contenu par région linguistique (locale), pas de texte enrichi par blocs |
| Base de données de développement gérée PGlite | Bêta | `cora dev` sans configuration et sans Docker. Une seule session à la fois, les requêtes sont donc sérialisées et la concurrence ne peut pas être reproduite dessus ; les commandes basées sur Atlas (`db push`, `generate`, `migrate`) planifient leurs opérations sur une seconde instance PGlite éphémère lancée pour l'occasion ; `db branch` n'y fonctionne pas et l'indique clairement |
| Chart Helm | Bêta | Rendu de la topologie à processus séparés et publication dans le registre OCI à chaque version. La valeur par défaut reste un conteneur unique |
| `@corabase/firebase` | Expérimental | Firestore comme source lue directement par le panneau d'administration, aux côtés des tables du backend : `defineFirestoreCollection` dans `frontend/src/cms`, passé en tant que `externalCollections`. Pas de RLS, pas d'interface SQL ; les fonctionnalités Postgres ne sont pas transposées. Le pilote Firestore ignore les groupes de filtres `or(...)`/`and(...)`, une requête en utilisant un lira donc chaque ligne autorisée par ses filtres simples |
| Corabase Cloud | **Bêta** | En ligne, exécutant de vrais tenants, ouvert par vagues. Pas d'accès en libre-service |

Deux éléments ci-dessus représentent le coût de transparence lié à la publication
de ce tableau : la diffusion temps réel (fan-out) pour les listes restreintes
uniquement par la RLS et l'accessibilité de la table de données sont des limites
actuelles, pas des éléments de feuille de route, et toutes deux sont mentionnées
ici plutôt que laissées à la découverte de l'utilisateur.

Ce tableau présente ce qui existe aujourd'hui. Ce qui n'existe pas encore figure
sur la [roadmap](https://corabase.dev/roadmap), à raison d'une entrée par issue GitHub,
avec le sous-ensemble requis pour la version 1.0 identifié.

## La promesse de la 0.x

Corabase est en `0.x`. Cette section est rédigée pour s'appliquer à chaque version 0.x
plutôt qu'à une seule en particulier, afin de ne pas devenir obsolète à chaque cycle.
**Les changements cassants sur l'API TypeScript écrite par l'utilisateur sont
toujours autorisés dans une version mineure**, et le changelog est l'endroit où ils
sont annoncés. Ce qui n'est *pas* autorisé à casser silencieusement est l'ensemble
des contrats versionnés ci-dessous : chacun est gravé dans un artefact ou une base
de données, chacun est vérifié au démarrage ou à la réception, et chacun échoue de
**manière explicite et spécifique** plutôt que de se dégrader silencieusement.

Cette distinction constitue l'intégralité de la promesse. Un export renommé vous
coûte une erreur de compilation et cinq minutes. Un bundle qui démarre sur un
mauvais runtime et sert des données subtilement erronées vous coûte un incident,
et les contrats existent pour que cette seconde catégorie ne puisse jamais se
produire en silence.

Corabase Cloud utilise exactement ces contrats et rien d'autre. Tout ce qui n'est pas
listé ici est un détail d'implémentation dont la plateforme ne dépend pas.

### Badges de version et canaries

La documentation étant publiée depuis `main`, une page peut décrire une fonctionnalité
qu'aucune version stable ne possède encore. Un badge *Since* indique la première
version stable qui l'intègre, et le texte adjacent précise le comportement de la
version précédente.

Une version canary est une compilation de `main` numérotée selon la version vers
laquelle elle se dirige : `0.25.0-canary.g<commit>` correspond à `main` à ce commit,
après la 0.24.0 et avant la 0.25.0, et `cora upgrade --to canary` installe la plus
récente. Elle intègre tout ce qui a atteint `main` au moment de sa compilation ; un
badge mentionnant sa version s'applique donc à vous, et la note sur la version
précédente décrit la version stable dont vous provenez.

## Ce que promet la 1.0

À partir de la 1.0, l'API écrite par l'utilisateur ne change plus dans les versions
mineures. Cette section dit quelle partie : quelques centaines de noms et de formes
réseau, proches de ce qu'utilisent déjà nos propres applications, les exemples, la
documentation et les compétences pour agents. Tout le reste est déclaré expérimental
ou interne avant la 1.0, afin que personne ne s'appuie dessus par accident. Tant que
la 1.0 n'est pas sortie, [la promesse de la 0.x](#la-promesse-de-la-0x) ci-dessus
reste valable.

### Paquet par paquet

Le script de release versionne tous les paquets ensemble : chaque paquet passe donc
en 1.0.0. Le numéro de version est commun ; la promesse ne l'est pas.

| Paquet | Promesse de la 1.0 |
|---|---|
| `@corabase/server` | **Figé** : les noms sélectionnés ci-dessous, à la racine, dans `/functions` et `/schema` |
| `@corabase/server-postgres` | **Figé** : les noms sélectionnés ci-dessous. `@corabase/server-postgres/supabase`, qu'exécute la migration depuis Supabase du CLI, est **interne** |
| `@corabase/client` | **Figé**, sauf le SDK du plan d'administration (utilisateurs, clés, sauvegardes, schéma, cron), qui est **expérimental** |
| `@corabase/app` (avec `/vitePlugin`) | **Figé** : les noms sélectionnés ci-dessous |
| `@corabase/cms` | **Figé** : les noms sélectionnés ci-dessous |
| `@corabase/ui` | **Figé** : environ 45 composants par nom et props, `cls`, `ErrorBoundary`, `Icon` et les noms de rôle des tokens dans `theme.css` |
| `@corabase/studio` | **Figé** : `CorabaseStudio` et sa configuration |
| `@corabase/rls-check` | **Figé** : les options du binaire, ses codes de sortie et un résultat JSON versionné |
| `@corabase/cli` | **Figé** : les commandes et les options documentées listées ci-dessous. `cora cloud` est **expérimental**. Les exports JavaScript du paquet sont **internes** |
| `@corabase/firebase` | **Expérimental** |
| `@corabase/plugin-ai`, `@corabase/plugin-insights`, `@corabase/plugin-review` | **Expérimental** |
| `@corabase/mcp` | **Interne** en tant qu'API JavaScript ; ses outils sont hors de la promesse |
| `@corabase/types`, `@corabase/cms-types`, `@corabase/common`, `@corabase/utils`, `@corabase/codegen`, `@corabase/inference`, `@corabase/forms` | **Interne** : aucune promesse au niveau des imports. Importez ce dont vous avez besoin depuis les paquets figés, qui le réexportent |
| `@corabase/server/esm-resolve-cache`, `@corabase/app/debug`, `@corabase/cms/editor`, `/collection_editor_ui` et `/mcp-view` | **Interne** : points d'entrée utilisés par notre propre image runtime, Studio et les applications enregistrées |

Les trois significations :

- **Figé** : un nom ou une forme listé ici n'est ni supprimé, ni renommé, ni modifié
  dans son sens avant la 2.0. De nouveaux noms peuvent être ajoutés dans n'importe
  quelle version mineure.
- **Expérimental** : publié et utilisable, et peut changer dans une version mineure
  avec une entrée dans le changelog.
- **Interne** : partagé entre nos propres paquets. N'importe quelle version peut le
  modifier. `@corabase/types`, `common` et `utils` sont internes pour vous, mais
  l'image runtime les substitue sous chaque application déployée ; nous continuons
  donc à verrouiller leurs exports (`check:api-surface`) : une suppression à cet
  endroit casserait un bundle déployé au démarrage.

### Hono et zod font partie du contrat

`defineFunction` reçoit et renvoie une application `Hono<HonoEnv>`, et la racine
réexporte le `z` de zod. Corabase n'encapsule aucune des deux bibliothèques : ce sont
des **contrats épinglés**. La version majeure de Hono et de zod avec laquelle la 1.0
est livrée fait partie de la promesse de la 1.x, et faire passer l'une ou l'autre à
une nouvelle version majeure est une version majeure de Corabase. Les tables
d'authentification drizzle sont internes.

### Les noms figés

**Ce que la colonne des éléments figés ne nomme pas est en dehors de la promesse.** La dernière colonne nomme ce qu'un lecteur pourrait croire figé et qui ne l'est pas. La liste n'est pas complète. Ce qui est en dehors fonctionne et est documenté là où il doit servir, et peut changer dans une version mineure, avec une entrée dans le changelog.

| Surface | Figé | Hors de la promesse |
|---|---|---|
| Schéma (`@corabase/server/schema`) | `defineTable`, `defineAuthTable`, `defineView`, `defineRpc`, `col.*` et ses builders, `json.*`, `rel.*`, `pgEnum`, `sql`, `policy.*`, les hooks de table, `.transform()`, `InferRow`, `InferInsert`, `InferUpdate`, `database`, `bucket`, `queue`, `topic`, `StorageAuthorize`, `composeTableHooks` | Les constantes de marque, les réécritures `LEGACY_*` |
| Fonctions (`@corabase/server/functions`) | `defineFunction`, `defineCron`, `corabase`, `logger`, les helpers d'authentification `get*`, `has*`, `is*` et `require*`, `getSql`, `getSignal`, `rateLimit`, `getEnv`, `requireEnv`, `waitUntil`, `ApiError` | Les détails internes de `HonoEnv` |
| Racine du serveur (`@corabase/server`) | `initializeCorabaseBackend`, `createCorabaseBackend`, `CorabaseBackendOptions`, `loadEnv`, les fabriques de fournisseurs OAuth, `createCustomAuthAdapter`, les contrôleurs de stockage, `createEmailService`, l'API des jobs, les types des outils MCP | Le contrat du driver (déplacé vers `@corabase/server/driver`), les helpers de test (déplacés vers `@corabase/server/testing`), le code de bundle, de démarrage, de pod, de métriques et de sondes |
| Postgres (`@corabase/server-postgres`) | `createPostgresAdapter`, `createPostgresDatabaseConnection`, `openCorabase`, `postgresDriverConfigFromEnv` | Les helpers du CLI, les tables d'authentification drizzle, les détails internes du CDC et du branching |
| HTTP | Routes d'authentification ; routes de données (list, query, count, `aggregate`, get avec `ETag`, create, update avec `If-Match`, delete, bulk, batch, nested, le `refresh` d'une vue) ; routes de stockage ; fonctions et RPC ; trames temps réel ; `/health`, `/livez`, JWKS ; l'enveloppe d'erreur REST et `{data, meta}` | Les routes marquées ainsi dans [Les routes HTTP, chemin par chemin](#les-routes-http-chemin-par-chemin) ; les trames de socket de Studio ; le texte de tout `message` |
| Livraisons de webhooks | Les en-têtes `X-Webhook-Id`, `X-Webhook-Event`, `X-Webhook-Delivery`, `X-Webhook-Attempt` et `X-Webhook-Signature` (`sha256=` et le HMAC-SHA256 hexadécimal du corps brut); dans le corps, `type`, `table`, `record`, `old_record`, `schema` et `timestamp` | Combien de fois une livraison est tentée, et quand |
| SDK client (`@corabase/client`) | `createCorabaseClient` et ses options, le CRUD des tables et le query builder, `listen` et `observe`, le cœur de l'authentification (`signUp`, `signInWithEmail`, `signInWithOAuth`, `signOut`, la session), le stockage, `functions.invoke`, `rpc`, `batch`, `realtime.channel`, la configuration hors ligne et le `database.types.ts` généré | Le plan d'administration (utilisateurs, clés, sauvegardes, schéma, cron), les helpers Apple JS, `@corabase/codegen` et les [membres marqués ainsi dans les types](#membres-hors-de-la-promesse) |
| Admin (`@corabase/app`, `@corabase/cms`) | `Corabase`, `CorabaseAuth`, `CorabaseCMS`, `CorabaseShell`, `customizeTable` et ses types d'options, les hooks de lignes (`useRows`, `useRow`, `useRowWrites`, `useRowCount`, `useAggregate`), `CollectionPanel`, les composants de formulaire et de détail d'enregistrement, les actions intégrées, un seul mécanisme de slots, un seul `FieldProps`, `CorabasePlugin`, les cinq fonctions du plugin Vite | Les objets de contexte (utilisez les hooks `use*`), `cms-types` en tant que paquet, `forms`, `app/debug`, les applications enregistrées |
| Kit UI (`@corabase/ui`) | Environ 45 composants (noms et props), `cls`, `ErrorBoundary`, `iconSize`, les noms de rôle des tokens | Les classes générées, les mixins, les icônes par nom, les graphiques, les détails internes de `VirtualTable` |
| CLI | `init`, `dev`, `build`, `start`, `upgrade`, `schema generate`, `schema introspect`, `schema stale`, `db push`, `db generate`, `db migrate`, `generate-sdk`, `doctor`, `verify`, `status`, `skills install` et leurs options documentées | Toute autre commande, documentée ou non : `cora cloud`, `api`, `data`, `users`, `auth`, `api-keys`, `functions`, `cron`, `storage`, `rls`, `logs`, `console`, `mcp`, `migrate`, `eject`, `db branch`, `db backup`, `db restore` et les autres |
| Configuration et environnement | Les clés de `corabase.json` (`$schema`, `corabase`, `apps.*`, `telemetry`), les chemins fixes du projet, les variables d'environnement publiques, toutes celles que la documentation décrit (`DATABASE_URL`, `JWT_*`, `CORABASE_SERVICE_KEY`, `STORAGE_TYPE` avec `S3_*` et `GCS_*`, `SMTP_*` et d'autres ; la liste est `tooling/scripts/env-registry.mjs`), le schéma `cora`, les rôles `cora_user`, `cora_admin` et `cora_admin_request`, les en-têtes `x-corabase-*` | Les variables internes de cette liste : la plomberie `CORABASE_*` non documentée |

#### Membres hors de la promesse

Un objet que vous tenez peut avoir un membre qui n'est là que pour nos propres paquets.
Ces membres portent l'étiquette `@outsidePromise` dans les types, et n'importe quelle
version peut les changer :

<!-- outsidePromise -->
- `auth.handleUnauthorized` : la réponse du client lui-même à un 401. Installez la
  vôtre avec `client.setOnUnauthorized()`.
- `auth.signInWithPlatformToken` : entre le panneau d'administration et la plateforme
  qui l'héberge.
- `auth.stopAutoRefresh` : fait partie de `client.close()`. Pour n'avoir aucun
  rafraîchissement planifié, créez le client avec `auth: { autoRefresh: false }`.
- `CorabaseWebSocketClient` : la classe derrière `client.ws`. Ce qui est promis de
  `client.ws`, c'est le type `CorabaseWebSocket` : `state`, `onStateChange`, `on`,
  `disconnect` et `authenticate`.
- `AuthRepository` : ce qu'un driver de base de données implémente pour les routes
  d'authentification. Un hook d'authentification qui en reçoit un peut compter sur les
  membres que nomme `AuthHookRepository` : trouver, créer et modifier un compte, ses
  rôles, et mettre fin à ses sessions.
- `DataDriver.key`, `DataDriver.initialised`, `DataDriver.listenCollection`,
  `DataDriver.listenOne`, `DataDriver.subscribeToExternalChanges`,
  `DataDriver.saveMany`, `DataDriver.updateMany`, `DataDriver.updateWhere`,
  `DataDriver.deleteWhere`, `DataDriver.refreshView`, `DataDriver.delete`,
  `DataDriver.deleteAll`, `DataDriver.updateRelationPivot`, `DataDriver.deleteMany`,
  `DataDriver.batchWrite`, `DataDriver.recordingOutcome`, `DataDriver.checkUniqueField`,
  `DataDriver.count`, `DataDriver.readTogether`, `DataDriver.sql`,
  `DataDriver.scanStoredRows`, `DataDriver.scanOtherTables`,
  `DataDriver.serveStoredRows`, `DataDriver.isFilterCombinationValid`,
  `DataDriver.currentTime`, `DataDriver.delegateToCMSModel`,
  `DataDriver.cmsToDelegateModel`, `DataDriver.needsInitTextSearch`,
  `DataDriver.restFetchService`, `DataDriver.checksRowPreconditions` : entre le serveur
  et son driver. Une fonction ou un hook qui reçoit un driver peut compter sur
  `fetchCollection`, `fetchOne`, `save` et `admin`. Pour compter, modifier ou supprimer
  des lignes autrement, un hook a `context.data`, une fonction a `getSql(c)`, et les
  deux ont `corabase.dataAsAdmin`.
- `QueuedMutation.generatedId`, `QueuedMutation.mintedIds`, `QueuedMutation.parts`,
  `QueuedMutation.rollback`, `QueuedMutation.schemaVersion`, `QueuedMutation.sent`,
  `QueuedMutation.unservedSince`, `PendingMutation.generatedId`,
  `PendingMutation.mintedIds`, `PendingMutation.parts`, `PendingMutation.rollback`,
  `PendingMutation.schemaVersion`, `PendingMutation.sent`,
  `PendingMutation.unservedSince`, `MutationRollback` : la façon dont la file d'attente
  hors ligne rejoue une écriture. Un `OfflineStore` à vous conserve une entrée entière
  et la rend telle quelle.
- `DatabaseAdapter.defaultAuthTable`, `DatabaseAdapter.destroy`,
  `DatabaseAdapter.ensureRlsRuntime`, `DatabaseAdapter.ensureSqlFiles`,
  `DatabaseAdapter.ensureTablePolicies`,
  `DatabaseAdapter.finalizeSecurityPosture`, `DatabaseAdapter.getAdmin`,
  `DatabaseAdapter.holdProvisioningLock`, `DatabaseAdapter.initializeAuth`,
  `DatabaseAdapter.initializeDriver`, `DatabaseAdapter.initializeHistory`,
  `DatabaseAdapter.initializeRealtime`, `DatabaseAdapter.initializeWebsockets`,
  `DatabaseAdapter.readTablesSchemaVersion`,
  `DatabaseAdapter.stampTablesSchemaVersion`, `DatabaseAdapter.type`,
  `DatabaseAdapter.verifyConnection` : entre le serveur et son driver. Ce que renvoie
  `createPostgresAdapter()` va tel quel dans l'option `database`, et vous pouvez appeler
  son `ensureTableSchema` avant d'ouvrir vous-même le driver.
- `DatabaseAdmin.aroundSchemaChange`, `DatabaseAdmin.describeUnmappedTables`,
  `DatabaseAdmin.executeSqlTransaction`, `DatabaseAdmin.fetchApplicationRoles`,
  `DatabaseAdmin.fetchAvailableDatabases`, `DatabaseAdmin.fetchAvailableRoles`,
  `DatabaseAdmin.fetchCurrentDatabase`, `DatabaseAdmin.fetchTableMetadata`,
  `DatabaseAdmin.fetchUnmappedTables`, `DatabaseAdmin.listen`,
  `DatabaseAdmin.openSqlCursor`, `DatabaseAdmin.planSchemaChange`,
  `DatabaseAdmin.planSchemaReconcile`, `DatabaseAdmin.poolStats`, `DatabaseAdmin.probe`,
  `DatabaseAdmin.runSqlScript`, `DatabaseAdmin.sampleHealth`,
  `DatabaseAdmin.syncCompatibilitySchema` : ce que le serveur et Studio demandent à la
  base de données. Sur `driver.admin`, vous pouvez compter sur `executeSql`,
  `createBranch`, `listBranches`, `getBranchInfo`, `diffBranch`, `mergeBranch` et
  `deleteBranch`.
- `BackendBootstrapper`, `InitializedDriver`, `RealtimeProvider` : la façon dont un
  driver est ouvert et dont il sert le temps réel. Un transport temps réel à vous est un
  `ChannelBus`.
- `ApiKeyStore`, `CronStore` : les tables propres au serveur pour les clés d'API et les
  exécutions de cron. Pour les gérer, utilisez le client et la CLI.
- `HistoryService` : ce qu'un driver implémente pour l'historique des lignes, et ce qu'est
  `backend.history.historyService`. Pour activer l'historique, utilisez l'option `history`.
- `base64Of`, `bytesOf`, `BYTES_TAKEN` : la façon dont le serveur et son driver lisent
  et écrivent un `bytea`, exportés par `@corabase/server`. Dans votre propre code,
  `Buffer.from(value, "base64")` et `buffer.toString("base64")` font la même chose.
- `NavigationViewInternal`, `NavigationViewRowInternal`,
  `NavigationViewCollectionInternal`, `NavigationViewRowCustomInternal` : la façon dont
  le panneau d'administration lit ses propres adresses. Pour ouvrir une ligne depuis
  votre code, utilisez `useSidePanel()`.
- `PostgresDriverInternals.registry`, `PostgresDriverInternals.provisioned`,
  `PostgresDriverInternals.rls`, `PostgresDriverInternals.adminPoliciesLive`,
  `PostgresDriverInternals.adminRequestPoliciesLive`,
  `PostgresDriverInternals.managedTables`,
  `PostgresDriverInternals.unprotectedTables`,
  `PostgresDriverInternals.rlsEnforcement`,
  `PostgresDriverInternals.provisionCdcForTables`,
  `PostgresDriverInternals.exposedInternalTables`,
  `PostgresDriverInternals.exposedInternalRevokes`,
  `PostgresDriverInternals.onTablesRefreshed`,
  `PostgresDriverInternals.withholdUnprotectedTables` : ce que le driver
  Postgres garde pour son propre démarrage. `db`, `readDb`, `realtimeService`, `driver` et
  `poolManager`, que `openPostgresDriver()` vous donne à côté, sont couverts par la promesse.
- `PostgresBackendDriver.source`, `PostgresTableRegistry.declaredTables`,
  `PostgresTableRegistry.refuseOpenTables`,
  `PostgresTableRegistry.refuseWithheldSearch`,
  `PostgresTableRegistry.withholdAsIn`, `PostgresTableRegistry.withholdSearch`, `RealtimeService.listFilterFields`,
  `RealtimeService.narrowsListsOn`, `RealtimeService.resyncSubscriptions` :
  la façon dont les parties du driver Postgres travaillent entre elles.
- `CallerSqlOptions.rowsOf`, `RowPrecondition.onlyPresence` : entre les
  routes du serveur et son driver.
- `RowTableCellProps.notice` : entre les cellules du tableau du panneau lui-même.
<!-- /outsidePromise -->

Si vous implémentez l'un de ces types, un driver ou un store, n'importe quelle version
mineure peut ajouter un membre que vous devrez écrire.

#### Types que vous implémentez vous-même

Ceux-ci font partie de la promesse, et c'est votre code qui les implémente. Jusqu'à la
2.0, un membre que nous ajoutons à l'un d'eux, ou à ce que renvoient ses méthodes, est
optionnel, et ce que vous avez écrit continue donc de compiler :

<!-- implemented -->
- `AuthAdapter`, pour [votre propre connexion](/docs/backend/auth-adapters/)
- `UserManagementAdapter`, le `userManagement` d'un `AuthAdapter`
- `StorageController`, pour [un stockage de fichiers à vous](/docs/backend/storage/)
- `EmailService`, l'`email` d'une doublure de `corabase` dans vos tests
- `RateLimitStore`, le `store` de l'option `rateLimit`
- `ChannelBus`, pour [un transport temps réel](/docs/backend/realtime-transports/#writing-your-own-transport)
- `OfflineStore`, pour [la base de données hors ligne](/docs/sdk/offline/)
- `AuthStorage`, là où le client conserve la session
<!-- /implemented -->

#### Les routes HTTP, chemin par chemin

Un chemin qui se termine par `/*` vaut pour lui-même et pour tout ce qui est en dessous, et le plus long qui correspond décide. Chaque route que le serveur enregistre relève de l'un d'eux, et un test compare le tableau à `contracts/surfaces/http.txt`.

| Chemin | En 1.0 | Pourquoi il est en dehors |
|---|---|---|
| `/api/auth/*`, `/api/data/*`, `/api/storage/*`, `/api/functions/*`, `/api/rpc/*` | Figé | |
| `/health`, `/api/health`, `/livez`, `/.well-known/jwks.json` | Figé | |
| `/api/auth/keys/*`, `/api/data/:slug/:id/history/*` | En dehors | Les clés d'API personnelles, et l'historique des lignes avec son retour arrière : leurs champs s'écrivent encore en snake_case |
| `/api/auth/platform-signin`, `/api/auth/platform-revoke` | En dehors | Appelées par la plateforme d'hébergement |
| `/api/admin/*` | En dehors | Les routes propres au panneau d'administration et à Studio |
| `/api/cron/*`, `/api/logs/*`, `/api/schema-editor/*` | En dehors | Là où étaient ces routes d'administration avant de passer sous `/api/admin` |
| `/api/meta/*`, `/api/schema/*`, `/api/docs`, `/api/swagger` | En dehors | Elles décrivent le projet aux outils et aux personnes. Les routes du document OpenAPI sont figées là où ce tableau le dit ; la forme du document lui-même ne l'est pas |
| `/api/push/*` | En dehors | Pas encore arrêté |
| `/metrics/*` | En dehors | Les noms et étiquettes des métriques suivent ce qui est mesuré |
| `/mcp`, `/api/oauth/*`, `/.well-known/oauth-authorization-server`, `/.well-known/oauth-protected-resource/*` | En dehors | Elles suivent le Model Context Protocol et sa norme de connexion |

#### Figé tel que cela répond aujourd'hui

Certaines réponses figées diffèrent entre elles. Elles restent telles quelles :

- Une création répond 201. Les écritures bulk et batch répondent 200, parce qu'une seule peut créer, mettre à jour et ignorer des lignes.
- Supprimer une ligne répond 204. Supprimer un fichier, une session ou plusieurs lignes répond 200 avec un corps. Fiez-vous au statut : le texte de `message` n'est pas promis.
- `PUT` sur une route de données fonctionne comme `PATCH` et répond avec l'en-tête `Deprecation: true`. Il est conservé jusqu'à la 2.0.
- La connexion d'appareil répond `authorization_pending`, `slow_down` et les autres codes de la RFC 8628 en minuscules, comme la norme les écrit.
- Les trames de socket sont destinées au SDK. Certaines disent encore `COLLECTION`, et une erreur sur un champ ou une valeur, en HTTP aussi, nomme la table dans `details.collection`.

Avant la 1.0, chaque barrel est réduit à ces noms, et chaque surface figée reçoit une référence appliquée, de sorte qu'une suppression fasse échouer la CI (voir [Les barrières qui protègent ces contrats](/docs/compatibility-gates/)).

### Dépréciation : deux versions pour chaque suppression

Un nom figé ne disparaît qu'après une dépréciation. Cela se fait en trois étapes :

1. **Le nouveau nom arrive et l'ancien reste, comme alias.** Les deux font la même chose. L'ancienne déclaration est marquée `@deprecated` et nomme son remplaçant, de sorte que votre éditeur la barre, et le changelog la liste sous Deprecated.
2. **L'alias avertit une fois.** La première utilisation dans un processus journalise un avertissement qui nomme le remplaçant. Un type n'a pas d'utilisation à journaliser : la marque de l'éditeur est alors le seul signe.
3. **L'alias s'en va, au plus tôt dans la version mineure suivante avant la 1.0, et dans la 2.0 pour tout ce qui est figé.** Un nom n'est jamais déprécié et supprimé dans la même version. Ce qui est encore déprécié à la sortie de la 1.0 reste jusqu'à la 2.0.

Ce qu'un nom *signifie* ne change pas non plus : un nouveau comportement reçoit un nouveau nom. Pour ce qui est en dehors de la promesse, les mêmes étapes sont l'habitude et non la promesse.

### Les noms d'avant le changement de nom

Corabase s'appelait Rebase jusqu'à la 0.39. Corabase n'écrit plus les anciens noms, et
lit chacun des suivants pendant toute la 1.x, en journalisant un avertissement une fois
par processus. Ils sont supprimés en 2.0 :

- les variables d'environnement `REBASE_*`, lues sous leurs noms `CORABASE_*`
- un fichier de projet `rebase.json`, lu comme `corabase.json`
- le binaire `rebase`, qui exécute `cora`
- la clé `"rebase"` dans `corabase.json`, lue comme `"corabase"`
- les noms d'outils MCP `rebase_*`, servis sous leurs noms `corabase_*`
- les en-têtes de requête `x-rebase-*`, lus à côté de `x-corabase-*`
- les références de fichier `rebase-storage:`, qui restent dans les lignes qui les
  contiennent et se résolvent toujours

Les alias de code `Rebase*` (`RebaseClient`, le singleton `rebase` et les autres) sont
supprimés : importez les noms `Corabase*`. Le CHANGELOG liste chacun d'eux avec son
remplaçant.
Les noms qu'une base de données contient déjà (le schéma de compatibilité `rebase`, les
marques dans les lignes existantes, les noms dérivés) ne sont jamais renommés : voir le
[contrat 6](/docs/compatibility-contracts/#6--derived-database-identifiers).

### Tranchés tels quels

L'audit de l'API a relevé des formes qu'aucune décision ne change. Chacune est figée
telle quelle en 1.0, ou hors de la promesse là où le tableau ci-dessus le dit :

| Constat | En 1.0 |
|---|---|
| `count`, `aggregate`, `query` et `bulk` partagent l'espace `/:slug/:id`, si bien qu'une ligne dont la clé texte est l'un de ces mots ne peut pas être lue par id | Figé tel quel |
| Les ids de fournisseurs OAuth sont montés sur `/auth/<id>` sans vérification des noms réservés | Figé tel quel |
| Un canal temps réel (broadcast, présence, historique conservé) est ouvert à tout client capable de le nommer | Figé comme comportement par défaut. Des règles sur qui peut le rejoindre pourront être ajoutées en 1.x, pour les projets qui les demandent |
| Trois portes SQL, où `corabase.sql` contourne la RLS sous le nom le plus simple tandis que `sqlAsAdmin` et `getSql(c)` s'exécutent sous la RLS | Figé tel quel |
| Sept options `storage*` à plat à côté des options imbriquées `jobs`, `push`, `mcp` et `history` dans `CorabaseBackendOptions` | Figé tel quel |
| `setDefaultBackend`, `configureJwt` et `configureAccess` à la racine du serveur | Hors de la promesse |
| `_setCorabaseMock` à la racine du serveur | Hors de la promesse : un helper de test, déplacé vers `@corabase/server/testing` |
| Des types d'options que rien n'exporte (`RenditionCacheConfig` et d'autres) | Figé tel quel |
| `CorabaseApiError` à la fois interface et classe | Figé tel quel |
| L'option `tables`, qui désigne ici les tables écrites par l'utilisateur et ailleurs les tables compilées | Figé tel quel |
| `@corabase/server/esm-resolve-cache` comme point d'entrée | Hors de la promesse |
| `signInWithLinkedin` à côté de `signInWithGitHub` | Figé tel quel |
| `cron.toggleJob(id, enabled)` | Hors de la promesse (plan d'administration) |
| Le client qui devine les slugs quand on ne lui donne pas de `tables` | Figé tel quel |
| `sort` dans `customizeTable` à côté de `orderBy` dans `CollectionPanel` | Figé tel quel |
| `FormContext.formex`, qui remet à un champ personnalisé le contrôleur de `@corabase/forms` | Figé tel quel |
| `any` dans les types publiés | Figé tel quel |
| `--json` sur un pipe, qui suit trois règles | Une seule règle : du JSON avec `--json` ou `CORABASE_JSON=1`, jamais parce que stdout est un pipe |
| Les commandes à deux graphies (`auth reset-password` et `users reset-password`, `cron` et `cloud cron`) | Figé tel quel |
| `ALLOW_REGISTRATION` à côté de `DISABLE_SELF_REGISTRATION` | Figés comme deux réglages : `ALLOW_REGISTRATION=false` admet encore le premier utilisateur (la fenêtre d'amorçage), `DISABLE_SELF_REGISTRATION=true` non |
| Les options, codes de sortie et résultat JSON de `rls-check` ; les composants et props du kit UI ; les noms de rôle des tokens dans `theme.css` | Figé, sans barrière pour l'instant |

## Les contrats versionnés

Les valeurs ci-dessous sont extraites du code source ; considérez les références
de fichiers comme la source de vérité et ce tableau comme le guide.

```bash
grep -rn "BUNDLE_FORMAT_VERSION =\|RUNTIME_CONTRACT_VERSION =" packages/types/src/types/project_manifest.ts
grep -n "AUTH_SCHEMA_VERSION =" packages/server-postgres/src/auth/schema-version.ts
```

| # | Contrat | Déclaré dans | Vérifié dans | Sens de compatibilité |
|---|---|---|---|---|
| 1 | Plage `corabase` dans `corabase.json` | le projet de l'utilisateur | Uniquement l'admission des déploiements de Corabase Cloud : ni le CLI ni un runtime auto-hébergé n'évaluent la plage | Le projet définit les runtimes qu'il accepte |
| 2 | `BUNDLE_FORMAT_VERSION` | `packages/types/src/types/project_manifest.ts` | `packages/server/src/boot/bundle.ts` | **Rétrocompatible** quand l'agencement le permet — le format 3 refuse les formats 1 et 2 |
| 3 | `RUNTIME_CONTRACT_VERSION` | même fichier | même fichier | **Reste à 1** — le runtime s'adapte à chaque bundle compilé pour 1 ; seul un bundle antérieur à la 0.40 est refusé |
| 4 | `AUTH_SCHEMA_VERSION` | `packages/server-postgres/src/auth/schema-version.ts` | au démarrage, contre `cora.schema_meta` | **Ascendant uniquement** — un nouveau runtime migre les anciennes bases de données |
| 5 | `manifest.schemaVersion` | émis par `cora build` | envoyé par le SDK via `x-corabase-schema` lorsqu'il est configuré | Informatif — identifie par rapport à quel schéma un client a été compilé |
| 6 | Identifiants dérivés de base de données | `contracts/derived-names.txt` | `pnpm check:derived-names` | **Figé** — un nom émis par une version n'est jamais redérivé |

Le comportement de chacun, et le moment où il est incrémenté, sont décrits dans
[Contrats versionnés](/docs/compatibility-contracts/).

## Ce qui n'est *pas* figé

Exprimé en toute franchise, afin que personne n'en déduise une promesse qui n'a
jamais été faite :

- Avant la 1.0, l'API TypeScript rédigée par l'utilisateur — `defineTable` et
  `customizeTable`, les options de `initializeCorabaseBackend`, les props de l'admin,
  les noms de méthodes du SDK. La 0.31 a remplacé les collections par des tables dans
  une version mineure, avec un codemod qui prouve que le SQL généré reste inchangé.
  Les changements cassants arrivent dans des versions mineures et sont annoncés
  dans le changelog. À partir de la 1.0, les noms listés dans
  [Ce que promet la 1.0](#ce-que-promet-la-10) sont figés.
- `@corabase/studio` au-delà de `CorabaseStudio` et de sa configuration,
  `@corabase/mcp`, `@corabase/inference`, `@corabase/plugin-*` — ces paquets évoluent
  le plus rapidement et ont le moins d'utilisateurs.
- Tout élément situé sous le dossier `src/` d'un paquet qui n'est pas réexporté
  depuis son point d'entrée principal (barrel). `packages/client/src/index.ts`
  comporte une note expliquant que sa liste d'exports est soigneusement organisée
  précisément pour éviter qu'un export interne ne devienne public par inadvertance.
- Le schéma de base de données de *vos* tables. Il vous appartient ; Corabase ne
  possède que le schéma `cora`, avec `rebase` à côté une fois qu'une base a quitté
  ce nom (0.40) — le schéma de compatibilité qui garde les anciens noms — et, sur une
  base provisionnée avant la 0.13, l'ancien schéma `auth` jusqu'à ce que le démarrage
  le retire.

## Voir aussi

- [Contrats versionnés](/docs/compatibility-contracts/) — les six contrats un par un, et quand chacun est incrémenté
- [Barrières de compatibilité](/docs/compatibility-gates/) — les tests qui tiennent cette page, et comment modifier un contrat

- [Mise à niveau](/docs/upgrading/) — ce qui a réellement changé, version par version
- [Changelog](/docs/changelog/) — chaque changement, y compris ceux sans rupture
- [Runtime et Bundles](/docs/architecture/runtime-and-bundles/) — contrat 3 — le format de bundle avec lequel un projet déployé est déjà compilé
