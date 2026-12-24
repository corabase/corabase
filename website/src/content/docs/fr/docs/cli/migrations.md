---
sourceHash: a16e97961a03359f
slug: fr/docs/cli/migrations
title: "Migrations"
sidebar_label: "Migrations"
description: "Écrire un changement de schéma dans un fichier SQL, le relire et l'appliquer en production : cora db generate, cora db migrate, le point de référence d'une base que Corabase a déjà préparée, et renommer une colonne sans perdre ses données."
---

En production, mieux vaut qu'un changement de table soit un fichier SQL que quelqu'un a lu. Cette page présente
les commandes qui écrivent et appliquent ces fichiers. Pour les autres façons dont un changement atteint
PostgreSQL, voir [Génération de schéma](/docs/cli/schema/#which-one-do-i-use).

## `cora db generate`

Générer des fichiers de migration SQL à partir des modifications de schéma :

```bash
cora db generate
```

**Ce qu'elle fait :**
- Compare le schéma Drizzle à l'état construit par les migrations dans `drizzle/migrations/`, et non à votre base de données
- Produit des fichiers de migration SQL horodatés dans `backend/drizzle/migrations/`
- Les fichiers peuvent être examinés, modifiés et commités dans le contrôle de version
- Nomme chaque
  instruction de la nouvelle migration qui détruit des données, à l'aide de la même vérification que `db push`
  exécute avant d'appliquer les modifications : suppression d'une table, colonne, schéma, vue ou type, un
  `TRUNCATE`, un changement de type de colonne pouvant perdre des valeurs, un changement de clé
  primaire, ou la suppression d'une contrainte CHECK ou EXCLUDE que la base de données possède. Elle
  écrit tout de même le fichier et se termine avec le code 0 : elle avertit donc sans refuser.
- Indique pour terminer les
  étapes suivantes : `cora db migrate`, et pour la première migration d'un projet, le
  `--baseline <version>` requis à la place par une base de données déjà initialisée par le démarrage. Une
  migration ultérieure ne reçoit aucune ligne de baseline, car définir un point de référence sur une migration destructive sauterait
  son `DROP`, et une exécution qui n'écrit aucune migration se contente de le mentionner.
- Écrit deux fichiers quand vous ajoutez une étiquette à un enum et l'utilisez dans le même changement :
  `<version>_<name>_enum_labels.sql`, puis le reste. PostgreSQL refuse une étiquette dans la
  transaction qui l'ajoute. Gardez les deux, dans cet ordre.

**Un CHECK ajouté par l'une de vos migrations est supprimé par la suivante.** `db generate`
calcule le diff entre vos fichiers de migration, pas avec la base de données, et Atlas n'a aucun moyen d'exclure un
objet de ce diff. Par conséquent, une contrainte CHECK ou EXCLUDE que vous avez rédigée à la main dans une
migration, et qu'aucune table ne peut déclarer, réapparaît sous la forme
`ALTER TABLE … DROP CONSTRAINT …` dans la migration suivante qu'il écrit, intégrée dans
la même instruction que le changement réel. Le rapport ci-dessus mentionne cette suppression lorsque
la base de données contient déjà la contrainte ; il ne la retire pas du
fichier. Supprimez la clause avant `cora db migrate`, ou laissez
`cora db migrate --refuse-destructive` s'interrompre dessus. `db push` lit la
base de données et conserve la contrainte.

Les migrations générées sont de simples fichiers SQL — vous pouvez les inspecter et les modifier avant de les appliquer.
Après une modification, mettez à jour la somme de contrôle dans `atlas.sum`. Sans cela, `cora db migrate` s'arrête, dit que le fichier a été modifié après sa génération et affiche cette commande. Ne l'exécutez que si aucune base de données n'a encore exécuté le fichier. Si l'une l'a déjà fait, remettez le fichier comme il était et écrivez le changement dans une nouvelle migration.

```bash
cd backend
pnpm exec atlas migrate hash --dir file://drizzle/migrations
```

## `cora db migrate`

Exécuter toutes les migrations en attente :

```bash
cora db migrate
```

**Ce qu'elle fait :**
- Lit `drizzle/migrations/` à la recherche des migrations non appliquées
- Les applique dans l'ordre à la base de données
- Suit les migrations qui ont été appliquées
- Estampille les
  politiques de sécurité au niveau des lignes comme le font `db push` et le démarrage du serveur, afin
  que le premier démarrage après une migration les laisse intactes au lieu de recréer chacune
  d'elles. Une migration ayant été rédigée à partir des tables de son époque, une politique n'est
  estampillée que lorsqu'elle correspond exactement à ce que sa règle produit actuellement : migrate la recrée
  à partir de sa règle sous un autre nom, dans une transaction qu'elle annule (rollback), et
  compare ce que Postgres a stocké, à la manière de `db push --dry-run`. Une politique qui
  diffère ne reçoit aucune estampille, et le démarrage suivant réapplique sa table
- Nomme chaque migration qu'elle n'a pas exécutée parce qu'elle est plus ancienne que la première exécutée
  par cette base de données. Un tel fichier n'est jamais exécuté ici. Renommez-le pour que sa version
  vienne en dernier, exécutez `atlas migrate hash` comme ci-dessus, puis migrez de nouveau

`--refuse-destructive`
la force plutôt à refuser. Elle effectue d'abord une simulation à blanc des migrations en attente. Si une
instruction détruit des données, selon la même vérification que celle employée par `db push` et `db generate`, elle
liste ces instructions et quitte avec le code 1. Elle n'applique rien, pas même les fichiers
précédant cette instruction. Sans ce flag, `db migrate` se comporte comme d'habitude et
applique chaque fichier en attente :

```bash
cora db migrate --refuse-destructive
```

Une migration qui reconstruit une colonne de recherche la supprime d'abord, ce flag refusera
donc également cette migration. Lisez la liste affichée, puis exécutez `cora db migrate`
sans le flag pour l'appliquer.

### Définir un point de référence pour une base de données déjà initialisée par Corabase

Chaque démarrage de Corabase s'assure du schéma, et `cora db push` l'applique directement. Ainsi, une base de données qui a déjà exécuté l'un ou l'autre possède déjà les tables et les types que la première migration créerait. Sur une telle base de données sans historique de migration, `cora db migrate` n'exécute rien : il nomme les tables déjà présentes ainsi que la commande à exécuter, avec une version préremplie. C'est celle qui précède la première migration, après la migration initiale, qui supprime, renomme, change un type ou écrit des lignes, car un démarrage ne le fait jamais, ou la plus récente si aucune migration ne le fait. Il n'enregistre pas la baseline automatiquement.

La migration ne présente aucune anomalie — la base de données a simplement été approvisionnée par un autre moyen. Enregistrez son état actuel une seule fois ; la même commande exécutera les migrations postérieures, et chaque appel ultérieur à `cora db migrate` fonctionnera normalement :

```bash
cora db migrate --baseline 20260906101530
```

La version correspond au préfixe numérique du fichier de migration qui décrit ce qui se trouve *actuellement* dans la base de données. Cette migration et tout ce qui la précède sont marqués comme appliqués ; tout ce qui suit est exécuté. Le démarrage ne supprime rien, ne renomme rien et n'écrit jamais de lignes : une migration qui le fait doit donc être exécutée. Définissez la baseline à la version qui la précède, sauf si cette base de données a déjà ce changement, par `cora db push` ou parce qu'elle a été mise en place après lui. Sur une base de données sur laquelle rien n'a jamais démarré, aucune baseline n'est nécessaire — migrez directement.

La même chose se produit plus tard dans le cycle habituel : modifiez une table pendant que `cora dev` tourne, et le démarrage ajoute la colonne avant que `cora db generate` n'écrive la migration qui l'ajoute, de sorte que `cora db migrate` s'arrête sur `column … already exists (42701)`. Définissez la baseline pour cette migration de la même manière. `--baseline` fonctionne sur une base de données qui enregistre déjà des migrations : elle marque tout jusqu'à la version spécifiée comme appliqué avec `atlas migrate set` et l'indique, ou signale qu'il n'y a rien à enregistrer si l'historique l'atteint déjà. Une version absente de `drizzle/migrations` est refusée avant toute exécution, en affichant les versions existantes.

## Renommer une colonne et garder ses données

`cora db push` et `cora db generate` comparent des noms. Une colonne renommée est pour eux une colonne supprimée
et une autre ajoutée, et les valeurs partent avec l'ancienne. Il y a trois façons de les garder.

**Laissez le nom dans la base de données.** Donnez à la colonne sa nouvelle clé et gardez l'ancien nom dans le
builder. Rien ne change dans la base, c'est donc sans risque pendant que des serveurs tournent :

```typescript
import { col, defineTable } from "@corabase/server/schema";

export const posts = defineTable("posts", {
    columns: {
        id: col.serial().primaryKey(),
        // `headline` in your code and the API, `title` in the database
        headline: col.text("title").notNull()
    },
    rls: "admin-only"
});
```

**Avec `cora db push`, renommez-la d'abord dans la base de données,** puis dans la table :

```sql
ALTER TABLE posts RENAME COLUMN title TO headline;
```

Faites-le avant d'enregistrer le fichier de la table, car `cora dev` ajoute la nouvelle colonne dès qu'il la lit.
Le push qui suit réécrit les index et les politiques de la colonne et ne supprime aucune donnée. Si la nouvelle
colonne est déjà là, copiez les valeurs, puis laissez le push supprimer l'ancienne :

```sql
UPDATE posts SET headline = title;
```

```bash
cora db push --allow-destructive
```

**Avec des migrations, modifiez le fichier.** `cora db generate` écrit ceci, et avertit que cela détruit des données :

```sql
ALTER TABLE "public"."posts" DROP COLUMN "title", ADD COLUMN "headline" text NOT NULL;
```

Remplacez cette instruction et laissez le reste du fichier tel quel :

```sql
ALTER TABLE "public"."posts" RENAME COLUMN "title" TO "headline";
```

Si l'instruction a d'autres clauses, gardez-les dans une instruction à part. Mettez ensuite à jour la somme de
contrôle, [comme ci-dessus](#cora-db-generate), et exécutez `cora db migrate` avant de déployer le nouveau serveur.
Un serveur qui démarre avant ajoute la nouvelle colonne, et le renommage s'arrête alors sur `already exists`. Un
index de l'ancienne colonne reste jusqu'à votre prochaine migration, qui le supprime.

Dès que la colonne est renommée dans la base, un serveur qui tourne encore avec l'ancien code échoue sur cette
table jusqu'à ce que le nouveau prenne le relais. Choisissez une heure calme, ou la première façon.

## Flux de travail en production

Le flux de travail sécurisé et examinable pour la production :

```bash
# 1. Edit a table in backend/schema/
# 2. Generate the Drizzle schema
cora schema generate

# 3. Generate SQL migration files
cora db generate

# 4. Review the generated SQL in backend/drizzle/migrations/
# 5. Commit the migration to version control
git add backend/drizzle/migrations/

# 6. Apply in production
#    A database Corabase has already booted needs a baseline the first time —
#    see "Baselining a database Corabase has already booted" above.
cora db migrate
```

## Prochaines étapes

- **[Génération de schéma](/docs/cli/schema)** — Le schéma Drizzle, `cora db push` et les commandes `cora schema`
- **[Commandes de base de données](/docs/cli/database)** — Sauvegardes, branches et déplacement d'une base de données
