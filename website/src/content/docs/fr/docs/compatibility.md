---
sourceHash: 67fea7de3bf572c0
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
| API REST + SDK généré | Stable | Les routes, les noms de requête, les en-têtes et les cookies ont une référence (`contracts/surfaces/http.txt` et `wire.txt` ; une suppression fait échouer la CI ; voir [Les barrières qui protègent ces contrats](#les-barrières-qui-protègent-ces-contrats)) ; `client-sdk-e2e` pilote inscription → connexion → lectures sous RLS → rafraîchissement → stockage → temps réel de bout en bout |
| Auth — email/mot de passe, OAuth, OIDC, lien magique, code à usage unique | Stable | Douze fournisseurs OAuth intégrés. Le schéma d'authentification est un contrat versionné, gravé et vérifié au démarrage |
| Auth — MFA (TOTP) | Bêta | L'enrôlement, la vérification et la récupération fonctionnent et sont testés. La rotation de clé est implémentée pour la clé de chiffrement, et un administrateur réinitialise le facteur d'un utilisateur bloqué depuis les actions utilisateur de Studio (`DELETE /api/admin/users/:uid/mfa`) |
| Sécurité au niveau des lignes (RLS) | Stable | La clé de voûte du produit. `pnpm rls:check` audite une base de données active selon quinze vérifications, et la suite e2e RLS s'exécute à chaque push |
| Stockage | Stable | Local, S3 et GCS. Refus par défaut en production depuis la 0.17.0, et le scaffold fournit un hook d'autorisation |
| Temps réel | **Bêta** | Chaque trame est une lecture sous la portée RLS propre à son abonné. Les sockets d'un même utilisateur sur une même liste partagent cette lecture, et une liste filtrée sur une colonne de la ligne (`where owner == me`) n'est sollicitée que lorsqu'une écriture peut l'atteindre : 5 000 utilisateurs observant chacun leurs propres lignes coûtent **une** lecture par écriture, avec un délai de livraison de ~305 ms (mesuré, `tooling/scripts/bench-realtime-fanout.mts`). La limite concerne une liste filtrée uniquement par la RLS : une lecture par utilisateur distinct par écriture, de sorte que 5 000 utilisateurs sur la même liste non filtrée représentent 5 000 lectures et ~2,6 s pour terminer la diffusion (fan-out). Comportement correct à toute échelle ; filtrez sur la colonne lue par la politique pour rester à une seule lecture |
| Recherche vectorielle (pgvector) | Bêta | Chaque colonne vectorielle reçoit par défaut un index HNSW pour la distance cosinus, configurable par colonne via `col.vector({ dimensions, index })` (méthode, distances, paramètres de construction) ou désactivable, ce qui laisse un scan exact. pgvector ne peut pas indexer une colonne de plus de 2 000 dimensions, celles-ci restent donc non indexées et font l'objet d'un scan |
| Synchronisation hors ligne | Bêta | Les mutations portent des clés d'idempotence respectées par le serveur, et les défauts de perte de données identifiés lors de l'audit de juillet sont corrigés. Le modèle de conflit est de type « le dernier écrivain l'emporte » (last-write-wins) sans fusion champ par champ |
| Historique des entités | Stable | Basé sur des instantanés (snapshots), validé par sa propre suite de tests |
| Fonctions et crons | Stable | Le point d'entrée portable (`@corabase/server/functions`) est un contrat versionné disposant de sa propre section de surface d'API |
| Serveur MCP + compétences d'agent | Bêta | `@corabase/mcp` s'exécute via stdio : cinquante-trois outils, authentification par bearer token par projet, les outils destructifs refusent les cibles non locales sauf consentement explicite. Depuis la version 0.21, le serveur peut également monter un endpoint distant `/mcp` — OAuth 2.1, dix-sept outils de données (les quatre destinés aux applications sauvegardées étant expérimentaux), chaque appel s'exécutant sous la RLS propre à la personne connectée — désactivé sauf si `CORABASE_MCP_ENABLED=true`, et réservé à Postgres |
| Studio (SQL, schéma, RLS, explorateur d'API) | Bêta | Utilisé quotidiennement sur de vrais projets. La gestion des branches est présente dans le paquet open source et délibérément non exposée dans Corabase Cloud, car le basculement d'un déploiement actif sur une branche n'est pas encore pris en charge |
| CMS + panneau d'administration | Bêta | Complet pour le CRUD, les relations, les champs de stockage et les rôles. **La table de données n'a pas de sémantique de grille** — pas de `role`, pas de `aria-rowindex`, `tabIndex` supprimé — les utilisateurs au clavier et avec lecteur d'écran ne peuvent donc pas manipuler la vue principale. Pas de brouillons, pas de contenu par région linguistique (locale), pas de texte enrichi par blocs |
| Base de données de développement gérée PGlite | Bêta | `cora dev` sans configuration et sans Docker. Une seule session à la fois, les requêtes sont donc sérialisées et la concurrence ne peut pas être reproduite dessus ; les commandes basées sur Atlas (`db push`, `generate`, `migrate`) planifient leurs opérations sur une seconde instance PGlite éphémère lancée pour l'occasion ; `db branch` n'y fonctionne pas et l'indique clairement |
| Chart Helm | Bêta | Rendu de la topologie à processus séparés et publication dans le registre OCI à chaque version. La valeur par défaut reste un conteneur unique |
| `@corabase/firebase` | Expérimental | Firestore comme source lue directement par le panneau d'administration, aux côtés des tables du backend : `defineFirestoreCollection` dans `frontend/src/cms`, passé en tant que `externalCollections`. Pas de RLS, pas d'interface SQL ; les fonctionnalités Postgres ne sont pas transposées. Le pilote Firestore ignore les groupes de filtres `or(...)`/`and(...)`, une requête en utilisant un lira donc chaque ligne autorisée par ses filtres simples |
| Corabase Cloud | **Bêta privée** | En ligne, exécutant de vrais tenants, ouvert par vagues. Pas d'accès en libre-service |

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

| Surface | Figé | Hors de la promesse |
|---|---|---|
| Schéma (`@corabase/server/schema`) | `defineTable`, `defineAuthTable`, `defineView`, `defineRpc`, `col.*` et ses builders, `json.*`, `rel.*`, `pgEnum`, `sql`, `policy.*`, les hooks de table, `.transform()`, `InferRow`, `InferInsert`, `InferUpdate`, `database`, `bucket`, `queue`, `topic`, `StorageAuthorize`, `composeTableHooks` | Les constantes de marque, les réécritures `LEGACY_*` |
| Fonctions (`@corabase/server/functions`) | `defineFunction`, `defineCron`, `corabase`, `logger`, les helpers d'authentification `get*`, `has*`, `is*` et `require*`, `getSql`, `getSignal`, `rateLimit`, `getEnv`, `requireEnv`, `waitUntil`, `ApiError` | Les détails internes de `HonoEnv` |
| Racine du serveur (`@corabase/server`) | `initializeCorabaseBackend`, `createCorabaseBackend`, `CorabaseBackendOptions`, `loadEnv`, les fabriques de fournisseurs OAuth, `createCustomAuthAdapter`, les contrôleurs de stockage, `createEmailService`, l'API des jobs, les types des outils MCP | Le contrat du driver (déplacé vers `@corabase/server/driver`), les helpers de test (déplacés vers `@corabase/server/testing`), le code de bundle, de démarrage, de pod, de métriques et de sondes |
| Postgres (`@corabase/server-postgres`) | `createPostgresAdapter`, `createPostgresDatabaseConnection`, `openCorabase`, `postgresDriverConfigFromEnv` | Les helpers du CLI, les tables d'authentification drizzle, les détails internes du CDC et du branching |
| HTTP | Routes d'authentification ; routes de données (list, query, count, get avec `ETag`, create, update avec `If-Match`, delete, bulk, batch, nested) ; routes de stockage ; fonctions et RPC ; trames temps réel ; `/health`, `/livez`, JWKS ; l'enveloppe d'erreur REST et `{data, meta}` | `/api/admin/*`, les trames de socket de Studio |
| SDK client (`@corabase/client`) | `createCorabaseClient` et ses options, le CRUD des tables et le query builder, `listen` et `observe`, le cœur de l'authentification (`signUp`, `signInWithEmail`, `signInWithOAuth`, `signOut`, la session), le stockage, `functions.invoke`, `rpc`, `batch`, `realtime.channel`, la configuration hors ligne et le `database.types.ts` généré | Le plan d'administration (utilisateurs, clés, sauvegardes, schéma, cron), les helpers Apple JS, `@corabase/codegen` |
| Admin (`@corabase/app`, `@corabase/cms`) | `Corabase`, `CorabaseAuth`, `CorabaseCMS`, `CorabaseShell`, `customizeTable` et ses types d'options, les hooks de lignes (`useRows`, `useRow`, `useRowWrites`, `useRowCount`, `useAggregate`), `CollectionPanel`, les composants de formulaire et de détail d'enregistrement, les actions intégrées, un seul mécanisme de slots, un seul `FieldProps`, `CorabasePlugin`, les cinq fonctions du plugin Vite | Les objets de contexte (utilisez les hooks `use*`), `cms-types` en tant que paquet, `forms`, `app/debug`, les applications enregistrées |
| Kit UI (`@corabase/ui`) | Environ 45 composants (noms et props), `cls`, `ErrorBoundary`, `Icon`, les noms de rôle des tokens | Les classes générées, les mixins, les icônes par nom, les graphiques, les détails internes de `VirtualTable` |
| CLI | `init`, `dev`, `build`, `start`, `upgrade`, `schema generate`, `schema introspect`, `schema stale`, `db push`, `db generate`, `db migrate`, `generate-sdk`, `doctor`, `verify`, `status`, `skills install` et leurs options documentées | `cora cloud` ; les commandes de données, d'utilisateurs, de logs et de console ; `eject` ; `db branch` |
| Configuration et environnement | Les clés de `corabase.json` (`$schema`, `corabase`, `apps.*`, `telemetry`), les chemins fixes du projet, les variables d'environnement publiques, toutes celles que la documentation décrit (`DATABASE_URL`, `JWT_*`, `CORABASE_SERVICE_KEY`, `STORAGE_TYPE` avec `S3_*` et `GCS_*`, `SMTP_*` et d'autres ; la liste est `tooling/scripts/env-registry.mjs`), le schéma `cora`, les rôles `cora_user`, `cora_admin` et `cora_admin_request`, les en-têtes `x-corabase-*` | Les variables internes de cette liste : la plomberie `CORABASE_*` non documentée |

Avant la 1.0, chaque barrel est réduit à ces noms, et chaque surface figée reçoit une
référence appliquée, de sorte qu'une suppression fasse échouer la CI (voir
[Les barrières qui protègent ces contrats](#les-barrières-qui-protègent-ces-contrats)).

### Dépréciation : deux versions pour chaque suppression

Un nom public renommé ou déplacé garde son ancienne graphie pendant au moins une
version mineure, sous la forme d'une déclaration marquée `@deprecated` qui nomme son
remplaçant, de sorte que votre éditeur la barre. Une fonction dépréciée journalise en
outre un avertissement une fois par processus. La suppression arrive dans une version
ultérieure, jamais dans celle qui déprécie. Tout ce qui est encore déprécié à la
sortie de la 1.0 reste jusqu'à la 2.0.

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
contrat 6 ci-dessous.

### Tranchés tels quels

L'audit de l'API a relevé des formes qu'aucune décision ne change. Chacune est figée
telle quelle en 1.0, ou hors de la promesse là où le tableau ci-dessus le dit :

| Constat | En 1.0 |
|---|---|
| `count`, `aggregate`, `query` et `bulk` partagent l'espace `/:slug/:id`, si bien qu'une ligne dont la clé texte est l'un de ces mots ne peut pas être lue par id | Figé tel quel |
| Les ids de fournisseurs OAuth sont montés sur `/auth/<id>` sans vérification des noms réservés | Figé tel quel |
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

### 1 — `corabase` dans `corabase.json`

Une plage semver, interprétée comme le champ `engines` d'un `package.json` : indique
quelles versions de runtime ce projet accepte. Nommé délibérément `corabase` plutôt
que `runtime`, car `runtime` désigne déjà *l'entité qui possède le processus*
(`managed` | `custom`) sur une application. Un manifeste
écrit avant le renommage en Corabase indique `rebase`, qui est toujours lu.

### 2 — `BUNDLE_FORMAT_VERSION` (actuellement 3)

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

### 3 — `RUNTIME_CONTRACT_VERSION` (actuellement 1)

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

### 4 — `AUTH_SCHEMA_VERSION` (actuellement 2)

Gravé dans `cora.schema_meta` et comparé au démarrage. Un runtime **refuse de
démarrer** sur une base de données migrée par une version plus récente du framework,
plutôt que d'opérer sur une structure qu'il ne comprend pas — lors d'un déploiement
progressif (rolling deploy), c'est la différence entre la moitié du parc qui renvoie
des erreurs et la moitié du parc qui corrompt des données.

La migration descendante vers l'amont (forward migration) est automatique :
`ensureAuthTablesExist` met à niveau une base de données plus ancienne. Notez que ce
bloc de migration est délibérément enveloppé dans un `try/catch` et consigne des logs
au lieu de lever une exception — un démarrage en mode dégradé vaut mieux qu'une boucle
infinie de crashs — par conséquent, **« il a démarré » ne prouve rien**. Chaque
assertion dans la suite de tests de mise à niveau vérifie le catalogue ou les données.

**Incrémentez-le lorsqu'une** migration ne doit en aucun cas être ignorée par un
runtime plus ancien. Ne l'incrémentez pas pour une colonne additive et rétrocompatible ;
un cas pratique illustrant cet arbitrage est disponible dans
`packages/server-postgres/src/auth/ensure-tables.ts`.

### 5 — `manifest.schemaVersion`

<span class="since-badge" data-since="0.43">Depuis 0.43</span>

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

<span class="since-badge" data-since="0.43">Depuis 0.43</span>

Trois signaux d'identification supplémentaires, dont aucun ne bloque quoi que ce
soit à lui seul :

- **`GET /api/meta/schema-version`** ne nécessite pas d'authentification et renvoie
  le `schemaVersion` du projet *ainsi que* son `runtime` (`version` et `contract`).
  Un job de CI comparant son SDK généré avec un projet en production n'a pas besoin
  d'identifiants, tout comme un client souhaitant savoir à quel runtime il s'adresse.
- **`x-corabase-client: js/<version>`** accompagne chaque requête envoyée par
  `@corabase/client`, et figure en tant que `client` dans la trame `AUTHENTICATE` du
  socket temps réel. Le serveur le journalise et ne refuse rien à cause de lui. C'est
  ce qui permet à un serveur de savoir quels SDK l'appellent encore avant qu'une forme
  réseau ne change ; une requête qui ne le porte pas vient d'un SDK antérieur à la 0.43
  ou d'autre chose.

  Il décide aussi de la forme d'une réponse là où une forme a changé pour 1.0. Un frontend déployé garde le SDK avec lequel il a été compilé pendant que le runtime sous lui est mis à jour : un serveur ne répond donc une forme modifiée qu'à un SDK qui la lit, `js/<version>` supérieur ou égal à `0.43.0-0` (`NEW_WIRE_SHAPES_SINCE` dans `@corabase/server` ; toute préversion 0.43 et toute release candidate 1.0 comptent). Tous les autres, y compris un appelant sans l'en-tête, reçoivent pendant toute la 1.x les réponses d'avant 0.43 :

  |   | Un SDK 0.43 ou ultérieur | Tous les autres |
  | --- | --- | --- |
  | Base en retard sur le code (`42P01`, `42703`) | `DATABASE_SCHEMA_STALE` | `SCHEMA_DRIFT` |
  | Un `x-corabase-schema` périmé, en `cause.code` | `CLIENT_SCHEMA_STALE` | `SCHEMA_DRIFT` |
  | `GET /api/storage/list` | `{ data: { prefixes, items }, meta: { limit, hasMore, nextCursor? } }` | `{ data: { prefixes, items, nextPageToken? } }` |
  | `GET /api/storage/metadata/` sans objet | `404`, `NOT_FOUND` | `404 { data: null, fileNotFound: true }` |
  | `DELETE /api/storage/file/` sans fichier | `400`, `BAD_REQUEST` | `200 { message: "No file to delete" }` |
  | Frame de socket `error` | `payload.error` vaut `{ message, code }` ; champs de routage en tête seulement | `payload.error` simple chaîne sans code, répétée en `error` en tête ; `channel` aussi dans `payload` |
  | Frame de socket `ERROR` sur un canal | `channel` en tête seulement | `channel` en tête et dans `payload` |

  Le socket décide d'après le `client` du frame `AUTHENTICATE` ; un socket non connecté reçoit les réponses d'avant 0.43. Les noms de requête ne sont pas conditionnés : un serveur lit la graphie 1.0 et la précédente (`limit` et `maxResults`, `after` et `pageToken` pour un listage de stockage ; `vectorSearch` et `vector_search`, `vectorDistance` et `vector_distance`, `vectorThreshold` et `vector_threshold`, `onConflict` et `on_conflict` pour l'API de données). L'enveloppe et le frame d'erreur du socket sont publiés sous forme de JSON Schemas : `https://corabase.dev/schemas/error-envelope.json` et `https://corabase.dev/schemas/socket-error-frame.json`.
- **`User-Agent: corabase-cli/<version>`** accompagne chaque requête `cora cloud`.
  Le format réseau du plan de contrôle évolue plus vite que ce qui est publié sur
  npm, il doit donc pouvoir répondre `CLI_TOO_OLD` avec la version minimale requise
  à un client trop ancien — ce qu'il ne peut faire que pour un appelant qui
  déclare son identité.

### 6 — Identifiants dérivés de base de données

Chaque nom que ce framework détermine par lui-même plutôt que par configuration
explicite : une colonne de clé étrangère, une contrainte de clé étrangère, une
table de jonction et ses deux colonnes de clés, un type enum, un nom de politique,
la colonne en `snake_case` issue d'une clé de colonne en `camelCase`. Depuis la 0.31,
les tables sont déclarées avec `defineTable`, qui dérive exactement les mêmes noms
que ceux qu'une collection dérivait pour un schéma équivalent ; `cora migrate
collections-to-tables` le prouve pour chaque projet en comparant le SQL généré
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
ne l'était pas, et le démarrage a échoué sur une colonne qui existait pourtant. Trois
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

## Les barrières qui protègent ces contrats

Rien de ce qui précède n'est une simple convention — chaque point dispose d'un
test qui échoue en cas de rupture :

| Barrière | Ce qu'elle verrouille |
|---|---|
| `pnpm verify:corpus` | Chaque structure de bundle jamais publiée, démarrée sur le runtime d'aujourd'hui. Les fixtures dans `tests/fixtures/bundles/` sont **rédigées à la main et figées** — une fixture régénérée par l'outil de build évolue dès que l'outil de build évolue |
| `pnpm verify:selfhost` | Un vrai bundle compilé, assemblé, démarré et interrogé comme le ferait un navigateur |
| `upgrade-e2e.test.ts` | D'anciens schémas de base de données (`schema-snapshots/`) pris en charge par le runtime actuel |
| `tests/e2e/tests/cli-init-e2e.ts` | Un projet échafaudé installé à partir de **véritables archives tarball**, et non de liens de workspace |
| `tests/e2e/tests/client-sdk-e2e.ts` | Le parcours de l'utilisateur final : inscription → connexion → lectures sous RLS → rafraîchissement → stockage → temps réel |
| `pnpm check:derived-names` | Chaque nom de colonne, contrainte, jonction, enum et politique dérivé par le framework — et l'assurance que le démarrage et `db push` les dérivent de manière identique |
| `pnpm rls:check` | Les politiques de sécurité du schéma généré |
| `pnpm check:api-surface` | Chaque export, et ses membres, des cinq paquets fournis par l'image — `@corabase/server`, `types`, `client`, `common`, `utils` — ainsi que trois sous-chemins, `@corabase/server/functions`, `@corabase/server/schema` et `@corabase/common/migrate`, par rapport aux huit sections de `contracts/server.api.txt`. Ce sont les paquets que `infra/docker/entrypoint.mjs` lie symboliquement sur les propres copies d'un bundle déployé ; supprimer un export de l'un d'eux n'est donc pas une simple erreur de compilation — c'est un échec au démarrage sur tout le parc, lors d'un déploiement non sollicité |
| `pnpm check:surfaces` | Une référence par surface publique dans `contracts/surfaces/` : `http.txt` (routes, noms de requête, codes d'erreur), `wire.txt` (en-têtes, cookies, trames de socket, rôles, les fonctions SQL `cora.*`, préfixes des clés d'API), `cli.txt` (commandes et options), `config.txt` (clés de `corabase.json`), `env.txt` (variables d'environnement) et `deprecated.txt` (alias que les éditeurs ne voient pas), qui doit rester vide et échoue lorsqu'il ne l'est pas. Pour les autres, une suppression échoue, en local et en CI, jusqu'à ce qu'elle soit enregistrée volontairement ; un ajout est écrit dans le fichier et signalé par un avertissement en CI. Voir [Pas encore sous contrôle automatisé](#pas-encore-sous-contrôle-automatisé) |
| `pnpm check:surfaces:exports` | Les exports `.d.ts` compilés de `@corabase/app`, `cms`, `server-postgres`, `studio` et `ui`, par rapport à `contracts/surfaces/exports.txt`, et chaque export JavaScript des cinq paquets que fournit l'image, y compris les noms masqués dans leurs types, par rapport à `runtime-exports.txt`. Appliquée comme ci-dessus. Il s'exécute après le build et refuse un `dist` périmé |
| `pnpm test:gates` | Les propres tests des barrières de validation, sur des fixtures — quatre-vingts fichiers, parmi lesquels `check:api-surface` et la vérification de saut de version ci-dessous — afin qu'une barrière qui cesserait de détecter ce qu'elle protège échoue ici. `check:api-surface` a passé toute son existence sans pouvoir détecter la disparition d'un membre de `const corabase` |
| `node tooling/scripts/check-release-bump.mjs` | Vérifie que le niveau d'incrémentation de version sous lequel une release est publiée correspond à ce que la release a modifié sur les références ci-dessus — exécuté par `publish.yml` avant que le changelog ne soit gravé |
| CI saas | Le plan de contrôle compilé contre la branche `main` de ce dépôt, sur ses propres pushs et chaque nuit |

**Enregistrez une fixture de bundle et un instantané de schéma une fois par version.**
La valeur de ces deux corpus réside entièrement dans l'ancienneté du plus ancien
d'entre eux, et aucun ne peut être reconstitué a posteriori.

### Pas encore sous contrôle automatisé

Le tableau ci-dessus représente ce qui est aujourd'hui verrouillé. Voici les parties
de la politique qu'aucun test ne verrouille pour l'instant, listées afin que nul n'y
voie un engagement implicite :

- **Les références des surfaces fixent des noms, pas des structures.** `check:surfaces` et
  `check:surfaces:exports` échouent quand un nom disparaît du format réseau HTTP, du CLI,
  de `corabase.json`, des variables d'environnement ou des exports des paquets
  d'administration. Une modification du corps d'une réponse n'est toujours interceptée
  que par une suite e2e qui se trouve le lire, sauf l'enveloppe d'erreur et la trame
  d'erreur du socket, qui ont un JSON Schema. Ce qu'une commande du CLI affiche avec
  `--json` en cas de succès et les colonnes des tables `cora` n'ont pas non plus de référence.
- **`data:stage` et l'option `admitScopes` de `defineFunction` sont expérimentaux.** Ils servent
  à la file de validation, qui n'est pas encore publiée, et peuvent encore être renommés.
- **Les correctifs ne concernent que la dernière version mineure.** Aucune version
  mineure plus ancienne ne reçoit de correctifs, y compris de sécurité. La période de
  dépréciation est la règle des deux versions décrite dans
  [Ce que promet la 1.0](#ce-que-promet-la-10).
- **Une release de CI n'enregistre aucun des deux corpus.** Le workflow de publication
  n'enregistre aucune fixture de bundle ni aucun instantané de schéma ; seul le script
  de release local s'y emploie, et il émet un avertissement plutôt que de s'arrêter
  lorsqu'il n'y parvient pas. Les versions 0.18 à 0.21 ne disposent d'aucun instantané
  de projet enregistré.

## Modifier un contrat

1. Déterminez duquel des six il s'agit. La plupart des modifications ne relèvent
   d'aucun d'eux — mais « aucun des six » ne veut pas dire « sans conséquence ».
   Supprimer ou renommer un export de `@corabase/server`, ou un de ses membres, ne
   relève d'aucun des six contrats et constitue pourtant la modification la plus
   dangereuse du dépôt, car le code qu'elle casse est déjà compilé et ne sera pas
   recompilé. C'est `pnpm check:api-surface` qui maintient cette ligne de défense, et
   [Ce que promet la 1.0](#ce-que-promet-la-10) indique quels noms sont figés.
2. Ajoutez d'abord une fixture ou un instantané pour l'**ancienne** structure, et
   vérifiez qu'elle passe.
3. Apportez la modification et incrémentez la constante.
4. Confirmez que l'ancienne fixture passe toujours, ou qu'elle échoue désormais
   *avec le message d'erreur utile pour l'utilisateur*. Les deux sont des résultats
   valables ; un silence ne l'est pas.
5. Pour le contrat 3, planifiez la recompilation de chaque bundle déployé avant de fusionner.
6. Le contrat 6 est l'exception aux étapes 3 et 4 : il n'y a aucune constante à
   incrémenter et aucune version sur laquelle refuser l'opération, car une colonne
   ne porte aucun tampon de version. L'étape qui les remplace consiste à décider de
   ne pas faire la modification — consultez la section ci-dessus pour comprendre à
   quoi ressemble l'alternative.

## Voir aussi

- [Mise à niveau](/docs/upgrading/) — ce qui a réellement changé, version par version
- [Changelog](/docs/changelog/) — chaque changement, y compris ceux sans rupture
- [Runtime et Bundles](/docs/architecture/runtime-and-bundles/) — contrat 3 — le format de bundle avec lequel un projet déployé est déjà compilé
