---
sourceHash: 94fb8f0ba2c83e14
title: "Guida: Migrazione da Supabase"
sidebar_label: Migrazione da Supabase
description: "Sposta un progetto Supabase su Corabase: converti lo schema con un comando, copia account, righe e file mantenendo gli ID utente, porta le edge function ed effettua il deployment, tutto da CLI."
---

## Panoramica

Questa guida sposta un progetto Supabase (tabelle, row-level security, funzioni e
trigger SQL, utenti, bucket di storage, edge function) su un progetto Corabase,
prima in locale e poi su [Corabase Cloud](/docs/deployment/cloud/). Per continuare a
utilizzare il database Supabase invece di abbandonarlo, consulta
[Supabase](/docs/deployment/existing-database/#supabase) nella pagina relativa ai
database esistenti.

## 1. Converti lo schema

`cora migrate supabase` legge la tua cartella `supabase` e scrive un nuovo progetto
Corabase in `my-app`:

```bash
cora migrate supabase ./supabase my-app --dry-run   # the report only
cora migrate supabase ./supabase my-app
```

Se il database ha modifiche che non sono in nessuna migrazione, indica la sua stringa di
connessione al posto della cartella (dashboard di Supabase: Connect → Direct connection,
con il ruolo `postgres`). In entrambi i casi l'origine viene solo letta. La
[pagina del comando](/docs/cli/migrate-supabase/) elenca che cosa converte e come.

Gli ID restano `uuid` e gli account mantengono i propri. Nessuna tabella risulta più aperta
di prima: se una policy non si è potuta tradurre con esattezza, la sua tabella è chiusa a
tutti tranne agli amministratori.

## 2. Leggi il report

`my-app/SUPABASE-MIGRATION.md` elenca sotto "Needs a person" ciò che resta chiuso o
disattivato finché non decidi: scrivi le regole che quelle tabelle devono avere e porta le funzioni che usavano gli
schemi propri di Supabase o `pg_net` (per queste è più indicata una
[custom function](/docs/backend/custom-functions/)).

La sezione "Next steps" contiene i comandi dei passaggi 3 e 4 con i tuoi schemi e trigger.
Se differiscono da questa pagina, esegui quelli del report.

## 3. Crea il nuovo database

```bash
cd my-app
pnpm install
cora db push
```

Senza `DATABASE_URL`, il comando usa il database di sviluppo del progetto. Impostala su un
database nuovo e vuoto quando ti trasferisci lì, e mai su quello di Supabase: un push
modifica il database che riceve.

Il push crea le tabelle, esegue i file SQL in `backend/sql`, poi crea le policy. Usalo la
prima volta, non `cora db generate` e `cora db migrate`: una migrazione non esegue
`backend/sql`.

Una funzione che il browser richiamava con `supabase.rpc('fn')` viene dichiarata con
[`defineRpc`](/docs/backend/rpc/), accanto alle tabelle. Viene quindi esposta all'endpoint
`POST /api/rpc/<name>` ed eseguita con l'identità del chiamante sotto row-level security, quindi una
funzione `SECURITY DEFINER` si comporta esattamente come su Supabase:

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

Solo le funzioni dichiarate sono invocabili, e ciascuna funzione `public` è soggetta a rate limit.
Una funzione che esegue scritture richiede `write: true`.

## 4. Copia i dati, mantenendo gli ID utente

Mantieni gli ID utente di Supabase, in modo che ogni `owner_id` continui a puntare al relativo utente:
importa prima gli utenti, con i loro ID, e successivamente le tabelle dell'applicazione.
`cora users import` crea gli account con gli ID che avevano in precedenza, con i relativi
hash delle password di Supabase quando passi `--password-hashes bcrypt`, non invia
email e salta gli account il cui ID o la cui email sono già presenti, permettendo quindi di rieseguire
il comando. Raggiunge Corabase Cloud come ogni altro comando `cora users`
(`--project <slug>`, oppure `--cloud` in una directory collegata).

```bash
SUPABASE_DB_URL="postgresql://postgres:<password>@db.<project-ref>.supabase.co:5432/postgres"
psql "$SUPABASE_DB_URL" -c "\copy (select id, email, created_at, email_confirmed_at is not null as email_verified, encrypted_password from auth.users where deleted_at is null and (banned_until is null or banned_until < now()) and coalesce(email, '') <> '') to users.csv csv header"
cora users import users.csv --password-hashes bcrypt --dry-run
cora users import users.csv --password-hashes bcrypt
rm users.csv
```

Segnala ciascun account come creato, saltato o non riuscito con la relativa motivazione, ed
esce con codice 1 se uno qualsiasi fallisce. Consulta [Importing accounts](/docs/cli/project/#importing-accounts)
per le colonne che legge (anche `display_name` e `roles`).

Quindi le tabelle dell'applicazione, usando `pg_dump` verso la sorgente e la
destinazione. `TARGET_URL` è la stringa di connessione del nuovo database: la tua
`DATABASE_URL`, oppure su Corabase Cloud la `connectionString` che
`cora cloud db connect --reveal` stampa durante l'esecuzione.

L'esportazione esclude gli account bloccati, eliminati, ospiti o senza email: una volta
importato, un account bloccato potrebbe accedere di nuovo. I primi due comandi qui sotto
li aggiungono disattivati, così le righe che puntano a loro vengono caricate. Un account
senza email riceve un indirizzo segnaposto. `cora users update <id> --enable` ne attiva uno.

```bash
SUPABASE_DB_URL="postgresql://postgres:<password>@db.<project-ref>.supabase.co:5432/postgres"
TARGET_URL="postgresql://…"   # the new database: your DATABASE_URL, or the tunnel's URL on Corabase Cloud
psql "$SUPABASE_DB_URL" -Atc "select format('insert into cora.users (id, email, created_at, email_verified, disabled_at) values (%L, %L, %L, %L, now());', id, coalesce(nullif(email, ''), id || '@anonymous.local'), coalesce(created_at, now()), email_confirmed_at is not null) from auth.users where not (deleted_at is null and (banned_until is null or banned_until < now()) and coalesce(email, '') <> '')" > left-out.sql
psql "$TARGET_URL" -v ON_ERROR_STOP=1 --single-transaction -f left-out.sql
pg_dump "$SUPABASE_DB_URL" --data-only --rows-per-insert=500 --schema=public --no-owner > data.sql
psql "$TARGET_URL" -v ON_ERROR_STOP=1 --single-transaction -f data.sql -c "reset all"
```

Le password vengono trasferite sotto forma di hash. Supabase memorizza bcrypt in
`auth.users.encrypted_password`, quindi ogni utente accede con la password già
in suo possesso, con lo stesso ID di prima, e il primo accesso sostituisce
l'hash con quello proprietario di Corabase. Un account che non aveva password (magic link, un
provider) ha un `encrypted_password` vuoto e accede nello stesso modo di prima. Escludi
la colonna e il flag per importare senza password: quegli utenti accederanno
con magic link, codice email o reimpostazione della password.

## 5. Storage

Un bucket pubblico di Supabase corrisponde a una sorgente di [storage](/docs/backend/storage/)
con percorsi sotto `public/`, che vengono serviti senza token. Copia gli oggetti
con un qualsiasi client S3, mantenendo le rispettive chiavi.

## 6. Edge function

Una edge function Deno diventa una [custom function](/docs/backend/custom-functions/)
in `backend/functions/`. Le sostituzioni consuete:

| Supabase | Corabase |
|---|---|
| `Deno.serve(handler)` | `defineFunction((app) => app.post("/", handler))` |
| `Deno.env.get("X")` | `requireEnv(c, "X")` all'interno dell'handler |
| `createClient(url, serviceRoleKey)` | `corabase.dataAsAdmin` o `corabase.sql` sul server |
| a client with the user's JWT | `getSql(c)`: SQL come chiamante, sotto row-level security |
| `EdgeRuntime.waitUntil(p)` | `waitUntil(c, p)` ([operazioni in background](/docs/backend/background-work/)) |

Supabase consente l'esecuzione di una edge function per 150 s; il valore predefinito di Corabase è 30 s. Una
funzione che chiama un LLM dichiara il proprio timeout, che il server limita a
`CORABASE_FUNCTIONS_MAX_TIMEOUT_MS` (300 s per impostazione predefinita):

```ts
export default defineFunction((app) => {
    app.post("/", handler);
}, { timeoutMs: 150_000 });
```

Passa `getSignal(c)` alla `fetch` che chiama il modello, in modo che la chiamata si interrompa
quando termina la richiesta. Consulta [il timeout specifico di una funzione](/docs/backend/custom-functions/#timeouts-and-rate-limits).

## 7. Email di accesso

L'accesso tramite magic link e codice email richiede un servizio email. Imposta `SMTP_HOST`,
`SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` e `SMTP_FROM` (`cora cloud env set`
su Cloud). Senza queste variabili, la route risponde 503 e `cora cloud status`
segnala `blockedOn: email_not_configured`.

## 8. Deploy

```bash
cora cloud projects create --name my-app --link
cora cloud deploy
```

Il deploy applica `backend/sql` esattamente come fa `cora db push`: il bundle include
i file, e l'avvio della nuova revisione esegue ogni file nuovo o modificato una sola volta, dopo
le tabelle e prima delle policy. Se un file fallisce, blocca l'avvio e indica
il nome del file, così che un errore si manifesti durante il deploy e non in un'app già in esecuzione.
