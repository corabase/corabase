---
sourceHash: 38bd0b725e2a9dc9
title: "CLI : Migrer depuis Supabase"
sidebar_label: Migrer depuis Supabase
description: "cora migrate supabase transforme une base de données Supabase ou un dossier supabase/migrations en projet Corabase : tables, politiques, comptes, buckets, fonctions et déclencheurs, avec un rapport de ce qui demande une intervention humaine."
---

## Vue d'ensemble

`cora migrate supabase` lit le schéma d'un projet Supabase et en écrit un projet
Corabase, avec un rapport de ce qui a été converti, de ce qui demande une intervention
humaine et de ce qui n'a pas pu être repris.

```bash
cora migrate supabase ./supabase my-app --dry-run
```

```bash
cora migrate supabase ./supabase my-app
```

Il convertit le schéma. Les comptes, les lignes et les fichiers ne sont pas copiés ; la
[recette de migration](/docs/recipes/migrate-from-supabase/) couvre ces étapes, les edge
functions et le déploiement.

## La source

Le premier argument est l'un des suivants :

- **Un dossier `supabase` ou `supabase/migrations`.** Les migrations s'exécutent dans un
  Postgres à l'intérieur du processus de la commande, et `config.toml` indique quels
  schémas l'API servait et quels buckets existent. `seed.sql` n'est pas lu. Une migration
  qui échoue arrête la commande en donnant son fichier et sa ligne, et rien n'est écrit.
- **Une chaîne de connexion**, avec le rôle `postgres`. Utilisez-la quand la base de
  données contient des changements qu'aucune migration ne porte. La connexion est chiffrée,
  sauf si l'URL dit `sslmode=disable` ou désigne cette machine. Supabase signe ses propres
  certificats : l'un d'eux n'est donc vérifié qu'avec
  `sslmode=verify-full&sslrootcert=<file>`.

La source est seulement lue. Une base de données reçoit une seule transaction en lecture
seule, qui est annulée.

Le second argument est le dossier du projet (`./corabase-app` par défaut). S'il est
nouveau, il est d'abord généré. Dans un projet Corabase existant, les nouveaux fichiers
sont ajoutés. Les fichiers de comptes, de stockage et de ressources écrits par `cora init`
sont remplacés si personne ne les a modifiés. Si un autre fichier existe déjà avec un
contenu différent, la commande le nomme et n'écrit rien, sauf si vous passez `--force`, qui
garde votre version sous le nom `<file>.before-migration`. Un `.env` existant n'est jamais
modifié.

## Options

| Option | Ce qu'elle fait |
|---|---|
| `--dry-run` | Affiche le rapport et n'écrit rien |
| `--json` | Affiche le rapport sous forme d'un seul document JSON |
| `--force` | Remplace les fichiers que le projet a déjà, en gardant une copie de chacun. `backend/schema/index.ts` est fusionné, pas remplacé |
| `--expose-schema <name>` | Laisse les requêtes atteindre aussi les tables de ce schéma, sous leurs politiques. Répétez-la pour plusieurs schémas |

La commande se termine avec le code 0 quand elle a écrit le projet (ou, avec `--dry-run`,
l'a planifié), même s'il reste des choses à faire à la main. Un script lit `items` dans
`--json` et cherche un `outcome` de `needs-a-person` ou `not-carried`. Elle se termine avec
le code 1 quand rien n'a été écrit.

## Ce qu'elle écrit

| Dans Supabase | Dans le projet |
|---|---|
| Tables, relations, contraintes check, index simples | `backend/schema/<table>.ts` |
| Politiques | le `rls` de la table |
| `auth.users` | une table de comptes : `cora.users`, ou `cora.auth_users` quand la source a une table nommée `users` |
| Fonctions et déclencheurs | `backend/sql/10-functions.sql` et `20-triggers.sql` |
| Autres index, contraintes `EXCLUDE`, clés étrangères sur plusieurs colonnes, valeurs par défaut qui appellent une fonction | `backend/sql/30-constraints.sql` |
| Désactiver puis réactiver les déclencheurs repris autour du chargement des lignes | `scripts/before-rows.sql` et `after-rows.sql` |
| Buckets, et politiques sur `storage.objects` | `backend/resources.ts` et `backend/storage.ts` |
| Ce qui doit être porté à la main | `backend/sql/_drafts.sql`, mis en commentaire |
| Le rapport | `SUPABASE-MIGRATION.md` |

Les identifiants restent des `uuid`, et les comptes gardent les leurs. Là où une politique ou
une fonction appelle `auth.uid()`, elle appelle à la place `supabase.uid()` : une fonction
qui appartient au projet, dans `backend/sql/00-supabase.sql`, et qui renvoie `NULL` pour un
appelant déconnecté, comme celle de Supabase. Le schéma `supabase` et ses fonctions sont à
vous : gardez-les, renommez-les, ou supprimez-les une fois qu'aucune politique ne les
utilise.

## Règles d'accès

Aucune table ne devient plus ouverte aux utilisateurs qu'elle ne l'était. Quand la commande
ne peut pas traduire une politique exactement, elle la liste avec son SQL et ferme la table
(`rls: "admin-only"`) : les administrateurs et le code du serveur lui-même y accèdent, et
personne d'autre tant que vous n'avez pas écrit ses règles.

Une table est fermée quand :

- une politique lit une revendication du jeton que Corabase ne porte pas, comme
  `app_metadata` ;
- une politique appelle une fonction qui est retenue, ou lit une table dont ses appelants
  ne peuvent plus voir les lignes ;
- ses privilèges sont accordés colonne par colonne ;
- la sécurité au niveau des lignes était désactivée, ou activée sans aucune politique ;
- son schéma n'était pas servi par l'API, et `--expose-schema` ne le nomme pas.

Quand un déclencheur qui protège une table n'est pas repris, les opérations qu'il protégeait
sont laissées hors des règles de la table.

Les administrateurs sont une nouveauté : le rôle `admin` de Corabase lit et écrit toutes les
tables, y compris celles qui sont fermées. Aucun compte importé ne reçoit ce rôle.

Une politique qui utilise `auth.email()` n'admet un appelant qu'une fois son adresse
vérifiée, et jamais un invité : n'importe qui peut s'inscrire avec une adresse qui n'est pas
la sienne. Un compte importé garde l'état qu'il avait.

Quand la source ne dit pas quels schémas son API servait, la commande suppose `public` et le
rapport le signale.

## Ce qui demande une intervention humaine

- **Les fonctions** qui utilisent les schémas propres à Supabase (`auth.users`, `net`,
  `vault`), testent le rôle de base de données avec `current_user`, ou lisent d'autres
  revendications du jeton.
- **Les déclencheurs sur `auth.users`**, comme celui qui crée un profil. Activez-le une fois
  les comptes importés, ou écrivez-le sous forme de
  [hook d'authentification](/docs/backend/hooks/).
- **Les fonctions que l'application appelait avec `supabase.rpc()`**. Déclarez chacune avec
  [`defineRpc`](/docs/backend/rpc/).
- **Les vues, les tâches planifiées et les edge functions.** Elles sont listées, pas
  converties.
- **Les politiques de stockage** qui testent autre chose que le bucket et un dossier au nom
  de l'appelant. Ce qu'elles autorisaient est réservé aux administrateurs.
- **Les buckets privés avec des fichiers sous `public/`.** Corabase sert à tout le monde une
  clé qui commence par `public/`, dans chaque bucket. Déplacez ces fichiers avant de les
  copier. Le rapport les compte quand il lit une base de données en service.
- **Les comptes bannis, supprimés, d'invités ou sans e-mail.** Les étapes du rapport les
  ajoutent désactivés, afin que les lignes qui pointent vers eux se chargent. Un compte sans
  e-mail reçoit une adresse provisoire. `cora users update <id> --enable` en active un.
- **Les seconds facteurs**, qui ne sont pas importés : un tel compte se connecte sans second
  facteur jusqu'à ce que son propriétaire le configure de nouveau.
- **Les tables où l'on peut ajouter sans pouvoir lire**, comme un formulaire de contact,
  demandent une option dans votre application. Ajoutez la ligne avec `returning: false`
  ([`Prefer: return=minimal`](/docs/backend/writes/#tables-a-caller-may-add-to-and-not-read)
  en REST). Si on lui demande la nouvelle ligne, l'API refuse l'insertion, parce que
  l'appelant n'a pas le droit de la lire. Sur Supabase, c'est `.insert()` sans `.select()`.
- **Les limites de taille et de type de fichier des buckets**, et les clés étrangères
  différables.

Les valeurs qui ressemblent à des identifiants secrets sont retirées de chaque fichier et du
rapport : les formats de clés connus, et ce qui suit un en-tête, une variable ou un
paramètre d'URL au nom évocateur (`Authorization`, `apikey`, `…_token`, `…_secret`). Un
secret qui ressemble à un mot ordinaire peut passer au travers : lisez donc le rapport avant
de le partager.

Sont listés comme non repris : les tables sans clé primaire, les partitions, une table
nommée `index`, la seconde de deux tables dont les noms ne diffèrent que par le schéma ou la
casse, et les politiques sur `realtime.messages`.

## Ensuite

Lisez « Needs a person » dans le rapport, installez les dépendances, et faites un push vers
une nouvelle base de données :

```bash
cora db push
```

Utilisez `cora db push` la première fois, et non `cora db generate` et `cora db migrate`. Une
migration n'exécute pas `backend/sql`, et des politiques peuvent appeler des fonctions qui
s'y trouvent.

Suivez ensuite « Next steps » dans le rapport. Vous y trouverez les commandes pour les comptes
et les lignes, avec chaque schéma qui a des tables. Les lignes se chargent dans une seule
transaction, avec les déclencheurs repris désactivés. Les commandes fonctionnent aussi sur la
base de données de développement gérée, et `cora db url` affiche l'adresse dont elles ont
besoin.

Ne faites jamais pointer `DATABASE_URL` vers la base de données Supabase : un push modifie la
base de données qu'on lui donne.

## Prochaines étapes

- **[Migrer depuis Supabase](/docs/recipes/migrate-from-supabase/)** : copier les comptes, les lignes et les fichiers (à partir de l'étape 4), porter les edge functions, déployer
- **[Sécurité au niveau des lignes](/docs/collections/security-rules/)** : écrire les règles d'une table que la migration a fermée
- **[Procédures distantes](/docs/backend/rpc/)** : appeler depuis l'application une fonction SQL reprise
