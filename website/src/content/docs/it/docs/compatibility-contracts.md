---
sourceHash: 3755a6df7682eba2
slug: it/docs/compatibility-contracts
title: Contratti con versione
description: I sei contratti con versione tra un progetto Corabase, il suo bundle, il runtime e il suo database — cosa significa ciascun numero, come fallisce una mancata corrispondenza e quando viene incrementato.
---

I sei contratti di [Compatibilità](/docs/compatibility/#the-versioned-contracts), uno per
uno: cosa significa ciascun numero, cosa succede quando due lati non concordano, e quando
viene incrementato.

## 1 — `corabase` in `corabase.json`

Un intervallo semver, interpretato come il campo `engines` in un `package.json`: specifica quali versioni
del runtime sono accettate da questo progetto. È denominato deliberatamente `corabase` anziché `runtime`,
poiché `runtime` indica già *chi possiede il processo* (`managed` | `custom`) all'interno di un'app. Un manifest
scritto prima del cambio di nome in Corabase riporta `rebase`, che viene ancora letto.

## 2 — `BUNDLE_FORMAT_VERSION` (attualmente 3)

Il layout su disco di un bundle compilato. Un runtime rifiuta un bundle il cui formato sia più
recente del proprio e ne legge uno precedente laddove il layout lo consenta; questo è ciò che
permette al piano gestito (managed tier) di trasferire un tenant su una nuova immagine senza dover
ricompilare il progetto.

- **1** — `mode: "cms" | "baas" | "static"`, `entry.static` una singola directory,
  `entry.admin` per un'interfaccia admin integrata.
- **2** — `kind: "backend" | "static"`, `entry.static` un elenco, `entry.admin`
  rimosso.
- **3** (0.31) — lo schema è `entry.tables`, il `backend/schema` compilato,
  accanto a `entry.resources`, `entry.storage` ed `entry.hooks`; `entry.config`,
  `entry.collections` ed `entry.usersCollection` sono stati rimossi. **I formati 1 e 2
  vengono rifiutati, non aggiornati**: includono `config/collections`, che un runtime
  progettato per leggere `backend/schema` non è in grado di interpretare, e l'avvio di uno di essi
  comporterebbe l'introspezione del database ed esporrebbe un'API differente. Il rifiuto segnala
  `cora migrate collections-to-tables`; migra il sorgente e ricompila. Questa
  è stata l'unica rottura della retrocompatibilità, introdotta contestualmente all'avanzamento
  del contratto di runtime descritto di seguito.

**Incrementalo quando** il layout cambia in modo tale che un runtime precedente interpreterebbe
erroneamente un bundle più recente. L'incremento è ciò che converte la situazione "si avvia ma non eroga nulla"
in un rifiuto esplicito di avvio.

## 3 — `RUNTIME_CONTRACT_VERSION` (attualmente 1)

La versione major del contratto bundle↔runtime. Distinta dalla versione del pacchetto `@corabase/server`,
che può rilasciare qualsiasi numero di minor e patch mentre questa rimane invariata.

**Resta a 1 e non viene mai incrementato.** Il contratto 1 è la promessa che ogni
immagine runtime esegue ogni bundle già distribuito su di essa. Quando una modifica al
framework romperebbe un bundle più vecchio su un'immagine più recente, l'immagine si
adatta al bundle che carica (legge le versioni proprie del bundle e si comporta di
conseguenza); non rifiuta mai un bundle compilato per il contratto 1 e non lo manda mai
in un crash loop. Una modifica che un vecchio bundle non può sopportare viene
riprogettata finché non ci riesce, oppure usa `BUNDLE_FORMAT_VERSION` per un cambio di layout,
mai questo numero.

La sua storia spiega i due numeri che un runtime riconosce ancora. La 0.31 è passata al
contratto 2 con il bundle format 3, quando il modello di schema è cambiato e il bundle di
ogni tenant è stato ricompilato dal codice sorgente migrato. La 0.40.0 ha chiamato 3 il
primo contratto di Corabase, quando il lato database è passato a `cora`. La 0.41.0 ha
fatto ripartire da 1 la numerazione di Corabase per lo stesso contratto, quindi un
bundle che dichiara 3 viene letto come 1. Un bundle del contratto 2 è stato compilato
prima della 0.40, su un lato database che si chiamava ancora `rebase`, ed è l'unico
bundle rifiutato: il messaggio indica al suo proprietario di ricostruirlo con
`cora build`.

## 4 — `AUTH_SCHEMA_VERSION` (attualmente 3)

Impresso in `cora.schema_meta` e confrontato all'avvio. Un runtime **rifiuta di avviarsi** a fronte di un database migrato da una versione del framework più recente, anziché operare su una struttura che non comprende — durante un rolling deploy, questa è la differenza tra metà del parco istanze che restituisce errori e metà che corrompe i dati. Un runtime già in esecuzione quando uno più recente migra il database continua a servire: `/health` resta a 200 e dice `notices: ["auth_schema_newer"]`. Altri due avvisi indicano lo stato del database stesso: `database_read_only` e `database_disk_full`.

La migrazione in avanti è automatica: `ensureAuthTablesExist` aggiorna un database precedente.
Si noti che questo blocco di migrazione è deliberatamente racchiuso in un `try/catch` e genera
log anziché lanciare eccezioni — un avvio zoppicante è preferibile a un crash loop — quindi
**"si è avviato" non dimostra nulla**. Ogni asserzione nella suite di aggiornamento legge invece
il catalogo o i dati effettivi.

**Incrementalo quando** una migrazione non deve essere saltata da un runtime precedente. Non incrementarlo
per una colonna additiva e retrocompatibile; c'è un esempio pratico di tale valutazione in
`packages/server-postgres/src/auth/ensure-tables.ts`.

## 5 — `manifest.schemaVersion`

Un hash dei descrittori di tabella compilati (`v2:…` a partire dalla 0.31), emesso nel manifest del bundle
e replicato da un SDK generato nell'header `x-corabase-schema`
(`SCHEMA_VERSION_HEADER`). Esiste affinché la piattaforma possa segnalare "questa app è stata compilata
per uno schema precedente" anziché fallire misteriosamente alla prima richiesta.

`cora generate-sdk` scrive il valore in `schema.meta.ts`; passalo al
client per inviarlo:

```typescript
import { SCHEMA_VERSION } from "./generated/sdk/schema.meta";

const corabase = createCorabaseClient<Database>({
    baseUrl: "http://localhost:3001",
    tables: tablesDictionary,
    schemaVersion: SCHEMA_VERSION,
});
```

Il backend legge tale header a ogni richiesta di dati. Il disallineamento (drift) non rifiuta mai
una chiamata — un SDK indietro di uno schema è solitamente ancora compatibile, e distribuire il
backend prima del frontend rappresenta il normale ordine di deployment — ma quando una richiesta
fallisce con un errore 400 o 404, l'errore riporta il disallineamento come causa:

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

In questo modo, una colonna rinominata viene indicata con un messaggio del tipo "il tuo SDK è obsoleto, rigeneralo"
anziché risultare come un campo che i tuoi tipi insistono a considerare presente. A una richiesta con esito positivo non viene mai notificato alcunché.
`CLIENT_SCHEMA_STALE` lo riceve un SDK 0.43 o successivo; un chiamante più vecchio legge la stessa causa come `SCHEMA_DRIFT`, come sempre (vedi sotto).

Riguarda **esclusivamente le tabelle** — i relativi descrittori compilati, in cui un hook funge da
flag di presenza. Il codice di un hook o la modifica di una funzione non altera il contratto di un client
e non deve invalidare ogni SDK generato. Poiché la 0.31 ha spostato l'hash dalle collection ai descrittori,
ogni database contrassegnato con `v1:` segnala la modifica una sola volta, con la nuova registrazione
(avviando il proprietario dello schema o tramite `cora db push`), e ogni SDK generato risulta obsoleto una sola volta.

### Chi sta chiamando

Altri tre segnali identificativi, nessuno dei quali funge da gate da solo:

- **`GET /api/meta/schema-version`** non è autenticato e risponde con lo `schemaVersion`
  del progetto *e* con il relativo `runtime` (`version` e `contract`). Un job di CI che confronta
  il proprio SDK generato con un progetto attivo non necessita di credenziali, così come un client
  che interroga il runtime con cui sta comunicando.
- **`x-corabase-client: js/<version>`** viene allegato a ogni richiesta inviata da
  `@corabase/client`, e come `client` nel frame `AUTHENTICATE` del socket realtime. Il
  server non rifiuta nulla a causa sua. È il modo in cui un server può
  sapere quali SDK lo chiamano ancora prima che cambi una struttura wire; una richiesta
  senza di esso proviene da un SDK precedente alla 0.43 o da qualcos'altro.

  Decide anche quale forma prende una risposta dove una forma è cambiata per la 1.0. Un frontend in produzione mantiene l'SDK con cui è stato compilato mentre il runtime sotto di esso viene aggiornato, quindi un server risponde con una forma cambiata solo a un SDK che la legge: `js/<version>` pari o superiore a `0.43.0-0` (`NEW_WIRE_SHAPES_SINCE` in `@corabase/server`; contano ogni prerelease della 0.43 e ogni release candidate della 1.0). Tutti gli altri, compreso un chiamante che non invia l'header, ricevono per tutta la 1.x le risposte di prima della 0.43. Ecco cosa copre:

  | | Un SDK 0.43 o successivo | Tutti gli altri |
  | --- | --- | --- |
  | Database indietro rispetto al codice (`42P01`, `42703`) | `DATABASE_SCHEMA_STALE` | `SCHEMA_DRIFT` |
  | Un `x-corabase-schema` obsoleto, come `cause.code` | `CLIENT_SCHEMA_STALE` | `SCHEMA_DRIFT` |
  | `GET /api/storage/list` | `{ data: { prefixes, items }, meta: { limit, hasMore, nextCursor? } }` | `{ data: { prefixes, items, nextPageToken? } }` |
  | `GET /api/storage/metadata/` senza oggetto | envelope `404`, `NOT_FOUND` | `404 { data: null, fileNotFound: true }` |
  | `DELETE /api/storage/file/` senza file | envelope `400`, `BAD_REQUEST` | `200 { message: "No file to delete" }` |
  | Frame del socket `error` | `payload.error` è `{ message, code }`; campi di instradamento solo in cima | `payload.error` è una semplice stringa quando non c'è un codice, ripetuta come `error` in cima; `channel` anche in `payload` |
  | Frame del socket `ERROR` su un canale | `channel` solo in cima | `channel` in cima e in `payload` |

  Il socket decide in base al `client` del frame `AUTHENTICATE`; un socket che non ha effettuato l'accesso riceve le risposte di prima della 0.43. I nomi delle richieste non sono condizionati: un server legge la grafia della 1.0 e quella precedente (`limit` e `maxResults`, `after` e `pageToken` in un elenco storage; `vectorSearch` e `vector_search`, `vectorDistance` e `vector_distance`, `vectorThreshold` e `vector_threshold`, `onConflict` e `on_conflict` nella data API). L'envelope e il frame di errore del socket sono pubblicati come JSON Schema: `https://corabase.dev/schemas/error-envelope.json` e `https://corabase.dev/schemas/socket-error-frame.json`.
- **`User-Agent: corabase-cli/<version>`** viene allegato a ogni richiesta `cora cloud`.
  Il wire format del control plane si evolve più rapidamente rispetto a quanto pubblicato su npm,
  pertanto deve poter rispondere a un client obsoleto con `CLI_TOO_OLD` e la versione minima —
  operazione possibile solo per un chiamante che dichiara la propria identità.

## 6 — Identificatori derivati del database

Ogni nome che questo framework ricava autonomamente anziché ricevere esplicitamente: una
colonna di foreign key, un vincolo di foreign key, una junction table e le sue due colonne chiave, un
tipo enum, il nome di una policy, la colonna in `snake_case` corrispondente a una chiave di colonna in `camelCase`. Dalla
versione 0.31 le tabelle vengono dichiarate con `defineTable`, che deriva esattamente gli stessi nomi che una
collection derivava per uno schema equivalente; `cora migrate collections-to-tables`
lo dimostra per ciascun progetto confrontando l'SQL generato byte per byte.

> **Un identificatore derivato è congelato (frozen) nel momento stesso in cui una release lo emette.**

Non "congelato fino alla prossima major" — congelato. La motivazione è diversa rispetto agli
altri cinque contratti, ed è più forte. Quelli sono contrassegnati da una versione, pertanto una mancata
corrispondenza può essere *rilevata* e rifiutata. Questo no: il nome viene scritto nel database di un cliente
il giorno in cui effettua il deploy, e non c'è alcun indicatore di versione su una colonna. Ogni
database fornito da qualsiasi release mai rilasciata conserva qualsiasi valore abbia derivato,
e nessun codice in questo repository può intervenire per rinominarli tutti.

La versione 0.13 è il caso pratico. `generateForeignKeyName` ha appreso a gestire correttamente il singolare —
`categorie_id` → `category_id`, `addres_id` → `address_id` — che rappresenta senza dubbio una derivazione migliore,
e ha rotto ogni database datato con un plurale irregolare. La procedura di boot-ensure ha migrato la colonna,
preservando i dati; il file `schema.generated.ts` del progetto sottoposto a commit non lo ha fatto, e l'avvio è fallito
a causa di una colonna che esisteva. Tre commit, un nuovo seam test e una voce permanente nelle note di aggiornamento,
in cambio di un nome di colonna esteticamente migliore che nessuno aveva richiesto.

**Se una derivazione è realmente errata**, viene modificata per le tabelle create
*successivamente*, protetta da una strategia di denominazione registrata nel progetto — mai
retroattivamente e mai come effetto collaterale del miglioramento della funzione sottostante.

**L'unico override legittimo** è una modifica che allinea il codice a un nome che il database
*ha già*. Il caso pratico è il troncamento degli identificatori: Postgres tronca silenziosamente
un identificatore a 63 byte, quindi un nome di vincolo derivato più lungo non è mai stato presente
nel catalogo con quel nome — la derivazione descriveva un oggetto che non esisteva con quella specifica grafia,
e boot-ensure rieseguiva `ADD CONSTRAINT` a ogni singolo avvio perché il confronto non poteva mai corrispondere.
Il troncamento in fase di costruzione modifica ciò che questo repository *deriva* e non cambia nulla di ciò che
qualsiasi database distribuito *contiene*. Questo è il criterio da applicare: non "il nuovo nome è migliore?",
ma "un qualsiasi database esistente deve cambiare?".

L'altro caso in cui un nome può cambiare si verifica quando un insieme di nomi non potrebbe mai coesistere.
Una regola estesa su diverse operazioni su una tabella di 42 byte o più derivava
`<table>_default_admin_write_insert`, `_update` e `_delete`, e tutti e tre venivano troncati agli stessi
63 byte. Postgres memorizzava una sola policy, DELETE, e rifiutava qualsiasi INSERT e UPDATE amministrativo.
Solo quando i nomi di una regola entrano in conflitto in questo modo, vengono derivati partendo dal suffisso,
come `<head>_<hash8>_<op>`. Ogni nome attualmente funzionante mantiene la propria forma. Il successivo avvio
o push elimina la policy troncata e crea una policy per ciascuna operazione.

Due nomi di questo tipo sono in ogni database con colonne di ricerca: `rebase_search_text` e `rebase_search_unaccent`, funzioni in `public` chiamate dalle espressioni stesse delle colonne. Mantengono quei nomi.

L'unica operazione sempre sicura è *riconoscere* un vecchio nome per migrarlo:
`legacyForeignKeyName` esiste per essere rilevato, mai per essere generato, e la baseline blocca anche
questi rilevamenti. Eliminarne uno annulla silenziosamente la migrazione di ogni database che utilizza ancora
quella dicitura.

**Il gate.** `tooling/scripts/derived-names.mts` esegue una fixture di stress sui nomi — plurali
irregolari, una desinenza in `ss`, un acronimo, una junction generata da uno slug plurale, override
espliciti, uno slug sufficientemente lungo da essere troncato — attraverso entrambi i generatori di DDL dello schema,
e genera ogni identificatore definito da ciascuno di essi:

```bash
pnpm check:derived-names
```

Una riga modificata o rimossa fallisce come violazione del contratto, mostrando la vecchia e la nuova dicitura
affiancate. Anche una modifica puramente additiva fallisce, ma con l'istruzione "regenerate" — in modo tale
che la baseline non possa subire deviazioni all'insaputa di nessuno.

Garantisce inoltre che `cora db push` e il boot-ensure del runtime gestito derivino gli *stessi* nomi,
il che costituisce un secondo contratto implicito all'interno del primo: compilano le medesime tabelle attraverso
codice differente, e un progetto inviato una volta con push e avviato successivamente non deve ritrovarsi con due schemi diversi.

## Risorse correlate

- [Compatibilità](/docs/compatibility/) — cosa promette la 1.0, e cosa non è bloccato
- [Gate di compatibilità](/docs/compatibility-gates/) — i test che presidiano questi contratti
- [Runtime & Bundles](/docs/architecture/runtime-and-bundles/) — come si incontrano un bundle e un runtime
