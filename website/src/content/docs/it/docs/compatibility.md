---
sourceHash: 949cde2490653c77
slug: it/docs/compatibility
title: Compatibilità
description: Ciò che Corabase garantisce tra le versioni e ciò che non garantisce — i sei contratti con versione, come fallisce ciascuno di essi e cosa potrebbe ancora cambiare in una minor.
---

Ciò che Corabase garantisce tra le diverse versioni, e ciò che non garantisce.

Questo è il documento da leggere prima di modificare qualsiasi elemento da cui dipende già un
progetto distribuito o un tenant Corabase Cloud in esecuzione. È anche la risposta onesta alla domanda:
"se sviluppo su Corabase oggi, cosa rischia di rompersi in seguito?"

## Cosa significa "beta" in questo contesto

Corabase è in beta pubblica. La maggior parte dei progetti usa questa parola per indicare che "tutto può
rompersi", il che non fornisce al lettore alcuna base su cui pianificare; ecco quindi la linea
che questo progetto traccia effettivamente:

> **L'API su cui scrivi può cambiare in una minor, con una voce nel changelog.
> I tuoi dati non possono rompersi silenziosamente.**

La prima metà è il normale comportamento di una versione `0.x` ed è descritto di seguito. La seconda
metà è la parte che vale la pena verificare, perché si tratta di un'affermazione su meccanismi concreti
piuttosto che su intenzioni: i contratti con versione nella sezione successiva sono ciascuno impresso
in un artefatto o in un database, ognuno viene verificato all'avvio o all'acquisizione (intake), e ciascuno
**fallisce in modo esplicito e specifico** anziché degradare. Un push dello schema che comporterebbe
l'eliminazione di una colonna viene rifiutato da un gate distruttivo
(`packages/server-postgres/test/e2e/db-push-safety.test.ts`), e il percorso di aggiornamento
stesso è un test: `upgrade-e2e.test.ts` ripristina i database nello stato in cui li avevano lasciati le
versioni precedenti, esegue l'attuale percorso di migrazione su ciascuno di essi e verifica che
le righe sopravvivano — non semplicemente che l'avvio sia riuscito.

Cosa significa effettivamente beta: mancano ancora delle funzionalità, alcuni sottosistemi sono più
recenti di altri, e la natura di un'imperfezione è che qualcosa risulti assente o poco pratico,
non che corrompa silenziosamente i dati. Lo stato di ciascun sottosistema viene pubblicato
e datato anziché lasciato da scoprire — la tabella seguente costituisce tale pubblicazione.

## Stato di prontezza per sottosistema

**Ultima revisione il 15 dicembre 2026, rispetto alla 0.42.0.** Rileggilo a ogni minor; una
valutazione che non è cambiata in tre release è o consolidata o dimenticata, e
questa nota serve proprio a verificare tale differenza.

Le tre valutazioni significano:

- **Stabile** — la struttura è consolidata e coperta da un gate in CI. Può ancora
  ricevere nuove funzionalità; non verrà riprogettata alle tue spalle all'interno della 0.x, e qualsiasi
  modifica che possa causare rotture verrà annunciata nel changelog.
- **Beta** — funziona ed è utilizzato in produzione, ma presenta aspetti notoriamente
  grezzi: un limite raggiungibile, un caso limite scomodo, una decisione architetturale
  non ancora presa. La parte grezza viene esplicitata nelle note, poiché "beta" da solo
  non fornisce informazioni utili su cui pianificare.
- **Sperimentale** — rilasciato per consentirne l'uso e la segnalazione di feedback. Aspettati di
  imbatterti in aree non ancora esplorate da nessuno.

| Sottosistema | Valutazione | Su cosa si basa la valutazione |
|---|---|---|
| REST API + SDK generato | Stabile | Route, nomi delle query, header e cookie hanno una baseline (`contracts/surfaces/http.txt` e `wire.txt`; una rimozione fa fallire la CI; vedi [I gate a presidio di queste regole](/docs/compatibility-gates/)); `client-sdk-e2e` guida register → sign-in → letture con ambito RLS → refresh → storage → realtime end-to-end |
| Auth — email/password, OAuth, OIDC, magic link, codice monouso | Stabile | Sono inclusi dodici provider OAuth. Lo schema di autenticazione è un contratto con versione, impresso e verificato all'avvio |
| Auth — MFA (TOTP) | Beta | Registrazione, verifica e recupero funzionano e sono testati. La rotazione delle chiavi è implementata per la chiave di crittografia, e un amministratore reimposta il fattore di un utente bloccato dalle azioni utente di Studio (`DELETE /api/admin/users/:uid/mfa`) |
| Row-level security | Stabile | Il punto di forza del prodotto. `pnpm rls:check` verifica un database attivo rispetto a quindici controlli, e la suite e2e RLS viene eseguita a ogni push |
| Storage | Stabile | Locale, S3 e GCS. Default-deny in produzione a partire dalla versione 0.17.0, e lo scaffold include un hook authorize |
| Realtime | **Beta** | Ogni frame è una lettura sotto l'ambito RLS specifico del proprio sottoscrittore. I socket di un utente su un elenco condividono tale lettura, e un elenco filtrato su una colonna della riga (`where owner == me`) viene interrogato solo quando una scrittura può raggiungerlo: 5.000 utenti che osservano ciascuno le proprie righe costano **una** sola lettura per scrittura, con ~305 ms per la consegna (misurato, `tooling/scripts/bench-realtime-fanout.mts`). Il limite è rappresentato da un elenco ristretto solo da RLS: una lettura per utente distinto per scrittura, quindi 5.000 utenti sullo stesso elenco non filtrato equivalgono a 5.000 letture e a ~2,6 s per completare il fan-out. Corretto a qualsiasi scala; filtra sulla colonna letta dalla policy per rimanere a una sola lettura. Un elenco la cui lettura fallisce viene riletto finché non risponde, e gli elenchi, i canali e la presenza si riprendono da soli dopo un riavvio del database o di un server |
| Vector search (pgvector) | Beta | Ogni colonna vettoriale riceve per impostazione predefinita un indice HNSW per la distanza del coseno, regolabile per colonna tramite `col.vector({ dimensions, index })` (metodo, distanze, parametri di compilazione) o disattivabile, lasciando una scansione esatta. pgvector non può indicizzare una colonna più ampia di 2.000 dimensioni, pertanto queste rimangono non indicizzate ed eseguono una scansione |
| Offline sync | Beta | Le scritture in coda includono chiavi di idempotenza rispettate dal server, e attendono attraverso disservizi, ricaricamenti e un accesso scaduto. I test del client eseguono sequenze casuali di schede, disservizi e cambi di account contro un modello in cui nessuna scrittura può andare persa, essere duplicata o essere inviata a nome di qualcun altro. I conflitti sono last-write-wins per campo, a meno che l'app non passi `onConflict` |
| Entity history | Stabile | Basato su snapshot, protetto da una suite dedicata. Un chiamante vede le voci della riga memorizzata ora, non quelle di una riga precedente con la stessa chiave |
| Functions e cron job | Stabile | L'entry point portabile (`@corabase/server/functions`) è un contratto con versione con una propria sezione API-surface |
| Server MCP + agent skills | Beta | `@corabase/mcp` viene eseguito su stdio: cinquantatré tool, bearer auth per progetto, i tool distruttivi rifiutano target non locali a meno che non vi sia un opt-in esplicito. Dalla 0.21 il server può anche montare un endpoint `/mcp` remoto — OAuth 2.1, diciassette tool di dati (i quattro per le saved app sono sperimentali), ogni chiamata sotto l'RLS dell'utente autenticato — disattivato a meno che `CORABASE_MCP_ENABLED=true`, e solo per Postgres |
| Studio (SQL, schema, RLS, API explorer) | Beta | Utilizzato quotidianamente su progetti reali. Il branching è presente nel pacchetto OSS e deliberatamente non esposto in Corabase Cloud, poiché il passaggio di una distribuzione attiva su un branch non è ancora supportato |
| CMS + admin panel | Beta | Completo per CRUD, relazioni, campi di storage e ruoli. **La tabella dati non possiede semantica di griglia** — nessun `role`, nessun `aria-rowindex`, `tabIndex` rimosso — pertanto gli utenti con tastiera e screen reader non possono utilizzare la vista principale. Nessuna bozza, nessun contenuto per locale, nessun rich-text a blocchi |
| Database di sviluppo gestito PGlite | Beta | `cora dev` senza configurazione e senza Docker. Una sessione alla volta, quindi le richieste vengono serializzate e la concorrenza non può essere riprodotta; i comandi basati su Atlas (`db push`, `generate`, `migrate`) pianificano le modifiche su una seconda istanza PGlite temporanea avviata per il comando; `db branch` non funziona in questo contesto e restituisce un messaggio apposito |
| Helm chart | Beta | Esegue il rendering della topologia split-process e viene pubblicato nel registry OCI a ogni release. L'impostazione predefinita rimane un singolo container |
| `@corabase/firebase` | Sperimentale | Firestore come sorgente che l'admin panel legge direttamente, accanto alle tabelle del backend: `defineFirestoreCollection` in `frontend/src/cms`, passata come `externalCollections`. Nessuna RLS, nessuna interfaccia SQL; il set di funzionalità di Postgres non viene trasferito. Il driver Firestore ignora i gruppi di filtri `or(...)`/`and(...)`, quindi una query che ne utilizza uno legge tutte le righe consentite dai suoi filtri semplici |
| Corabase Cloud | **Beta** | Attivo, esegue tenant reali, con accessi aperti a scaglioni. Non self-service |

Due delle voci sopra riportate rappresentano il costo onesto della pubblicazione stessa di questa tabella: il
fan-out in tempo reale per gli elenchi limitati solo da RLS e l'accessibilità della tabella dati
sono limitazioni aperte, non elementi della roadmap, ed entrambe sono elencate anziché
lasciate alla scoperta del lettore.

Questa tabella rappresenta ciò che esiste. Ciò che non esiste ancora si trova sulla
[roadmap](https://corabase.dev/roadmap), con una voce per ciascuna issue di GitHub,
contrassegnando il sottoinsieme richiesto per la 1.0.

## La promessa delle versioni 0.x

Corabase è nella serie `0.x`. Questa sezione è scritta per essere valida per ogni release 0.x anziché
per una sola di esse, in modo da non diventare obsoleta a ogni taglio di versione. **Le breaking change all'API
TypeScript scritta dall'utente sono ancora consentite in una versione minor**, e il changelog è
il luogo in cui vengono annunciate. Ciò che
*non* è consentito rompere silenziosamente è l'insieme di contratti con versione riportati di seguito: ciascuno
di essi è impresso in un artefatto o in un database, ognuno viene verificato all'avvio o all'acquisizione,
e ciascuno fallisce in modo **esplicito e specifico** anziché degradare.

Questa distinzione è il fulcro dell'intera promessa. Un export rinominato costa un
errore di compilazione e cinque minuti. Un bundle che si avvia con il runtime errato ed eroga
dati impercettibilmente errati costa un incidente, e i contratti esistono proprio affinché la
seconda categoria non possa verificarsi silenziosamente.

Corabase Cloud consuma esattamente questi contratti e nient'altro. Tutto ciò che non è
elencato qui è un dettaglio implementativo da cui la piattaforma non dipende.

### Badge di versione e canary

La documentazione viene pubblicata dal branch `main`, quindi una pagina può descrivere qualcosa che nessuna
release stabile ancora possiede. Un badge *Since* indica la prima release stabile che include tale funzionalità,
mentre il testo accanto specifica il comportamento della release precedente.

Una build canary è una compilazione di `main` numerata in base alla release a cui sta puntando:
`0.25.0-canary.g<commit>` rappresenta `main` a quel commit, successiva a 0.24.0 e precedente a
0.25.0, e `cora upgrade --to canary` installa la più recente. Contiene
tutto ciò che era confluito in `main` al momento della compilazione, quindi un badge che indica la sua
versione è applicabile al tuo caso, e la nota relativa alla release precedente descrive la versione stabile di provenienza.

## Cosa promette la 1.0

Dalla 1.0 l'API scritta dall'utente smette di cambiare nelle minor. Questa sezione dice
quale parte: alcune centinaia di nomi e strutture wire, vicine a ciò che già usano le
nostre app, gli esempi, la documentazione e le skill per agenti. Tutto il resto viene
dichiarato sperimentale o interno prima della 1.0, così nessuno ci costruisce sopra per
errore. Finché la 1.0 non esce, resta valida [la promessa delle versioni 0.x](#la-promessa-delle-versioni-0x)
descritta sopra.

### Pacchetto per pacchetto

Lo script di rilascio versiona tutti i pacchetti insieme, quindi ogni pacchetto diventa
1.0.0. Il numero di versione è condiviso; la promessa no.

| Pacchetto | Promessa della 1.0 |
|---|---|
| `@corabase/server` | **Bloccato**: i nomi selezionati qui sotto, nella root, in `/functions` e in `/schema` |
| `@corabase/server-postgres` | **Bloccato**: i nomi selezionati qui sotto. `@corabase/server-postgres/supabase`, che la migrazione da Supabase della CLI esegue, è **interno** |
| `@corabase/client` | **Bloccato**, tranne l'SDK del piano di amministrazione (utenti, chiavi, backup, schema, cron), che è **sperimentale** |
| `@corabase/app` (con `/vitePlugin`) | **Bloccato**: i nomi selezionati qui sotto |
| `@corabase/cms` | **Bloccato**: i nomi selezionati qui sotto |
| `@corabase/ui` | **Bloccato**: circa 45 componenti per nome e props, `cls`, `ErrorBoundary`, `Icon` e i nomi dei ruoli dei token in `theme.css` |
| `@corabase/studio` | **Bloccato**: `CorabaseStudio` e la sua configurazione |
| `@corabase/rls-check` | **Bloccato**: i flag del binario, i codici di uscita e un risultato JSON con versione |
| `@corabase/cli` | **Bloccato**: i comandi e i flag documentati elencati qui sotto. `cora cloud` è **sperimentale**. Gli export JavaScript del pacchetto sono **interni** |
| `@corabase/firebase` | **Sperimentale** |
| `@corabase/plugin-ai`, `@corabase/plugin-insights`, `@corabase/plugin-review` | **Sperimentale** |
| `@corabase/mcp` | **Interno** come API JavaScript; i suoi tool sono fuori dalla promessa |
| `@corabase/types`, `@corabase/cms-types`, `@corabase/common`, `@corabase/utils`, `@corabase/codegen`, `@corabase/inference`, `@corabase/forms` | **Interno**: nessuna promessa a livello di import. Importa ciò che ti serve dai pacchetti bloccati, che lo riesportano |
| `@corabase/server/esm-resolve-cache`, `@corabase/app/debug`, `@corabase/cms/editor`, `/collection_editor_ui` e `/mcp-view` | **Interno**: entry point usati dalla nostra immagine runtime, da Studio e dalle app salvate |

I tre significati:

- **Bloccato**: un nome o una struttura elencati qui non vengono rimossi, rinominati o
  cambiati di significato prima della 2.0. Nuovi nomi possono essere aggiunti in
  qualsiasi minor.
- **Sperimentale**: rilasciato e utilizzabile, e può cambiare in una minor con una voce
  nel changelog.
- **Interno**: condiviso tra i nostri pacchetti. Qualsiasi release può modificarlo.
  `@corabase/types`, `common` e `utils` sono interni per te, ma l'immagine runtime li
  sostituisce sotto ogni app distribuita, quindi continuiamo a proteggere i loro export
  con un gate (`check:api-surface`): una rimozione lì romperebbe un bundle distribuito
  all'avvio.

### Hono e zod fanno parte del contratto

`defineFunction` riceve e restituisce un'app `Hono<HonoEnv>`, e la root riesporta lo `z`
di zod. Corabase non incapsula nessuna delle due librerie: entrambe sono **contratti
fissati**. La major di Hono e di zod con cui esce la 1.0 fa parte della promessa della
1.x, e portare una delle due a una nuova major è una major di Corabase. Le tabelle di
autenticazione drizzle sono interne.

### I nomi bloccati

**Ciò che la colonna degli elementi bloccati non nomina è fuori dalla promessa.** L'ultima colonna nomina ciò che un lettore potrebbe credere bloccato e non lo è. Non è un elenco completo. Ciò che è fuori funziona ed è documentato dove va usato, e può cambiare in una minor, con una voce nel changelog.

| Superficie | Bloccato | Fuori dalla promessa |
|---|---|---|
| Schema (`@corabase/server/schema`) | `defineTable`, `defineAuthTable`, `defineView`, `defineRpc`, `col.*` e i suoi builder, `json.*`, `rel.*`, `pgEnum`, `sql`, `policy.*`, gli hook di tabella, `.transform()`, `InferRow`, `InferInsert`, `InferUpdate`, `database`, `bucket`, `queue`, `topic`, `StorageAuthorize`, `composeTableHooks` | Le costanti di brand, i rewriter `LEGACY_*` |
| Funzioni (`@corabase/server/functions`) | `defineFunction`, `defineCron`, `corabase`, `logger`, gli helper di autenticazione `get*`, `has*`, `is*` e `require*`, `getSql`, `getSignal`, `rateLimit`, `getEnv`, `requireEnv`, `waitUntil`, `ApiError` | I dettagli interni di `HonoEnv` |
| Root del server (`@corabase/server`) | `initializeCorabaseBackend`, `createCorabaseBackend`, `CorabaseBackendOptions`, `loadEnv`, le factory dei provider OAuth, `createCustomAuthAdapter`, i controller di storage, `createEmailService`, l'API dei job, i tipi dei tool MCP | Il contratto del driver (in trasferimento a `@corabase/server/driver`), gli helper di test (in trasferimento a `@corabase/server/testing`), il codice di bundle, avvio, pod, metriche e probe |
| Postgres (`@corabase/server-postgres`) | `createPostgresAdapter`, `createPostgresDatabaseConnection`, `openCorabase`, `postgresDriverConfigFromEnv` | Gli helper della CLI, le tabelle di autenticazione drizzle, i dettagli interni di CDC e branching |
| HTTP | Route di autenticazione; route dei dati (list, query, count, `aggregate`, get con `ETag`, create, update con `If-Match`, delete, bulk, batch, nested, il `refresh` di una vista); route di storage; funzioni e RPC; frame realtime; `/health`, `/livez`, JWKS; l'envelope degli errori REST e `{data, meta}` | Le route così contrassegnate in [Le route HTTP, percorso per percorso](#le-route-http-percorso-per-percorso); i frame socket di Studio; il testo di qualsiasi `message` |
| Consegne dei webhook | Gli header `X-Webhook-Id`, `X-Webhook-Event`, `X-Webhook-Delivery`, `X-Webhook-Attempt` e `X-Webhook-Signature` (`sha256=` e l'HMAC-SHA256 esadecimale del corpo grezzo); nel corpo, `type`, `table`, `record`, `old_record`, `schema` e `timestamp` | Quante volte viene tentata una consegna, e quando |
| SDK client (`@corabase/client`) | `createCorabaseClient` e le sue opzioni, il CRUD delle tabelle e il query builder, `listen` e `observe`, il nucleo dell'autenticazione (`signUp`, `signInWithEmail`, `signInWithOAuth`, `signOut`, la sessione), lo storage, `functions.invoke`, `rpc`, `batch`, `realtime.channel`, la configurazione offline e il `database.types.ts` generato | Il piano di amministrazione (utenti, chiavi, backup, schema, cron), gli helper Apple JS, `@corabase/codegen` e i [membri contrassegnati così nei tipi](#membri-fuori-dalla-promessa) |
| Admin (`@corabase/app`, `@corabase/cms`) | `Corabase`, `CorabaseAuth`, `CorabaseCMS`, `CorabaseShell`, `customizeTable` e i suoi tipi di opzioni, gli hook delle righe (`useRows`, `useRow`, `useRowWrites`, `useRowCount`, `useAggregate`), `CollectionPanel`, i componenti di form e di dettaglio del record, le azioni integrate, un unico meccanismo di slot, un unico `FieldProps`, `CorabasePlugin`, le cinque funzioni del plugin Vite | Gli oggetti di contesto (usa gli hook `use*`), `cms-types` come pacchetto, `forms`, `app/debug`, le app salvate |
| UI kit (`@corabase/ui`) | Circa 45 componenti (nomi e props), `cls`, `ErrorBoundary`, `iconSize`, i nomi dei ruoli dei token | Le classi generate, i mixin, le icone per nome, i grafici, i dettagli interni di `VirtualTable` |
| CLI | `init`, `dev`, `build`, `start`, `upgrade`, `schema generate`, `schema introspect`, `schema stale`, `db push`, `db generate`, `db migrate`, `generate-sdk`, `doctor`, `verify`, `status`, `skills install` e i loro flag documentati | Ogni altro comando, documentato o no: `cora cloud`, `api`, `data`, `users`, `auth`, `api-keys`, `functions`, `cron`, `storage`, `rls`, `logs`, `console`, `mcp`, `migrate`, `eject`, `db branch`, `db backup`, `db restore` e gli altri |
| Configurazione e ambiente | Le chiavi di `corabase.json` (`$schema`, `corabase`, `apps.*`, `telemetry`), i percorsi fissi del progetto, le variabili d'ambiente pubbliche, cioè tutte quelle descritte nella documentazione (`DATABASE_URL`, `JWT_*`, `CORABASE_SERVICE_KEY`, `STORAGE_TYPE` con `S3_*` e `GCS_*`, `SMTP_*` e altre; l'elenco è `tooling/scripts/env-registry.mjs`), lo schema `cora`, i ruoli `cora_user`, `cora_admin` e `cora_admin_request`, gli header `x-corabase-*` | Le variabili interne di quell'elenco: il plumbing `CORABASE_*` non documentato |

#### Membri fuori dalla promessa

Un oggetto che hai in mano può avere un membro che esiste solo per i nostri pacchetti.
Questi membri sono contrassegnati con `@outsidePromise` nei tipi, e qualsiasi release può
cambiarli:

<!-- outsidePromise -->
- `auth.handleUnauthorized`: la risposta del client stesso a un 401. Installa la tua
  con `client.setOnUnauthorized()`.
- `auth.signInWithPlatformToken`: tra il pannello di amministrazione e la piattaforma
  che lo ospita.
- `auth.stopAutoRefresh`: fa parte di `client.close()`. Per non avere alcun refresh
  programmato, crea il client con `auth: { autoRefresh: false }`.
- `CorabaseWebSocketClient`: la classe dietro `client.ws`. Ciò che è promesso di
  `client.ws` è il tipo `CorabaseWebSocket`: `state`, `onStateChange`, `on`,
  `disconnect` e `authenticate`.
- `AuthRepository`: ciò che un driver di database implementa per le route di
  autenticazione. Un hook di autenticazione che ne riceve uno può contare sui membri
  nominati da `AuthHookRepository`: trovare, creare e modificare un account, i suoi ruoli,
  e terminare le sue sessioni.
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
  `DataDriver.restFetchService`, `DataDriver.checksRowPreconditions`: tra il server e il
  suo driver. Una funzione o un hook che riceve un driver può contare su
  `fetchCollection`, `fetchOne`, `save` e `admin`. Per contare, modificare o eliminare
  righe in altro modo, un hook ha `context.data`, una funzione ha `getSql(c)`, ed
  entrambi hanno `corabase.dataAsAdmin`.
- `QueuedMutation.generatedId`, `QueuedMutation.mintedIds`, `QueuedMutation.parts`,
  `QueuedMutation.rollback`, `QueuedMutation.schemaVersion`, `QueuedMutation.sent`,
  `QueuedMutation.unservedSince`, `PendingMutation.generatedId`,
  `PendingMutation.mintedIds`, `PendingMutation.parts`, `PendingMutation.rollback`,
  `PendingMutation.schemaVersion`, `PendingMutation.sent`,
  `PendingMutation.unservedSince`, `MutationRollback`: come la coda offline riesegue una
  scrittura. Un tuo `OfflineStore` conserva una voce intera e la restituisce com'era.
- `DatabaseAdapter.defaultAuthTable`, `DatabaseAdapter.destroy`,
  `DatabaseAdapter.ensureRlsRuntime`, `DatabaseAdapter.ensureSqlFiles`,
  `DatabaseAdapter.ensureTablePolicies`,
  `DatabaseAdapter.finalizeSecurityPosture`, `DatabaseAdapter.getAdmin`,
  `DatabaseAdapter.holdProvisioningLock`, `DatabaseAdapter.initializeAuth`,
  `DatabaseAdapter.initializeDriver`, `DatabaseAdapter.initializeHistory`,
  `DatabaseAdapter.initializeRealtime`, `DatabaseAdapter.initializeWebsockets`,
  `DatabaseAdapter.readTablesSchemaVersion`,
  `DatabaseAdapter.stampTablesSchemaVersion`, `DatabaseAdapter.type`,
  `DatabaseAdapter.verifyConnection`: tra il server e il suo driver. Ciò che
  `createPostgresAdapter()` restituisce va intero nell'opzione `database`, e puoi chiamare
  il suo `ensureTableSchema` prima di aprire tu stesso il driver.
- `DatabaseAdmin.aroundSchemaChange`, `DatabaseAdmin.describeUnmappedTables`,
  `DatabaseAdmin.executeSqlTransaction`, `DatabaseAdmin.fetchApplicationRoles`,
  `DatabaseAdmin.fetchAvailableDatabases`, `DatabaseAdmin.fetchAvailableRoles`,
  `DatabaseAdmin.fetchCurrentDatabase`, `DatabaseAdmin.fetchTableMetadata`,
  `DatabaseAdmin.fetchUnmappedTables`, `DatabaseAdmin.listen`,
  `DatabaseAdmin.openSqlCursor`, `DatabaseAdmin.planSchemaChange`,
  `DatabaseAdmin.planSchemaReconcile`, `DatabaseAdmin.poolStats`, `DatabaseAdmin.probe`,
  `DatabaseAdmin.runSqlScript`, `DatabaseAdmin.sampleHealth`,
  `DatabaseAdmin.syncCompatibilitySchema`: ciò che il server e Studio chiedono al
  database. Su `driver.admin` puoi contare su `executeSql`, `createBranch`,
  `listBranches`, `getBranchInfo`, `diffBranch`, `mergeBranch` e `deleteBranch`.
- `BackendBootstrapper`, `InitializedDriver`, `RealtimeProvider`: come viene aperto un
  driver e come serve il realtime. Un tuo trasporto realtime è un `ChannelBus`.
- `ApiKeyStore`, `CronStore`: le tabelle proprie del server per le chiavi API e le
  esecuzioni dei cron. Per gestirle, usa il client e la CLI.
- `HistoryService`: ciò che un driver implementa per la cronologia delle righe, e ciò che è
  `backend.history.historyService`. Per attivare la cronologia, usa l'opzione `history`.
- `base64Of`, `bytesOf`, `BYTES_TAKEN`: come il server e il suo driver leggono e
  scrivono un `bytea`, esportati da `@corabase/server`. Nel tuo codice, `Buffer.from(value, "base64")` e
  `buffer.toString("base64")` fanno lo stesso.
- `NavigationViewInternal`, `NavigationViewRowInternal`,
  `NavigationViewCollectionInternal`, `NavigationViewRowCustomInternal`: come il
  pannello di amministrazione legge i propri indirizzi. Per aprire una riga dal tuo
  codice, usa `useSidePanel()`.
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
  `PostgresDriverInternals.withholdUnprotectedTables`: ciò che il driver
  Postgres conserva per il proprio avvio. `db`, `readDb`, `realtimeService`, `driver` e
  `poolManager`, che `openPostgresDriver()` ti dà accanto a questi, rientrano nella promessa.
- `PostgresBackendDriver.source`, `PostgresTableRegistry.declaredTables`,
  `PostgresTableRegistry.refuseOpenTables`,
  `PostgresTableRegistry.refuseWithheldSearch`,
  `PostgresTableRegistry.withholdAsIn`, `PostgresTableRegistry.withholdSearch`, `RealtimeService.listFilterFields`,
  `RealtimeService.narrowsListsOn`, `RealtimeService.resyncSubscriptions`:
  come lavorano tra loro le parti del driver Postgres.
- `CallerSqlOptions.rowsOf`, `RowPrecondition.onlyPresence`: tra le route
  del server e il suo driver.
- `RowTableCellProps.notice`: tra le celle della tabella del pannello stesso.
<!-- /outsidePromise -->

Se implementi uno di questi tipi, un driver o uno store, qualsiasi minor può aggiungere un
membro che dovrai scrivere.

#### Tipi che implementi tu

Questi sono dentro la promessa, ed è il tuo codice a implementarli. Fino alla 2.0, un
membro che aggiungiamo a uno di essi, o a ciò che restituiscono i suoi metodi, è opzionale,
quindi ciò che hai scritto continua a compilare:

<!-- implemented -->
- `AuthAdapter`, per [il tuo sistema di accesso](/docs/backend/auth-adapters/)
- `UserManagementAdapter`, lo `userManagement` di un `AuthAdapter`
- `StorageController`, per [un tuo archivio di file](/docs/backend/storage/)
- `EmailService`, l'`email` di una controfigura di `corabase` nei tuoi test
- `RateLimitStore`, lo `store` dell'opzione `rateLimit`
- `ChannelBus`, per [un trasporto realtime](/docs/backend/realtime-transports/#writing-your-own-transport)
- `OfflineStore`, per [il database offline](/docs/sdk/offline/)
- `AuthStorage`, dove il client conserva la sessione
<!-- /implemented -->

#### Le route HTTP, percorso per percorso

Un percorso che termina con `/*` vale per sé stesso e per tutto ciò che sta sotto, e decide il più lungo che corrisponde. Ogni route registrata dal server ricade sotto uno di questi, e un test confronta la tabella con `contracts/surfaces/http.txt`.

| Percorso | Nella 1.0 | Perché è fuori |
|---|---|---|
| `/api/auth/*`, `/api/data/*`, `/api/storage/*`, `/api/functions/*`, `/api/rpc/*` | Bloccato | |
| `/health`, `/api/health`, `/livez`, `/.well-known/jwks.json` | Bloccato | |
| `/api/auth/keys/*`, `/api/data/:slug/:id/history/*` | Fuori | Chiavi API personali, e cronologia delle righe con il suo ripristino: i loro campi sono ancora scritti in snake_case |
| `/api/auth/platform-signin`, `/api/auth/platform-revoke` | Fuori | Chiamate dalla piattaforma di hosting |
| `/api/admin/*` | Fuori | Le route proprie del pannello di amministrazione e di Studio |
| `/api/cron/*`, `/api/logs/*`, `/api/schema-editor/*` | Fuori | Dove si trovavano queste route di amministrazione prima di passare sotto `/api/admin` |
| `/api/meta/*`, `/api/schema/*`, `/api/docs`, `/api/swagger` | Fuori | Descrivono il progetto a strumenti e persone. Le route nel documento OpenAPI sono bloccate dove lo dice questa tabella; la forma del documento no |
| `/api/push/*` | Fuori | Non ancora definito |
| `/metrics/*` | Fuori | I nomi e le etichette delle metriche seguono ciò che viene misurato |
| `/mcp`, `/api/oauth/*`, `/.well-known/oauth-authorization-server`, `/.well-known/oauth-protected-resource/*` | Fuori | Seguono il Model Context Protocol e il suo standard di accesso |

#### Bloccato così come risponde oggi

Alcune risposte bloccate differiscono tra loro. Restano come sono:

- Una creazione risponde 201. Le scritture bulk e batch rispondono 200, perché una sola può creare, aggiornare e saltare righe.
- Eliminare una riga risponde 204. Eliminare un file, una sessione o più righe risponde 200 con un corpo. Affidati allo stato: il testo di `message` non è promesso.
- `PUT` su una route dei dati funziona come `PATCH` e risponde con l'header `Deprecation: true`. Resta fino alla 2.0.
- L'accesso da dispositivo risponde `authorization_pending`, `slow_down` e gli altri codici della RFC 8628 in minuscolo, come li scrive lo standard.
- I frame socket sono per l'SDK. Alcuni dicono ancora `COLLECTION`, e un errore su un campo o un valore, anche via HTTP, nomina la tabella in `details.collection`.

Prima della 1.0 ogni barrel viene ridotto a questi nomi, e ogni superficie bloccata riceve una baseline applicata, così una rimozione fa fallire la CI (vedi [I gate a presidio di queste regole](/docs/compatibility-gates/)).

### Deprecazione: due release per ogni rimozione

Un nome bloccato se ne va solo dopo una deprecazione. Avviene in tre passi:

1. **Arriva il nome nuovo e quello vecchio resta, come alias.** Entrambi fanno la stessa cosa. La vecchia dichiarazione ha il tag `@deprecated` e indica il sostituto, così il tuo editor la barra, e il changelog la elenca sotto Deprecated.
2. **L'alias avvisa una volta.** Il primo uso in un processo registra un avviso che indica il sostituto. Un tipo non ha un uso da registrare, quindi lì il segno dell'editor è l'unico indizio.
3. **L'alias se ne va, al più presto nella minor successiva prima della 1.0, e nella 2.0 per tutto ciò che è bloccato.** Un nome non viene mai deprecato e rimosso nella stessa release. Ciò che è ancora deprecato quando esce la 1.0 resta fino alla 2.0.

Neanche ciò che un nome *significa* cambia: un comportamento nuovo riceve un nome nuovo. Per ciò che è fuori dalla promessa, gli stessi passi sono l'abitudine e non la promessa.

### Nomi precedenti al cambio di nome

Corabase si chiamava Rebase fino alla 0.39. Corabase non scrive più i vecchi nomi, e
legge ciascuno dei seguenti per tutta la 1.x, registrando un avviso una volta per
processo. Vengono rimossi nella 2.0:

- le variabili d'ambiente `REBASE_*`, lette come i corrispondenti nomi `CORABASE_*`
- un file di progetto `rebase.json`, letto come `corabase.json`
- il binario `rebase`, che esegue `cora`
- la chiave `"rebase"` in `corabase.json`, letta come `"corabase"`
- i nomi dei tool MCP `rebase_*`, serviti come i corrispondenti nomi `corabase_*`
- gli header di richiesta `x-rebase-*`, letti accanto a `x-corabase-*`
- i riferimenti a file `rebase-storage:`, che restano nelle righe che li contengono e
  vengono sempre risolti

Gli alias di codice `Rebase*` (`RebaseClient`, il singleton `rebase` e gli altri) sono
stati rimossi: importa i nomi `Corabase*`. Il CHANGELOG elenca ciascuno con il suo
sostituto.
I nomi che un database contiene già (lo schema di compatibilità `rebase`, i timbri nelle
righe esistenti, i nomi derivati) non vengono mai rinominati: vedi il
[contratto 6](/docs/compatibility-contracts/#6--derived-database-identifiers).

### Decisi così come sono

L'audit dell'API ha trovato strutture che nessuna decisione cambia. Ciascuna è bloccata
così com'è alla 1.0, oppure fuori dalla promessa dove lo indica la tabella sopra:

| Rilievo | Alla 1.0 |
|---|---|
| `count`, `aggregate`, `query` e `bulk` condividono lo spazio `/:slug/:id`, quindi una riga la cui chiave testuale è una di queste parole non può essere letta per id | Bloccato così com'è |
| Gli id dei provider OAuth vengono montati su `/auth/<id>` senza controllo dei nomi riservati | Bloccato così com'è |
| Un canale realtime (broadcast, presence, cronologia conservata) è aperto a ogni client in grado di nominarlo | Bloccato come comportamento predefinito. Regole su chi può parteciparvi potranno essere aggiunte nella 1.x, per i progetti che le richiedono |
| Tre porte SQL, dove `corabase.sql` aggira la RLS con il nome più semplice mentre `sqlAsAdmin` e `getSql(c)` girano sotto la RLS | Bloccato così com'è |
| Sette opzioni `storage*` piatte accanto alle opzioni annidate `jobs`, `push`, `mcp` e `history` in `CorabaseBackendOptions` | Bloccato così com'è |
| `setDefaultBackend`, `configureJwt` e `configureAccess` nella root del server | Fuori dalla promessa |
| `_setCorabaseMock` nella root del server | Fuori dalla promessa: un helper di test, in trasferimento a `@corabase/server/testing` |
| Tipi di opzioni che nulla esporta (`RenditionCacheConfig` e altri) | Bloccato così com'è |
| `CorabaseApiError` sia come interfaccia sia come classe | Bloccato così com'è |
| L'opzione `tables`, che in un punto indica le tabelle scritte dall'utente e in un altro le tabelle compilate | Bloccato così com'è |
| `@corabase/server/esm-resolve-cache` come entry point | Fuori dalla promessa |
| `signInWithLinkedin` accanto a `signInWithGitHub` | Bloccato così com'è |
| `cron.toggleJob(id, enabled)` | Fuori dalla promessa (piano di amministrazione) |
| Il client che indovina gli slug quando non riceve `tables` | Bloccato così com'è |
| `sort` in `customizeTable` accanto a `orderBy` in `CollectionPanel` | Bloccato così com'è |
| `FormContext.formex`, che passa a un campo personalizzato il controller di `@corabase/forms` | Bloccato così com'è |
| `any` nei tipi pubblicati | Bloccato così com'è |
| `--json` su una pipe, che segue tre regole | Una sola regola: JSON con `--json` o `CORABASE_JSON=1`, mai perché stdout è una pipe |
| Comandi con due grafie (`auth reset-password` e `users reset-password`, `cron` e `cloud cron`) | Bloccato così com'è |
| `ALLOW_REGISTRATION` accanto a `DISABLE_SELF_REGISTRATION` | Bloccati come due controlli: `ALLOW_REGISTRATION=false` ammette ancora il primo utente (la finestra di bootstrap), `DISABLE_SELF_REGISTRATION=true` no |
| Flag, codici di uscita e risultato JSON di `rls-check`; i componenti e le props dello UI kit; i nomi dei ruoli dei token in `theme.css` | Bloccato, ancora senza gate |

## I contratti con versione

I valori seguenti vengono letti direttamente dal codice sorgente; considera i riferimenti ai file come l'unica
fonte di verità e questa tabella come una mappa.

```bash
grep -rn "BUNDLE_FORMAT_VERSION =\|RUNTIME_CONTRACT_VERSION =" packages/types/src/types/project_manifest.ts
grep -n "AUTH_SCHEMA_VERSION =" packages/server-postgres/src/auth/schema-version.ts
```

| # | Contratto | Dichiarato in | Verificato in | Direzione di compatibilità |
|---|---|---|---|---|
| 1 | intervallo `corabase` in `corabase.json` | il progetto dell'utente | solo l'accettazione dei deploy di Corabase Cloud: né la CLI né un runtime self-hosted valutano l'intervallo | il progetto specifica quali runtime accetta |
| 2 | `BUNDLE_FORMAT_VERSION` | `packages/types/src/types/project_manifest.ts` | `packages/server/src/boot/bundle.ts` | **retrocompatibile** dove il layout lo consente — il formato 3 rifiuta i formati 1 e 2 |
| 3 | `RUNTIME_CONTRACT_VERSION` | stesso file | stesso file | **resta 1** — il runtime si adatta a ogni bundle compilato per 1; viene rifiutato solo un bundle precedente alla 0.40 |
| 4 | `AUTH_SCHEMA_VERSION` | `packages/server-postgres/src/auth/schema-version.ts` | all'avvio, su `cora.schema_meta` | **solo in avanti (forward only)** — un runtime più recente migra i database obsoleti |
| 5 | `manifest.schemaVersion` | emesso da `cora build` | inviato dall'SDK come `x-corabase-schema` se configurato | informativo — identifica lo schema rispetto al quale è stato compilato un client |
| 6 | Identificatori derivati del database | `contracts/derived-names.txt` | `pnpm check:derived-names` | **bloccato (frozen)** — un nome emesso da una release non viene mai ricalcolato |

Come si comporta ciascuno, e quando viene incrementato, è descritto in
[Contratti con versione](/docs/compatibility-contracts/).

## Cosa *non* è bloccato

Esposto chiaramente, affinché nessuno deduca una promessa mai fatta:

- Prima della 1.0, l'API TypeScript scritta dall'utente — `defineTable` e `customizeTable`, opzioni di
  `initializeCorabaseBackend`, props dell'admin, nomi dei metodi dell'SDK. La versione 0.31 ha sostituito le collection
  con le tabelle in una minor, con un codemod che dimostra l'invarianza dell'SQL generato. Le breaking change
  vengono introdotte nelle minor e sono annunciate nel changelog. Dalla 1.0, i nomi elencati in
  [Cosa promette la 1.0](#cosa-promette-la-10) sono bloccati.
- `@corabase/studio` oltre a `CorabaseStudio` e alla sua configurazione, `@corabase/mcp`,
  `@corabase/inference`, `@corabase/plugin-*` — questi si evolvono più rapidamente e contano il
  minor numero di utilizzatori.
- Qualsiasi elemento all'interno della directory `src/` di un pacchetto che non sia riesportato dal relativo file barrel.
  `packages/client/src/index.ts` include una nota che spiega come il proprio elenco di esportazioni
  sia curato meticolosamente per evitare che un export interno diventi pubblico accidentalmente.
- Lo schema di database delle *tue* tabelle. Quello appartiene a te; Corabase gestisce unicamente
  lo schema `cora`, con accanto `rebase` quando un database ha lasciato quel nome (0.40) —
  lo schema di compatibilità che conserva i vecchi nomi — e, su un database configurato prima
  della 0.13, il vecchio schema `auth` finché l'avvio non lo dismette definitivamente.

## Risorse correlate

- [Contratti con versione](/docs/compatibility-contracts/) — i sei contratti uno per uno, e quando ciascuno viene incrementato
- [Gate di compatibilità](/docs/compatibility-gates/) — i test che presidiano questa pagina, e come modificare un contratto

- [Aggiornamento](/docs/upgrading/) — cosa si è effettivamente rotto, release per release
- [Changelog](/docs/changelog/) — ogni modifica, comprese quelle che non hanno rotto nulla
- [Runtime & Bundles](/docs/architecture/runtime-and-bundles/) — contratto 3 — il formato di bundle rispetto al quale un progetto distribuito è già compilato
