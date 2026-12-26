---
sourceHash: 38bd0b725e2a9dc9
title: "CLI: Migrare da Supabase"
sidebar_label: Migrare da Supabase
description: "cora migrate supabase trasforma un database Supabase o una cartella supabase/migrations in un progetto Corabase: tabelle, policy, account, bucket, funzioni e trigger, con un report di ciò che richiede un intervento umano."
---

## Panoramica

`cora migrate supabase` legge lo schema di un progetto Supabase e ne ricava un progetto
Corabase, con un report di ciò che è stato convertito, di ciò che richiede un intervento
umano e di ciò che non è stato possibile riportare.

```bash
cora migrate supabase ./supabase my-app --dry-run
```

```bash
cora migrate supabase ./supabase my-app
```

Converte lo schema. Account, righe e file non vengono copiati; se ne occupa la
[guida alla migrazione](/docs/recipes/migrate-from-supabase/), insieme alle edge function e al
deploy.

## La sorgente

Il primo argomento è uno dei seguenti:

- **Una cartella `supabase` o `supabase/migrations`.** Le migrazioni vengono eseguite in un
  Postgres interno al processo del comando, e `config.toml` dice quali schemi serviva l'API e
  quali bucket esistono. `seed.sql` non viene letto. Una migrazione che non va a buon fine
  ferma il comando indicando file e riga, e non viene scritto nulla.
- **Una stringa di connessione**, con il ruolo `postgres`. Usala quando il database contiene
  modifiche che nessuna migrazione riporta. La connessione è cifrata, a meno che l'URL dica
  `sslmode=disable` o indichi questa macchina. Supabase firma da sé i propri certificati,
  quindi un certificato viene verificato solo con `sslmode=verify-full&sslrootcert=<file>`.

La sorgente viene solo letta. Un database riceve una singola transazione di sola lettura, che
viene annullata.

Il secondo argomento è la directory del progetto (`./corabase-app` se non lo indichi). Se è
nuova, viene prima generata. In un progetto Corabase esistente vengono aggiunti i nuovi file. I
file di account, storage e risorse scritti da `cora init` vengono sostituiti se nessuno li ha
modificati. Se un altro file esiste già con contenuti diversi, il comando lo nomina e non scrive
nulla, a meno che tu passi `--force`, che conserva la tua versione come
`<file>.before-migration`. Un `.env` esistente non viene mai modificato.

## Opzioni

| Opzione | Cosa fa |
|---|---|
| `--dry-run` | Stampa il report e non scrive nulla |
| `--json` | Stampa il report come un unico documento JSON |
| `--force` | Sostituisce i file che il progetto ha già, conservando una copia di ciascuno. `backend/schema/index.ts` viene unito, non sostituito |
| `--expose-schema <name>` | Permette alle richieste di raggiungere anche le tabelle di questo schema, sotto le loro policy. Ripetila per indicarne più di uno |

Il comando esce con 0 quando ha scritto il progetto (o, con `--dry-run`, lo ha pianificato),
anche se resta qualcosa da fare a mano. Uno script legge `items` in `--json` e cerca un
`outcome` di `needs-a-person` o `not-carried`. Esce con 1 quando non è stato scritto nulla.

## Cosa scrive

| In Supabase | Nel progetto |
|---|---|
| Tabelle, relazioni, check, indici semplici | `backend/schema/<table>.ts` |
| Policy | l'`rls` della tabella |
| `auth.users` | una tabella degli account: `cora.users`, o `cora.auth_users` quando la sorgente ha una tabella chiamata `users` |
| Funzioni e trigger | `backend/sql/10-functions.sql` e `20-triggers.sql` |
| Altri indici, vincoli `EXCLUDE`, foreign key su più colonne, valori predefiniti che chiamano una funzione | `backend/sql/30-constraints.sql` |
| Disattivare e riattivare i trigger riportati attorno al caricamento delle righe | `scripts/before-rows.sql` e `after-rows.sql` |
| Bucket, e le policy su `storage.objects` | `backend/resources.ts` e `backend/storage.ts` |
| Ciò che va portato a mano | `backend/sql/_drafts.sql`, commentato |
| Il report | `SUPABASE-MIGRATION.md` |

Gli id restano `uuid`, e gli account mantengono quelli che avevano. Dove una policy o una
funzione chiama `auth.uid()`, chiama invece `supabase.uid()`: una funzione che appartiene al
progetto, in `backend/sql/00-supabase.sql`, e che restituisce `NULL` per un chiamante non
autenticato, come quella di Supabase. Lo schema `supabase` e le sue funzioni sono tuoi: tienili,
rinominali, o eliminali quando nessuna policy li usa più.

## Regole di accesso

Nessuna tabella diventa più aperta agli utenti di quanto fosse. Quando il comando non riesce a
tradurre una policy con esattezza, la elenca con il suo SQL e chiude la tabella
(`rls: "admin-only"`): la raggiungono gli amministratori e il codice del server stesso, e nessun
altro finché non ne scrivi le regole.

Una tabella viene chiusa quando:

- una policy legge un claim del token che Corabase non porta, come `app_metadata`;
- una policy chiama una funzione che è stata trattenuta, o legge una tabella le cui righe non
  sono più visibili ai suoi chiamanti;
- i suoi privilegi sono concessi colonna per colonna;
- la row-level security era disattivata, o attiva senza alcuna policy;
- il suo schema non era servito dall'API, e `--expose-schema` non lo nomina.

Quando un trigger che protegge una tabella non viene riportato, le operazioni che proteggeva
restano fuori dalle regole della tabella.

Gli amministratori sono una novità: il ruolo `admin` di Corabase legge e scrive ogni tabella,
comprese quelle chiuse. A nessun account importato viene dato quel ruolo.

Una policy che usa `auth.email()` ammette un chiamante solo quando il suo indirizzo è verificato,
e mai un ospite: chiunque può registrarsi con un indirizzo che non è suo. Un account importato
mantiene lo stato che aveva.

Quando la sorgente non dice quali schemi serviva la sua API, il comando presume `public` e il
report lo segnala.

## Cosa richiede un intervento umano

- **Le funzioni** che usano gli schemi propri di Supabase (`auth.users`, `net`, `vault`),
  controllano il ruolo del database con `current_user` o leggono altri claim del token.
- **I trigger su `auth.users`**, come quello che crea un profilo. Attivalo dopo aver importato gli
  account, oppure scrivilo come [hook di autenticazione](/docs/backend/hooks/).
- **Le funzioni che l'app chiamava con `supabase.rpc()`**. Dichiara ciascuna con
  [`defineRpc`](/docs/backend/rpc/).
- **Viste, job pianificati ed edge function.** Vengono elencati, non convertiti.
- **Le policy di storage** che controllano più del bucket e di una cartella con il nome del
  chiamante. Ciò che permettevano è riservato agli amministratori.
- **I bucket privati con file sotto `public/`.** Corabase serve a chiunque una chiave che inizia
  con `public/`, in ogni bucket. Sposta quei file prima di copiarli. Il report li conta quando
  legge un database attivo.
- **Gli account bannati, eliminati, ospiti o senza email.** I passaggi del report li portano
  dentro disattivati, così le righe che puntano a loro si caricano. Uno senza email riceve un
  indirizzo provvisorio. `cora users update <id> --enable` ne attiva uno.
- **I secondi fattori**, che non vengono importati: un account del genere accede senza secondo
  fattore finché il suo proprietario non lo configura di nuovo.
- **Le tabelle a cui si può aggiungere ma che non si possono leggere**, come un modulo di
  contatto, richiedono un'opzione nella tua app. Aggiungi la riga con `returning: false`
  ([`Prefer: return=minimal`](/docs/backend/writes/#tables-a-caller-may-add-to-and-not-read) via
  REST). Se le viene chiesta la nuova riga, l'API rifiuta l'inserimento, perché il chiamante non
  può leggerla. Su Supabase è `.insert()` senza `.select()`.
- **I limiti di dimensione e di tipo dei file nei bucket**, e le foreign key differibili.

I valori che sembrano credenziali vengono rimossi da ogni file e dal report: i formati di chiave
noti, e ciò che segue un header, una variabile o un parametro dell'URL con un nome che ne indica
una (`Authorization`, `apikey`, `…_token`, `…_secret`). Una credenziale che sembra una parola
qualunque può sfuggire, quindi leggi il report prima di condividerlo.

Sono elencati come non riportati: le tabelle senza chiave primaria, le partizioni, una tabella
chiamata `index`, la seconda di due tabelle i cui nomi differiscono solo per lo schema o per le
maiuscole, e le policy su `realtime.messages`.

## Dopo

Leggi "Needs a person" nel report, installa le dipendenze ed esegui il push su un nuovo database:

```bash
cora db push
```

La prima volta usa `cora db push`, non `cora db generate` e `cora db migrate`. Una migrazione non
esegue `backend/sql`, e le policy possono chiamare funzioni che stanno lì.

Segui poi "Next steps" nel report. Contiene i comandi per gli account e le righe, con ogni schema
che ha tabelle. Le righe si caricano in un'unica transazione con i trigger riportati disattivati. I
comandi funzionano anche sul database di sviluppo gestito, e `cora db url` stampa l'indirizzo che
serve loro.

Non far mai puntare `DATABASE_URL` al database Supabase: un push modifica il database che gli viene
dato.

## Prossimi passi

- **[Migrazione da Supabase](/docs/recipes/migrate-from-supabase/)**: copiare account, righe e file (dal passaggio 4 in poi), portare le edge function, fare il deploy
- **[Row-level security](/docs/collections/security-rules/)**: scrivere le regole di una tabella che la migrazione ha chiuso
- **[Procedure remote](/docs/backend/rpc/)**: chiamare dall'app una funzione SQL riportata
