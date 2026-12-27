---
sourceHash: 94fb8f0ba2c83e14
title: "Recette : Migrer depuis Supabase"
sidebar_label: Migrer depuis Supabase
description: "Transférez un projet Supabase vers Corabase : convertissez le schéma en une commande, copiez les comptes, les lignes et les fichiers en conservant les identifiants d'utilisateurs, portez les edge functions et déployez, le tout depuis le CLI."
---

## Vue d'ensemble

Ce guide permet de migrer un projet Supabase (tables, sécurité au niveau des lignes (row-level security), fonctions et déclencheurs SQL, utilisateurs, buckets de stockage, edge functions) vers un projet Corabase, d'abord en local puis sur [Corabase Cloud](/docs/deployment/cloud/). Pour continuer à fonctionner sur la base de données Supabase au lieu de la quitter, consultez [Supabase](/docs/deployment/existing-database/#supabase) sur la page consacrée aux bases de données existantes.

## 1. Convertir le schéma

`cora migrate supabase` lit votre dossier `supabase` et écrit un nouveau projet Corabase dans `my-app` :

```bash
cora migrate supabase ./supabase my-app --dry-run   # the report only
cora migrate supabase ./supabase my-app
```

Si la base de données contient des changements absents des migrations, donnez sa chaîne de connexion à la place du dossier (tableau de bord de Supabase : Connect → Direct connection, avec le rôle `postgres`). Dans les deux cas, la source est seulement lue. La [page de la commande](/docs/cli/migrate-supabase/) détaille ce qu'elle convertit et comment.

Les identifiants restent des `uuid`, et les comptes gardent les leurs. Aucune table n'est plus ouverte qu'avant : si une politique n'a pas pu être traduite exactement, sa table est fermée à tous sauf aux administrateurs.

## 2. Lire le rapport

`my-app/SUPABASE-MIGRATION.md` liste sous « Needs a person » ce qui reste fermé ou désactivé jusqu'à votre décision : écrivez les règles que ces tables doivent avoir, et portez les fonctions qui utilisaient les schémas propres à Supabase ou `pg_net` (une [fonction personnalisée](/docs/backend/custom-functions/) leur convient mieux).

Sa section « Next steps » contient les commandes des étapes 3 et 4 avec vos propres schémas et déclencheurs. Si elles diffèrent de cette page, exécutez celles du rapport.

## 3. Créer la nouvelle base de données

```bash
cd my-app
pnpm install
cora db push
```

Sans `DATABASE_URL`, la commande utilise la base de développement propre au projet. Donnez-lui une base de données neuve et vide au moment d'y passer, et jamais celle de Supabase : un push modifie la base de données qu'il reçoit.

Le push crée les tables, exécute les fichiers SQL de `backend/sql`, puis crée les politiques. Utilisez-le la première fois, et non `cora db generate` et `cora db migrate` : une migration n'exécute pas `backend/sql`.

Une fonction que le navigateur appelait avec `supabase.rpc('fn')` est déclarée avec [`defineRpc`](/docs/backend/rpc/), aux côtés des tables. Elle est ensuite servie sur `POST /api/rpc/<name>` et s'exécute en tant qu'appelant sous la sécurité au niveau des lignes, de sorte qu'une fonction `SECURITY DEFINER` se comporte comme elle le faisait sur Supabase :

```ts
// backend/schema/rpc.ts, exported from backend/schema/index.ts
import { defineRpc, json } from "@corabase/server/schema";

export const getPublicProposal = defineRpc("get_public_proposal", {
    access: "public",                         // supabase's anon key; "authenticated" for signed-in only
    args: { token: json.string().required() } // validated before the function runs
});
```

```ts
// in the browser: supabase.rpc("get_public_proposal", { token })
const proposal = await corabase.rpc("get_public_proposal", { token });
```

Seules les fonctions déclarées peuvent être appelées, et chaque fonction `public` fait l'objet d'une limitation de débit. Celles qui effectuent des écritures nécessitent `write: true`.

## 4. Copier les données en conservant les identifiants d'utilisateurs

Conservez les identifiants d'utilisateurs Supabase afin que chaque `owner_id` pointe toujours vers son utilisateur : importez d'abord les utilisateurs avec leurs identifiants, puis les tables applicatives. `cora users import` crée les comptes sous les identifiants qu'ils avaient, avec leurs hachages de mot de passe Supabase lorsque vous transmettez `--password-hashes bcrypt`, n'envoie aucun e-mail et ignore les comptes dont l'identifiant ou l'e-mail est déjà présent, ce qui permet de réexécuter la commande. Elle contacte Corabase Cloud comme toute autre commande `cora users` (`--project <slug>`, ou `--cloud` dans un répertoire lié).

```bash
SUPABASE_DB_URL="postgresql://postgres:<password>@db.<project-ref>.supabase.co:5432/postgres"
psql "$SUPABASE_DB_URL" -c "\copy (select id, email, created_at, email_confirmed_at is not null as email_verified, encrypted_password from auth.users where deleted_at is null and (banned_until is null or banned_until < now()) and coalesce(email, '') <> '') to users.csv csv header"
cora users import users.csv --password-hashes bcrypt --dry-run
cora users import users.csv --password-hashes bcrypt
rm users.csv
```

La commande indique pour chaque compte s'il a été créé, ignoré ou s'il a échoué avec la raison associée, et renvoie le code de sortie 1 en cas d'échec. Consultez [Importation de comptes](/docs/cli/project/#importing-accounts) pour connaître les colonnes prises en charge (`display_name` et `roles` également).

Ensuite, importez les tables applicatives à l'aide de `pg_dump` entre la source et la cible. `TARGET_URL` est la chaîne de connexion de la nouvelle base de données : votre `DATABASE_URL`, ou sur Corabase Cloud la valeur `connectionString` affichée par `cora cloud db connect --reveal` pendant son exécution.

L'export laisse de côté les comptes bannis, supprimés, invités ou sans e-mail : une fois importé, un compte banni pourrait se reconnecter. Les deux premières commandes ci-dessous les ajoutent désactivés, afin que les lignes qui pointent vers eux se chargent. Un compte sans e-mail reçoit une adresse provisoire. `cora users update <id> --enable` active un compte.

```bash
SUPABASE_DB_URL="postgresql://postgres:<password>@db.<project-ref>.supabase.co:5432/postgres"
TARGET_URL="postgresql://…"   # the new database: your DATABASE_URL, or the tunnel's URL on Corabase Cloud
psql "$SUPABASE_DB_URL" -Atc "select format('insert into cora.users (id, email, created_at, email_verified, disabled_at) values (%L, %L, %L, %L, now());', id, coalesce(nullif(email, ''), id || '@anonymous.local'), coalesce(created_at, now()), email_confirmed_at is not null) from auth.users where not (deleted_at is null and (banned_until is null or banned_until < now()) and coalesce(email, '') <> '')" > left-out.sql
psql "$TARGET_URL" -v ON_ERROR_STOP=1 --single-transaction -f left-out.sql
pg_dump "$SUPABASE_DB_URL" --data-only --rows-per-insert=500 --schema=public --no-owner > data.sql
psql "$TARGET_URL" -v ON_ERROR_STOP=1 --single-transaction -f data.sql -c "reset all"
```

Les mots de passe sont transférés sous forme de hachages. Supabase stocke bcrypt dans `auth.users.encrypted_password`, ainsi chaque utilisateur se connecte avec son mot de passe existant, sous le même identifiant qu'auparavant, et sa première connexion remplace le hachage par celui de Corabase. Un compte sans mot de passe (magic link, fournisseur tiers) possède un champ `encrypted_password` vide et se connecte de la même manière qu'auparavant. Omettez la colonne et l'option pour importer sans mots de passe : ces utilisateurs se connecteront alors par magic link, code par e-mail ou réinitialisation de mot de passe.

## 5. Stockage

Un bucket Supabase public correspond à une source de [stockage](/docs/backend/storage/) dont les chemins sont situés sous `public/`, qui sont servis sans jeton. Copiez les objets à l'aide de n'importe quel client S3, en conservant leurs clés.

## 6. Edge functions

Une edge function Deno devient une [fonction personnalisée](/docs/backend/custom-functions/) dans `backend/functions/`. Voici les équivalences habituelles :

| Supabase | Corabase |
|---|---|
| `Deno.serve(handler)` | `defineFunction((app) => app.post("/", handler))` |
| `Deno.env.get("X")` | `requireEnv(c, "X")` à l'intérieur du gestionnaire |
| `createClient(url, serviceRoleKey)` | `corabase.dataAsAdmin` ou `corabase.sql` sur le serveur |
| un client avec le JWT de l'utilisateur | `getSql(c)` : SQL en tant qu'appelant, sous la sécurité au niveau des lignes |
| `EdgeRuntime.waitUntil(p)` | `waitUntil(c, p)` ([tâches d'arrière-plan](/docs/backend/background-work/)) |

Supabase autorise une durée d'exécution de 150 s pour une edge function ; la valeur par défaut de Corabase est de 30 s. Une fonction qui appelle un LLM déclare son propre délai d'expiration (timeout), plafonné par le serveur à `CORABASE_FUNCTIONS_MAX_TIMEOUT_MS` (300 s par défaut) :

```ts
export default defineFunction((app) => {
    app.post("/", handler);
}, { timeoutMs: 150_000 });
```

Transmettez `getSignal(c)` au `fetch` qui appelle le modèle, afin que l'appel s'interrompe lorsque la requête s'arrête. Consultez [le timeout propre d'une fonction](/docs/backend/custom-functions/#timeouts-and-rate-limits).

## 7. E-mail de connexion

La connexion par magic link et par code envoyé par e-mail nécessite un service de messagerie. Définissez `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` et `SMTP_FROM` (`cora cloud env set` sur le Cloud). Sans ces variables, la route renvoie un code 503, et `cora cloud status` indique `blockedOn: email_not_configured`.

## 8. Déploiement

```bash
cora cloud projects create --name my-app --link
cora cloud deploy
```

Le déploiement applique `backend/sql` de la même manière que `cora db push` : le bundle inclut les fichiers, et le démarrage de la nouvelle révision exécute chaque fichier nouveau ou modifié une seule fois, après les tables et avant les politiques. Un fichier qui échoue interrompt le démarrage et est explicitement nommé, ce qui permet de détecter une erreur dès le déploiement plutôt que sur une application en production.
