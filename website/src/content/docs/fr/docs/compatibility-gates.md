---
sourceHash: eddafdad8be403f3
slug: fr/docs/compatibility-gates
title: Barrières de compatibilité
description: Les tests qui tiennent ce que Corabase promet d'une version à l'autre, ce qu'aucun test ne tient encore, et les étapes pour modifier un contrat versionné.
---

Les tests qui tiennent ce que promet [Compatibilité](/docs/compatibility/), et les étapes pour
modifier un contrat. Cette page s'adresse à ceux qui travaillent sur Corabase lui-même.

Aucune des promesses de [Compatibilité](/docs/compatibility/) n'est une convention — chacune a un test qui échoue quand elle est rompue :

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
| `pnpm check:surfaces` | Une référence par surface publique dans `contracts/surfaces/` : `http.txt` (routes, noms de requête, codes d'erreur), `wire.txt` (en-têtes, cookies, trames de socket, livraisons de webhooks, rôles, les fonctions SQL `cora.*`, préfixes des clés d'API), `cli.txt` (commandes et options), `config.txt` (clés de `corabase.json`), `env.txt` (variables d'environnement), `sdk.txt` (le client : chaque membre accessible depuis ce qu'exporte `@corabase/client`, à n'importe quelle profondeur, avec ses paramètres, ses options et ses réponses), `authoring.txt` (la même chose pour le code backend : `corabase`, ce que reçoivent une fonction, un hook, un cron et une tâche, les constructeurs de schéma) et `deprecated.txt` (alias que les éditeurs ne voient pas), qui doit rester vide et échoue lorsqu'il ne l'est pas. Pour les autres, une suppression échoue, en local et en CI, jusqu'à ce qu'elle soit enregistrée volontairement ; un ajout est écrit dans le fichier et signalé par un avertissement en CI. Voir [Pas encore sous contrôle automatisé](#pas-encore-sous-contrôle-automatisé) |
| `pnpm check:surfaces:exports` | Les exports `.d.ts` compilés de `@corabase/app`, `cms`, `server-postgres`, `studio` et `ui`, par rapport à `contracts/surfaces/exports.txt`, et chaque export JavaScript des cinq paquets que fournit l'image, y compris les noms masqués dans leurs types, par rapport à `runtime-exports.txt`. Appliquée comme ci-dessus. Il s'exécute après le build et refuse un `dist` périmé |
| `pnpm check:surfaces:recorded` | La forme de ce que répond un serveur en marche, enregistrée sur PGlite : `responses.txt` (clés et types JSON des réponses HTTP et des trames de socket, pour un SDK antérieur à 0.43 et un autre à partir de celle-ci), `cli-json.txt` (ce qu'une commande affiche sous `--json` en cas de succès) et `cora-tables.txt` (les tables et colonnes du schéma `cora`, tenues parce qu'un serveur plus ancien peut tourner sur la même base). Une clé qui disparaît ou change de type échoue ; une nouvelle passe jusqu'à ce qu'elle soit enregistrée. `pnpm test` exécute les trois mêmes tests. Voir [Pas encore sous contrôle automatisé](#pas-encore-sous-contrôle-automatisé) |
| `pnpm test:gates` | Les propres tests des barrières de validation, sur des fixtures — quatre-vingt-quatre fichiers, parmi lesquels `check:api-surface` et la vérification de saut de version ci-dessous — afin qu'une barrière qui cesserait de détecter ce qu'elle protège échoue ici. L'un d'eux, `compatibility.test.mjs`, compare les tableaux de [Compatibilité](/docs/compatibility/) aux références ci-dessus. `check:api-surface` a passé toute son existence sans pouvoir détecter la disparition d'un membre de `const corabase` |
| `node tooling/scripts/check-release-bump.mjs` | Vérifie que le niveau d'incrémentation de version sous lequel une release est publiée correspond à ce que la release a modifié sur les références ci-dessus — exécuté par `publish.yml` avant que le changelog ne soit gravé |
| CI saas | Le plan de contrôle compilé contre la branche `main` de ce dépôt, sur ses propres pushs et chaque nuit |

**Enregistrez une fixture de bundle et un instantané de schéma une fois par version.**
La valeur de ces deux corpus réside entièrement dans l'ancienneté du plus ancien
d'entre eux, et aucun ne peut être reconstitué a posteriori.

## Pas encore sous contrôle automatisé

Le tableau ci-dessus représente ce qui est aujourd'hui verrouillé. Voici les parties
de la politique qu'aucun test ne verrouille pour l'instant, listées afin que nul n'y
voie un engagement implicite :

- **Les formes enregistrées s'arrêtent là où s'arrête l'enregistrement.**
  `check:surfaces:recorded` compare les réponses d'un scénario fixe : une clé qui n'apparaît
  que dans un cas que le scénario n'atteint pas n'est tenue par rien. `/mcp`, le parcours
  `/api/oauth`, les envois reprenables, la connexion par un fournisseur et `/metrics` n'y
  sont pas, ni la plus grande partie de `/api/admin`. `cli-json.txt` liste les commandes
  qu'il n'enregistre pas, dont la plupart de celles de `cora cloud`.
- **Le niveau de version d'une release ne tient pas compte de `sdk.txt` ni de `authoring.txt`.** Une
  ligne y est une signature entière : un nouvel argument optionnel la change donc autant qu'une
  rupture. Celui qui enregistre une ligne modifiée décide duquel des deux il s'agit, et écrit
  l'entrée `### Breaking` quand c'est une rupture.
- **`data:stage` et l'option `admitScopes` de `defineFunction` sont expérimentaux.** Ils servent
  à la file de validation, qui n'est pas encore publiée, et peuvent encore être renommés.
- **Les correctifs ne concernent que la dernière version mineure.** Aucune version
  mineure plus ancienne ne reçoit de correctifs, y compris de sécurité. La période de
  dépréciation est la règle des deux versions décrite dans
  [Ce que promet la 1.0](/docs/compatibility/#what-10-promises).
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
   [Ce que promet la 1.0](/docs/compatibility/#what-10-promises) indique quels noms sont figés.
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
   ne pas faire la modification — consultez
   [6 — Identifiants dérivés de base de données](/docs/compatibility-contracts/#6--derived-database-identifiers)
   pour comprendre à quoi ressemble l'alternative.
