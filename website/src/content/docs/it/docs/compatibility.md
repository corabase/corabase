---
sourceHash: 67fea7de3bf572c0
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
| REST API + SDK generato | Stabile | Route, nomi delle query, header e cookie hanno una baseline (`contracts/surfaces/http.txt` e `wire.txt`; una rimozione fa fallire la CI; vedi [I gate a presidio di queste regole](#i-gate-a-presidio-di-queste-regole)); `client-sdk-e2e` guida register → sign-in → letture con ambito RLS → refresh → storage → realtime end-to-end |
| Auth — email/password, OAuth, OIDC, magic link, codice monouso | Stabile | Sono inclusi dodici provider OAuth. Lo schema di autenticazione è un contratto con versione, impresso e verificato all'avvio |
| Auth — MFA (TOTP) | Beta | Registrazione, verifica e recupero funzionano e sono testati. La rotazione delle chiavi è implementata per la chiave di crittografia, e un amministratore reimposta il fattore di un utente bloccato dalle azioni utente di Studio (`DELETE /api/admin/users/:uid/mfa`) |
| Row-level security | Stabile | Il punto di forza del prodotto. `pnpm rls:check` verifica un database attivo rispetto a quindici controlli, e la suite e2e RLS viene eseguita a ogni push |
| Storage | Stabile | Locale, S3 e GCS. Default-deny in produzione a partire dalla versione 0.17.0, e lo scaffold include un hook authorize |
| Realtime | **Beta** | Ogni frame è una lettura sotto l'ambito RLS specifico del proprio sottoscrittore. I socket di un utente su un elenco condividono tale lettura, e un elenco filtrato su una colonna della riga (`where owner == me`) viene interrogato solo quando una scrittura può raggiungerlo: 5.000 utenti che osservano ciascuno le proprie righe costano **una** sola lettura per scrittura, con ~305 ms per la consegna (misurato, `tooling/scripts/bench-realtime-fanout.mts`). Il limite è rappresentato da un elenco ristretto solo da RLS: una lettura per utente distinto per scrittura, quindi 5.000 utenti sullo stesso elenco non filtrato equivalgono a 5.000 letture e a ~2,6 s per completare il fan-out. Corretto a qualsiasi scala; filtra sulla colonna letta dalla policy per rimanere a una sola lettura |
| Vector search (pgvector) | Beta | Ogni colonna vettoriale riceve per impostazione predefinita un indice HNSW per la distanza del coseno, regolabile per colonna tramite `col.vector({ dimensions, index })` (metodo, distanze, parametri di compilazione) o disattivabile, lasciando una scansione esatta. pgvector non può indicizzare una colonna più ampia di 2.000 dimensioni, pertanto queste rimangono non indicizzate ed eseguono una scansione |
| Offline sync | Beta | Le mutazioni includono chiavi di idempotenza rispettate dal server, e i difetti di perdita di dati rilevati durante l'audit di luglio sono stati corretti. Il modello di conflitto è last-write-wins senza merge per campo |
| Entity history | Stabile | Basato su snapshot, protetto da una suite dedicata |
| Functions e cron job | Stabile | L'entry point portabile (`@corabase/server/functions`) è un contratto con versione con una propria sezione API-surface |
| Server MCP + agent skills | Beta | `@corabase/mcp` viene eseguito su stdio: cinquantatré tool, bearer auth per progetto, i tool distruttivi rifiutano target non locali a meno che non vi sia un opt-in esplicito. Dalla 0.21 il server può anche montare un endpoint `/mcp` remoto — OAuth 2.1, diciassette tool di dati (i quattro per le saved app sono sperimentali), ogni chiamata sotto l'RLS dell'utente autenticato — disattivato a meno che `CORABASE_MCP_ENABLED=true`, e solo per Postgres |
| Studio (SQL, schema, RLS, API explorer) | Beta | Utilizzato quotidianamente su progetti reali. Il branching è presente nel pacchetto OSS e deliberatamente non esposto in Corabase Cloud, poiché il passaggio di una distribuzione attiva su un branch non è ancora supportato |
| CMS + admin panel | Beta | Completo per CRUD, relazioni, campi di storage e ruoli. **La tabella dati non possiede semantica di griglia** — nessun `role`, nessun `aria-rowindex`, `tabIndex` rimosso — pertanto gli utenti con tastiera e screen reader non possono utilizzare la vista principale. Nessuna bozza, nessun contenuto per locale, nessun rich-text a blocchi |
| Database di sviluppo gestito PGlite | Beta | `cora dev` senza configurazione e senza Docker. Una sessione alla volta, quindi le richieste vengono serializzate e la concorrenza non può essere riprodotta; i comandi basati su Atlas (`db push`, `generate`, `migrate`) pianificano le modifiche su una seconda istanza PGlite temporanea avviata per il comando; `db branch` non funziona in questo contesto e restituisce un messaggio apposito |
| Helm chart | Beta | Esegue il rendering della topologia split-process e viene pubblicato nel registry OCI a ogni release. L'impostazione predefinita rimane un singolo container |
| `@corabase/firebase` | Sperimentale | Firestore come sorgente che l'admin panel legge direttamente, accanto alle tabelle del backend: `defineFirestoreCollection` in `frontend/src/cms`, passata come `externalCollections`. Nessuna RLS, nessuna interfaccia SQL; il set di funzionalità di Postgres non viene trasferito. Il driver Firestore ignora i gruppi di filtri `or(...)`/`and(...)`, quindi una query che ne utilizza uno legge tutte le righe consentite dai suoi filtri semplici |
| Corabase Cloud | **Beta privata** | Attivo, esegue tenant reali, con accessi aperti a scaglioni. Non self-service |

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

| Superficie | Bloccato | Fuori dalla promessa |
|---|---|---|
| Schema (`@corabase/server/schema`) | `defineTable`, `defineAuthTable`, `defineView`, `defineRpc`, `col.*` e i suoi builder, `json.*`, `rel.*`, `pgEnum`, `sql`, `policy.*`, gli hook di tabella, `.transform()`, `InferRow`, `InferInsert`, `InferUpdate`, `database`, `bucket`, `queue`, `topic`, `StorageAuthorize`, `composeTableHooks` | Le costanti di brand, i rewriter `LEGACY_*` |
| Funzioni (`@corabase/server/functions`) | `defineFunction`, `defineCron`, `corabase`, `logger`, gli helper di autenticazione `get*`, `has*`, `is*` e `require*`, `getSql`, `getSignal`, `rateLimit`, `getEnv`, `requireEnv`, `waitUntil`, `ApiError` | I dettagli interni di `HonoEnv` |
| Root del server (`@corabase/server`) | `initializeCorabaseBackend`, `createCorabaseBackend`, `CorabaseBackendOptions`, `loadEnv`, le factory dei provider OAuth, `createCustomAuthAdapter`, i controller di storage, `createEmailService`, l'API dei job, i tipi dei tool MCP | Il contratto del driver (in trasferimento a `@corabase/server/driver`), gli helper di test (in trasferimento a `@corabase/server/testing`), il codice di bundle, avvio, pod, metriche e probe |
| Postgres (`@corabase/server-postgres`) | `createPostgresAdapter`, `createPostgresDatabaseConnection`, `openCorabase`, `postgresDriverConfigFromEnv` | Gli helper della CLI, le tabelle di autenticazione drizzle, i dettagli interni di CDC e branching |
| HTTP | Route di autenticazione; route dei dati (list, query, count, get con `ETag`, create, update con `If-Match`, delete, bulk, batch, nested); route di storage; funzioni e RPC; frame realtime; `/health`, `/livez`, JWKS; l'envelope degli errori REST e `{data, meta}` | `/api/admin/*`, i frame socket di Studio |
| SDK client (`@corabase/client`) | `createCorabaseClient` e le sue opzioni, il CRUD delle tabelle e il query builder, `listen` e `observe`, il nucleo dell'autenticazione (`signUp`, `signInWithEmail`, `signInWithOAuth`, `signOut`, la sessione), lo storage, `functions.invoke`, `rpc`, `batch`, `realtime.channel`, la configurazione offline e il `database.types.ts` generato | Il piano di amministrazione (utenti, chiavi, backup, schema, cron), gli helper Apple JS, `@corabase/codegen` |
| Admin (`@corabase/app`, `@corabase/cms`) | `Corabase`, `CorabaseAuth`, `CorabaseCMS`, `CorabaseShell`, `customizeTable` e i suoi tipi di opzioni, gli hook delle righe (`useRows`, `useRow`, `useRowWrites`, `useRowCount`, `useAggregate`), `CollectionPanel`, i componenti di form e di dettaglio del record, le azioni integrate, un unico meccanismo di slot, un unico `FieldProps`, `CorabasePlugin`, le cinque funzioni del plugin Vite | Gli oggetti di contesto (usa gli hook `use*`), `cms-types` come pacchetto, `forms`, `app/debug`, le app salvate |
| UI kit (`@corabase/ui`) | Circa 45 componenti (nomi e props), `cls`, `ErrorBoundary`, `Icon`, i nomi dei ruoli dei token | Le classi generate, i mixin, le icone per nome, i grafici, i dettagli interni di `VirtualTable` |
| CLI | `init`, `dev`, `build`, `start`, `upgrade`, `schema generate`, `schema introspect`, `schema stale`, `db push`, `db generate`, `db migrate`, `generate-sdk`, `doctor`, `verify`, `status`, `skills install` e i loro flag documentati | `cora cloud`; i comandi per dati, utenti, log e console; `eject`; `db branch` |
| Configurazione e ambiente | Le chiavi di `corabase.json` (`$schema`, `corabase`, `apps.*`, `telemetry`), i percorsi fissi del progetto, le variabili d'ambiente pubbliche, cioè tutte quelle descritte nella documentazione (`DATABASE_URL`, `JWT_*`, `CORABASE_SERVICE_KEY`, `STORAGE_TYPE` con `S3_*` e `GCS_*`, `SMTP_*` e altre; l'elenco è `tooling/scripts/env-registry.mjs`), lo schema `cora`, i ruoli `cora_user`, `cora_admin` e `cora_admin_request`, gli header `x-corabase-*` | Le variabili interne di quell'elenco: il plumbing `CORABASE_*` non documentato |

Prima della 1.0 ogni barrel viene ridotto a questi nomi, e ogni superficie bloccata riceve
una baseline applicata, così una rimozione fa fallire la CI (vedi
[I gate a presidio di queste regole](#i-gate-a-presidio-di-queste-regole)).

### Deprecazione: due release per ogni rimozione

Un nome pubblico rinominato o spostato mantiene la vecchia grafia per almeno una minor,
come dichiarazione con il tag `@deprecated` che indica il sostituto, così il tuo editor
la barra. Una funzione deprecata registra inoltre un avviso una volta per processo. La
rimozione arriva in una release successiva, mai in quella che depreca. Tutto ciò che è
ancora deprecato quando esce la 1.0 resta fino alla 2.0.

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
righe esistenti, i nomi derivati) non vengono mai rinominati: vedi il contratto 6 più sotto.

### Decisi così come sono

L'audit dell'API ha trovato strutture che nessuna decisione cambia. Ciascuna è bloccata
così com'è alla 1.0, oppure fuori dalla promessa dove lo indica la tabella sopra:

| Rilievo | Alla 1.0 |
|---|---|
| `count`, `aggregate`, `query` e `bulk` condividono lo spazio `/:slug/:id`, quindi una riga la cui chiave testuale è una di queste parole non può essere letta per id | Bloccato così com'è |
| Gli id dei provider OAuth vengono montati su `/auth/<id>` senza controllo dei nomi riservati | Bloccato così com'è |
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

### 1 — `corabase` in `corabase.json`

Un intervallo semver, interpretato come il campo `engines` in un `package.json`: specifica quali versioni
del runtime sono accettate da questo progetto. È denominato deliberatamente `corabase` anziché `runtime`,
poiché `runtime` indica già *chi possiede il processo* (`managed` | `custom`) all'interno di un'app. Un manifest
scritto prima del cambio di nome in Corabase riporta `rebase`, che viene ancora letto.

### 2 — `BUNDLE_FORMAT_VERSION` (attualmente 3)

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

### 3 — `RUNTIME_CONTRACT_VERSION` (attualmente 1)

La versione major del contratto bundle↔runtime. Distinta dalla versione del pacchetto `@corabase/server`,
che può rilasciare qualsiasi numero di minor e patch mentre questa rimane invariata.

**Resta a 1 e non viene mai incrementato.** Il contratto 1 è la promessa che ogni
immagine runtime esegue ogni bundle già distribuito su di essa. Quando una modifica al
framework romperebbe un bundle più vecchio su un'immagine più recente, l'immagine si
adatta al bundle che carica (legge le versioni proprie del bundle e si comporta di
conseguenza); non rifiuta mai un bundle compilato per il contratto 1 e non lo manda mai
in un crash loop. Una modifica che un vecchio bundle non può sopportare viene
riprogettata finché non può, oppure usa `BUNDLE_FORMAT_VERSION` per un cambio di layout,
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

### 4 — `AUTH_SCHEMA_VERSION` (attualmente 2)

Impresso in `cora.schema_meta` e confrontato all'avvio. Un runtime **rifiuta di avviarsi**
a fronte di un database migrato da una versione del framework più recente, anziché operare su una struttura
che non comprende — durante un rolling deploy, questa è la differenza tra metà del parco istanze
che restituisce errori e metà che corrompe i dati.

La migrazione in avanti è automatica: `ensureAuthTablesExist` aggiorna un database precedente.
Si noti che questo blocco di migrazione è deliberatamente racchiuso in un `try/catch` e genera
log anziché lanciare eccezioni — un avvio zoppicante è preferibile a un crash loop — quindi
**"si è avviato" non dimostra nulla**. Ogni asserzione nella suite di aggiornamento legge invece
il catalogo o i dati effettivi.

**Incrementalo quando** una migrazione non deve essere saltata da un runtime precedente. Non incrementarlo
per una colonna additiva e retrocompatibile; c'è un esempio pratico di tale valutazione in
`packages/server-postgres/src/auth/ensure-tables.ts`.

### 5 — `manifest.schemaVersion`

<span class="since-badge" data-since="0.43">Da 0.43</span>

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

<span class="since-badge" data-since="0.43">Da 0.43</span>

Altri tre segnali identificativi, nessuno dei quali funge da gate da solo:

- **`GET /api/meta/schema-version`** non è autenticato e risponde con lo `schemaVersion`
  del progetto *e* con il relativo `runtime` (`version` e `contract`). Un job di CI che confronta
  il proprio SDK generato con un progetto attivo non necessita di credenziali, così come un client
  che interroga il runtime con cui sta comunicando.
- **`x-corabase-client: js/<version>`** viene allegato a ogni richiesta inviata da
  `@corabase/client`, e come `client` nel frame `AUTHENTICATE` del socket realtime. Il
  server lo registra e non rifiuta nulla a causa sua. È il modo in cui un server può
  sapere quali SDK lo chiamano ancora prima che cambi una struttura wire; una richiesta
  senza di esso proviene da un SDK precedente alla 0.43 o da qualcos'altro.

  Decide anche quale forma prende una risposta dove una forma è cambiata per la 1.0. Un frontend in produzione mantiene l'SDK con cui è stato compilato mentre il runtime sotto di esso viene aggiornato, quindi un server risponde con una forma cambiata solo a un SDK che la legge: `js/<version>` pari o superiore a `0.43.0-0` (`NEW_WIRE_SHAPES_SINCE` in `@corabase/server`; contano ogni prerelease della 0.43 e ogni release candidate della 1.0). Tutti gli altri, compreso un chiamante che non invia l'header, ricevono per tutta la 1.x le risposte di prima della 0.43:

  |   | Un SDK 0.43 o successivo | Tutti gli altri |
  | --- | --- | --- |
  | Database indietro rispetto al codice (`42P01`, `42703`) | `DATABASE_SCHEMA_STALE` | `SCHEMA_DRIFT` |
  | Un `x-corabase-schema` obsoleto, come `cause.code` | `CLIENT_SCHEMA_STALE` | `SCHEMA_DRIFT` |
  | `GET /api/storage/list` | `{ data: { prefixes, items }, meta: { limit, hasMore, nextCursor? } }` | `{ data: { prefixes, items, nextPageToken? } }` |
  | `GET /api/storage/metadata/` senza oggetto | `404`, `NOT_FOUND` | `404 { data: null, fileNotFound: true }` |
  | `DELETE /api/storage/file/` senza file | `400`, `BAD_REQUEST` | `200 { message: "No file to delete" }` |
  | Frame del socket `error` | `payload.error` è `{ message, code }`; campi di instradamento solo in cima | `payload.error` una semplice stringa senza codice, ripetuta come `error` in cima; `channel` anche in `payload` |
  | Frame del socket `ERROR` su un canale | `channel` solo in cima | `channel` in cima e in `payload` |

  Il socket decide in base al `client` del frame `AUTHENTICATE`; un socket che non ha effettuato l'accesso riceve le risposte di prima della 0.43. I nomi delle richieste non sono condizionati: un server legge la grafia della 1.0 e quella precedente (`limit` e `maxResults`, `after` e `pageToken` in un elenco storage; `vectorSearch` e `vector_search`, `vectorDistance` e `vector_distance`, `vectorThreshold` e `vector_threshold`, `onConflict` e `on_conflict` nella data API). L'envelope e il frame di errore del socket sono pubblicati come JSON Schema: `https://corabase.dev/schemas/error-envelope.json` e `https://corabase.dev/schemas/socket-error-frame.json`.
- **`User-Agent: corabase-cli/<version>`** viene allegato a ogni richiesta `cora cloud`.
  Il wire format del control plane si evolve più rapidamente rispetto a quanto pubblicato su npm,
  pertanto deve poter rispondere a un client obsoleto con `CLI_TOO_OLD` e la versione minima —
  operazione possibile solo per un chiamante che dichiara la propria identità.

### 6 — Identificatori derivati del database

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

## I gate a presidio di queste regole

Nulla di quanto sopra è una semplice convenzione — ognuno di questi punti dispone di un test che fallisce in caso di violazione:

| Gate | Cosa vincola |
|---|---|
| `pnpm verify:corpus` | ogni struttura di bundle mai rilasciata, avviata sul runtime attuale. Le fixture in `tests/fixtures/bundles/` sono **scritte a mano e bloccate** — una fixture rigenerata dal builder cambierebbe ogni volta che il builder viene modificato |
| `pnpm verify:selfhost` | un bundle reale compilato, impacchettato, avviato e interrogato esattamente come farebbe un browser |
| `upgrade-e2e.test.ts` | vecchi schemi di database (`schema-snapshots/`) gestiti dal runtime corrente |
| `tests/e2e/tests/cli-init-e2e.ts` | un progetto generato tramite scaffolding e installato da **tarball reali**, non da collegamenti del workspace |
| `tests/e2e/tests/client-sdk-e2e.ts` | il percorso dell'utente finale: register → sign in → letture con ambito RLS → refresh → storage → realtime |
| `pnpm check:derived-names` | ogni nome di colonna, vincolo, junction, enum e policy derivato dal framework — verificando inoltre che boot e `db push` li derivino in modo identico |
| `pnpm rls:check` | le policy dello schema generato |
| `pnpm check:api-surface` | ogni export e i relativi membri dei cinque pacchetti forniti dall'immagine — `@corabase/server`, `types`, `client`, `common`, `utils` — oltre a tre sottopercorsi, `@corabase/server/functions`, `@corabase/server/schema` e `@corabase/common/migrate`, rispetto alle otto sezioni di `contracts/server.api.txt`. Questi sono i pacchetti per cui `infra/docker/entrypoint.mjs` crea collegamenti simbolici sulle copie del bundle distribuito, quindi la rimozione di un export da uno di essi non è un errore di compilazione per nessuno — è un errore di avvio per l'intero parco istanze, durante un rollout che nessuno ha richiesto |
| `pnpm check:surfaces` | una baseline per ogni superficie pubblica in `contracts/surfaces/`: `http.txt` (route, nomi delle query, codici di errore), `wire.txt` (header, cookie, frame socket, ruoli, le funzioni SQL `cora.*`, prefissi delle chiavi API), `cli.txt` (comandi e flag), `config.txt` (chiavi di `corabase.json`), `env.txt` (variabili d'ambiente) e `deprecated.txt` (alias che gli editor non vedono), che deve restare vuoto e fallisce quando non lo è. Nelle altre una rimozione fallisce, in locale e in CI, finché non viene registrata di proposito; un'aggiunta viene scritta nel file e segnalata con un avviso in CI. Vedi [Non ancora protetto da gate](#non-ancora-protetto-da-gate) |
| `pnpm check:surfaces:exports` | gli export `.d.ts` compilati di `@corabase/app`, `cms`, `server-postgres`, `studio` e `ui`, rispetto a `contracts/surfaces/exports.txt`, e ogni export JavaScript dei cinque pacchetti forniti dall'immagine, compresi i nomi nascosti nei loro tipi, rispetto a `runtime-exports.txt`. Applicata come sopra. Viene eseguito dopo la build e rifiuta un `dist` non aggiornato |
| `pnpm test:gates` | i test interni dei gate stessi, eseguiti sulle fixture — ottanta file, tra cui `check:api-surface` e il controllo release-bump descritto sotto — in modo che un gate che smette di monitorare ciò che dovrebbe proteggere fallisca qui. `check:api-surface` ha trascorso la sua intera esistenza incapace di rilevare la scomparsa di un membro da `const corabase` |
| `node tooling/scripts/check-release-bump.mjs` | che il livello di incremento (bump) associato a una release corrisponda a quanto modificato rispetto alle baseline sopra indicate — eseguito da `publish.yml` prima che il changelog venga registrato |
| saas CI | il control plane compilato rispetto al branch `main` di questo repository, sui propri push e ogni notte (nightly) |

**Registra una fixture del bundle e uno snapshot dello schema una volta per release.** Il valore
di entrambi i corpus risiede interamente nell'anzianità del reperto più vecchio, e nessuno dei due può
essere ricostruito retroattivamente.

### Non ancora protetto da gate

La tabella sopra rappresenta ciò che viene garantito. Di seguito sono riportate le parti della policy non
ancora presidiate, elencate affinché nessuno vi legga promesse inesistenti:

- **Le baseline delle superfici fissano nomi, non strutture.** `check:surfaces` e
  `check:surfaces:exports` falliscono quando un nome scompare dal formato HTTP wire, dalla
  CLI, da `corabase.json`, dalle variabili d'ambiente o dagli export dei pacchetti di
  amministrazione. Una modifica al corpo di una risposta viene ancora rilevata solo da una
  suite e2e che si trovi per caso a leggerlo, tranne l'envelope di errore e il frame di
  errore del socket, che hanno un JSON Schema. Non hanno una baseline nemmeno ciò che un
  comando della CLI stampa con `--json` quando va a buon fine e le colonne delle tabelle `cora`.
- **`data:stage` e `admitScopes` di `defineFunction` sono sperimentali.** Servono alla coda di
  revisione, che non è ancora pubblicata, e possono ancora cambiare nome.
- **Le correzioni arrivano solo all'ultima minor.** Nessuna minor precedente riceve
  correzioni, comprese quelle di sicurezza. La finestra di deprecazione è la regola delle
  due release descritta in [Cosa promette la 1.0](#cosa-promette-la-10).
- **Una release da CI non registra nessuno dei due corpus.** Il workflow di pubblicazione non registra alcuna fixture
  di bundle né alcuno snapshot di schema; solo lo script di rilascio locale tenta di farlo, e genera un avviso
  anziché interrompersi quando non ci riesce. Dalla 0.18 alla 0.21 non è presente alcuno snapshot di progetto registrato.

## Modificare un contratto

1. Determina quale dei sei contratti viene coinvolto. La maggior parte delle modifiche non riguarda
   nessuno di essi — ma "nessuno dei sei" non significa "privo di rischi". Rimuovere o rinominare
   un export di `@corabase/server`, o un suo membro, non appartiene a nessuno dei sei ed è la modifica
   più pericolosa in assoluto in questo repository, poiché il codice che va a rompere è già compilato
   e non verrà ricompilato. `pnpm check:api-surface` è ciò che presidia questo limite, e
   [Cosa promette la 1.0](#cosa-promette-la-10) indica quali nomi sono bloccati.
2. Aggiungi prima una fixture o uno snapshot per la **vecchia** struttura e verifica che il test passi.
3. Applica la modifica e incrementa la costante.
4. Verifica che la vecchia fixture passi ancora, oppure che fallisca *con il messaggio necessario all'utente*.
   Entrambi sono esiti validi; il silenzio non lo è.
5. Per il contratto 3, pianifica la ricompilazione di ogni bundle distribuito prima di procedere con il merge.
6. Il contratto 6 rappresenta l'eccezione ai passaggi 3 e 4: non c'è alcuna costante da incrementare
   né alcuna versione su cui opporre un rifiuto, poiché una colonna non reca alcun indicatore di versione.
   Il passaggio alternativo consiste nel decidere di non applicare la modifica — consulta la sezione
   precedente per vedere quale sia l'alternativa.

## Risorse correlate

- [Aggiornamento](/docs/upgrading/) — cosa si è effettivamente rotto, release per release
- [Changelog](/docs/changelog/) — ogni modifica, comprese quelle che non hanno rotto nulla
- [Runtime & Bundles](/docs/architecture/runtime-and-bundles/) — contratto 3 — il formato di bundle rispetto al quale un progetto distribuito è già compilato
