---
sourceHash: a16e97961a03359f
slug: it/docs/cli/migrations
title: "Migrazioni"
sidebar_label: "Migrazioni"
description: "Scrivere una modifica allo schema in un file SQL, revisionarla e applicarla in produzione: cora db generate, cora db migrate, la baseline di un database che Corabase ha già preparato, e rinominare una colonna senza perderne i dati."
---

In produzione è meglio che una modifica a una tabella sia un file SQL che qualcuno ha letto. Questa pagina
contiene i comandi che scrivono e applicano questi file. Per gli altri modi in cui una modifica arriva a
PostgreSQL, vedi [Generazione dello schema](/docs/cli/schema/#which-one-do-i-use).

## `cora db generate`

Genera file di migrazione SQL a partire dalle modifiche allo schema:

```bash
cora db generate
```

**Cosa fa:**
- Confronta lo schema Drizzle con lo stato generato dalle migrazioni in `drizzle/migrations/`, non con il tuo database
- Produce file di migrazione SQL provvisti di timestamp in `backend/drizzle/migrations/`
- I file possono essere revisionati, modificati e tracciati nel controllo versione
- Segnala ogni
  istruzione nella nuova migrazione che comporta la distruzione di dati, utilizzando lo stesso controllo che `db push`
  esegue prima di applicare le modifiche: l'eliminazione (drop) di una tabella, colonna, schema, vista o tipo, un'operazione
  di `TRUNCATE`, la modifica del tipo di una colonna che può comportare la perdita di valori, una modifica alla chiave
  primaria o l'eliminazione di un vincolo CHECK o EXCLUDE presente nel database. Il
  file viene comunque generato e il comando esce con codice 0, avvisando senza bloccare l'operazione.
- Si conclude indicando i
  passaggi successivi: `cora db migrate` e, per la prima migrazione del progetto, l'indicazione
  di `--baseline <version>` necessaria per un database già configurato dal boot. Una
  migrazione successiva non mostra il suggerimento della baseline, poiché impostare una baseline su una migrazione
  distruttiva salterebbe il relativo `DROP`; un'esecuzione che non genera alcuna migrazione si limita a indicarlo.
- Scrive due file quando aggiungi un'etichetta a un enum e la usi nella stessa modifica:
  `<version>_<name>_enum_labels.sql`, poi il resto. PostgreSQL rifiuta un'etichetta nella
  transazione che la aggiunge. Tienili entrambi, in quell'ordine.

**Un vincolo CHECK aggiunto da una migrazione manuale viene eliminato da quella successiva.** `db generate`
confronta i file di migrazione, non il database, e Atlas non ha modo di escludere un
oggetto da questo diff. Di conseguenza, un vincolo CHECK o EXCLUDE inserito manualmente in una
migrazione, non dichiarabile in alcuna tabella, ricompare come
`ALTER TABLE … DROP CONSTRAINT …` nella successiva migrazione generata, accorpato
nella medesima istruzione della modifica effettiva. Il report segnala tale eliminazione
qualora il database contenga già il vincolo, ma non lo rimuove dal
file. Elimina la clausola prima di eseguire `cora db migrate`, oppure consenti a
`cora db migrate --refuse-destructive` di bloccarsi su di essa. `db push` legge il
database e mantiene il vincolo.

Le migrazioni generate sono semplici file SQL: puoi esaminarle e modificarle prima di applicarle.
Dopo una modifica, aggiorna il checksum in `atlas.sum`. Senza questo passo, `cora db migrate` si ferma, dice che il file è stato modificato dopo la generazione e stampa questo comando. Eseguilo solo se nessun database ha ancora eseguito il file. Se uno l'ha già fatto, rimetti il file com'era e scrivi la modifica in una nuova migrazione.

```bash
cd backend
pnpm exec atlas migrate hash --dir file://drizzle/migrations
```

## `cora db migrate`

Esegue tutte le migrazioni in sospeso:

```bash
cora db migrate
```

**Cosa fa:**
- Analizza `drizzle/migrations/` alla ricerca delle migrazioni non ancora applicate
- Le applica in ordine al database
- Traccia quali migrazioni sono state applicate
- Contrassegna (stamp) le
  policy di row-level security secondo la stessa modalità utilizzata da `db push` e dall'avvio del server, in
  modo che il primo avvio successivo alla migrazione non le modifichi invece di ricrearle ciascuna
  da zero. Poiché una migrazione è stata scritta in base alle tabelle del suo periodo, una policy viene
  contrassegnata solo se corrisponde esattamente a ciò che la sua regola produrrebbe ora: migrate la ricrea
  a partire dalla regola sotto un altro nome, all'interno di una transazione che viene poi annullata (rollback), e
  confronta quanto memorizzato da Postgres, come fa `db push --dry-run`. Una policy differente
  non riceve il contrassegno, e al successivo avvio la tabella verrà riapplicata
- Nomina ogni migrazione che non ha eseguito perché più vecchia della prima eseguita da questo database.
  Un file simile qui non viene mai eseguito. Rinominalo in modo che la sua versione sia l'ultima, esegui
  `atlas migrate hash` come sopra e migra di nuovo

`--refuse-destructive`
forza invece il rifiuto dell'operazione. Esegue prima un dry run delle migrazioni in sospeso. Se un'istruzione
comporta la distruzione di dati, in base allo stesso controllo adoperato da `db push` e `db generate`,
elenca tali istruzioni ed esce con codice 1. Non applica nulla, nemmeno i file
precedenti a tale istruzione. Senza il flag, `db migrate` opera come di consueto e
applica ogni file in sospeso:

```bash
cora db migrate --refuse-destructive
```

Una migrazione che ricostruisce una colonna di ricerca la elimina prima, pertanto questo flag rifiuterà
anche tale migrazione. Esamina l'elenco stampato, quindi esegui `cora db migrate`
senza il flag per applicarla.

### Baselining a database Corabase has already booted

Ogni avvio di Corabase assicura la conformità dello schema, e `cora db push` lo applica direttamente. Di conseguenza, un database che abbia eseguito una di queste due operazioni possiede già le tabelle e i tipi che la prima migrazione andrebbe a creare. Su un database di questo tipo privo di cronologia delle migrazioni, `cora db migrate` non esegue nulla: elenca le tabelle già presenti e il comando da eseguire, con una versione già compilata. È quella che precede la prima migrazione, dopo quella iniziale, che elimina, rinomina, cambia un tipo o scrive righe, perché un avvio non lo fa mai, oppure la più recente se nessuna migrazione lo fa. Non registra autonomamente la baseline.

Non c'è alcun problema con la migrazione: il database è stato semplicemente predisposto con un altro metodo. Registra il punto in cui si trova attualmente, una sola volta; lo stesso comando eseguirà le migrazioni successive, e ogni `cora db migrate` successivo funzionerà normalmente:

```bash
cora db migrate --baseline 20260906101530
```

La versione corrisponde al prefisso numerico del file di migrazione che descrive lo stato *attuale* del database. Quella migrazione e tutte le precedenti vengono registrate come applicate; tutto ciò che segue viene eseguito. L'avvio non effettua mai drop o ridenominazioni e non scrive righe, quindi una migrazione che lo fa deve essere eseguita: imposta la baseline alla versione precedente, a meno che questo database non abbia già quella modifica, per via di `cora db push` o perché è stato configurato per la prima volta dopo di essa. Su un database con cui non è mai stato effettuato un avvio, non è necessaria alcuna baseline: esegui direttamente la migrazione.

La stessa cosa può verificarsi successivamente nel normale ciclo di sviluppo: modificando una tabella mentre `cora dev` è in esecuzione, l'avvio aggiunge la colonna prima che `cora db generate` scriva la migrazione che la introduce, quindi `cora db migrate` si arresta con `column … already exists (42701)`. Crea la baseline per quella migrazione allo stesso modo. `--baseline` funziona anche su un database che registra già le migrazioni: contrassegna tutto fino a quella versione come applicato tramite `atlas migrate set` e fornisce una conferma, oppure segnala che non c'è nulla da registrare se la cronologia include già quella versione. Una versione non presente in alcun file di `drizzle/migrations` viene rifiutata prima di eseguire qualsiasi operazione, elencando le versioni disponibili.

## Rinominare una colonna e conservarne i dati

`cora db push` e `cora db generate` confrontano i nomi. Una colonna rinominata è per loro una colonna eliminata e
un'altra aggiunta, e i valori se ne vanno con la vecchia. Ci sono tre modi per conservarli.

**Lascia il nome nel database.** Dai alla colonna la sua nuova chiave e tieni il vecchio nome nel builder. Nel
database non cambia nulla, quindi è sicuro mentre i server sono in esecuzione:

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

**Con `cora db push`, rinominala prima nel database,** e poi nella tabella:

```sql
ALTER TABLE posts RENAME COLUMN title TO headline;
```

Fallo prima di salvare il file della tabella, perché `cora dev` aggiunge la nuova colonna appena la legge. Il push
successivo riscrive gli indici e le policy della colonna e non elimina dati. Se la nuova colonna c'è già, copia i
valori e lascia poi che il push elimini la vecchia:

```sql
UPDATE posts SET headline = title;
```

```bash
cora db push --allow-destructive
```

**Con le migrazioni, modifica il file.** `cora db generate` scrive questo, e avverte che distrugge dati:

```sql
ALTER TABLE "public"."posts" DROP COLUMN "title", ADD COLUMN "headline" text NOT NULL;
```

Sostituisci quell'istruzione e lascia il resto del file com'è:

```sql
ALTER TABLE "public"."posts" RENAME COLUMN "title" TO "headline";
```

Se l'istruzione ha altre clausole, tienile in un'istruzione a parte. Poi aggiorna il checksum,
[come sopra](#cora-db-generate), ed esegui `cora db migrate` prima del deploy del nuovo server. Un server che si
avvia prima aggiunge la nuova colonna, e la ridenominazione si ferma allora con `already exists`. Un indice della
vecchia colonna resta fino alla tua prossima migrazione, che lo elimina.

Da quando la colonna è rinominata nel database, un server ancora in esecuzione con il vecchio codice fallisce su
quella tabella finché non subentra il nuovo. Scegli un'ora tranquilla, o il primo modo.

## Flusso di lavoro per la produzione

Il flusso di lavoro sicuro e revisionabile per la produzione:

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

## Passaggi successivi

- **[Generazione dello schema](/docs/cli/schema)** — Lo schema Drizzle, `cora db push` e i comandi `cora schema`
- **[Comandi del database](/docs/cli/database)** — Backup, branch e spostamento di un database
