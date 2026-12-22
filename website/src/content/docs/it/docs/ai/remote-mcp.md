---
sourceHash: d349264af51ad096
title: L'endpoint MCP remoto
sidebar_label: Endpoint MCP remoto
description: Espone MCP da un backend distribuito su /mcp, consentendo alle persone che usano la tua app di connettere Claude o Cursor a proprio nome — OAuth con schermata di consenso, diciassette tool sotto tre scope, ogni chiamata soggetta alla propria row-level security.
---

:::tip[Stai connettendo Claude ai tuoi progetti?]
Per quello c'è il [connettore Corabase](/docs/ai/corabase-connector/): un unico connettore per
tutti loro, a cui un server self-hosted si unisce con `cora cloud connect`. Questa
pagina è destinata alle persone che **usano** la tua app.
:::

Il [server MCP](/docs/ai/mcp/) è uno strumento per sviluppatori: viene eseguito sulla tua macchina e gestisce una service key o una chiave API. Un backend distribuito può anche esporre MCP autonomamente, su `/mcp`, per le persone che usano la tua applicazione. L'assistente connesso da uno di essi legge e scrive nel progetto **come tale persona**, e ogni chiamata viene eseguita con la propria row-level security.

È disattivato a meno che non venga abilitato, ed entrambe le variabili sono obbligatorie:

```bash
CORABASE_MCP_ENABLED=true
CORABASE_PUBLIC_URL=https://app.example.com   # this deployment's real origin
```

Senza `CORABASE_PUBLIC_URL`, un secret JWT o un driver dati in grado di limitare l'ambito di una query a un singolo utente, l'endpoint rifiuta di montarsi e ne spiega il motivo nel log di avvio. Nessun `CORABASE_ROLE` lo attiva.

Una distribuzione che risponde su più di un nome, come un vecchio dominio mantenuto mentre i client migrano a uno nuovo, elenca gli altri in `CORABASE_PUBLIC_URL_ALIASES`:

```bash
CORABASE_PUBLIC_URL=https://app.example.com
CORABASE_PUBLIC_URL_ALIASES=https://app.example.org   # comma-separated origins
```

Una richiesta a un alias riceve documenti, un issuer e una challenge che specificano quell'alias, in modo che un client connesso con uno qualsiasi dei due URL continui a funzionare e un token generato per uno qualsiasi di essi venga accettato. A un Host non presente nell'elenco viene risposto come `CORABASE_PUBLIC_URL`. Una voce che non costituisce un'origine viene ignorata con un avviso.

`cora dev` è l'unica eccezione: attiva `/mcp` per il server che avvia, e tale server indica il proprio indirizzo, `http://localhost:<port>`, come URL pubblico, quindi non c'è nulla da configurare. Una riga `CORABASE_MCP_ENABLED` nella shell o in `.env` ha comunque la precedenza, incluso `false`. Il banner di sviluppo stampa l'endpoint su una riga `MCP:` una volta montato.

## Connettere un client

```bash
cora mcp connect            # pick the clients to connect, from a list
cora mcp connect --client claude-code,cursor
cora mcp connect --print    # the URL, the command and the install links; changes nothing
cora mcp url                # the URL alone
```

`cora mcp connect` chiede al server dove si trova `/mcp`, leggendo il documento pubblicato su `/.well-known/oauth-protected-resource/mcp`, così l'URL risulta corretto dietro un proxy, sotto `CORABASE_PUBLIC_URL`, o su una porta di sviluppo che è cambiata. Dopodiché connette ciascun client selezionato:

| Client | `--client` | Cosa succede |
|---|---|---|
| Claude Code | `claude-code` | Esegue `claude mcp add --transport http <name> <url>` |
| Cursor | `cursor` | Apre il link di installazione di Cursor |
| VS Code | `vscode` | Apre il link di installazione di VS Code |
| Claude (claude.ai, desktop, mobile) | `claude` | Mostra i passaggi per Impostazioni → Connettori, con l'URL da incollare |
| ChatGPT | `chatgpt` | Mostra i passaggi per le impostazioni del suo connettore |

I client trovati già installati risultano già selezionati. Claude e ChatGPT si connettono dai propri server, che non possono raggiungere `localhost`, quindi rispetto a un server di sviluppo vengono indicati come richiedenti un progetto distribuito. `--client all` li include tutti. Senza un terminale, o con `--json`, e senza `--client`, il comando stampa l'output corrispondente a `--print` e non connette nulla.

Il server interrogato è quello del progetto: `CORABASE_BASE_URL`, altrimenti l'istanza attiva di `cora dev`. `--cloud` interroga il progetto Corabase Cloud a cui la directory è collegata, e `--url <server>` un qualsiasi backend. Un server con `/mcp` disattivato non risponde nulla su tale percorso, e il comando indica come attivarlo.

Il server viene registrato con il nome del progetto, con il suffisso `-local` per le istanze su questa
macchina, in modo da poter connettere contemporaneamente sia un progetto locale che uno distribuito; `--name`
consente di modificarlo. Non viene mai chiamato `corabase`, che è il nome del [server MCP
per sviluppatori](/docs/ai/mcp/) nel file `.mcp.json` di un progetto, che verrebbe altrimenti
nascosto da un secondo server con lo stesso nome.

Il pannello di amministrazione offre gli stessi passaggi. Il suo drawer include un pulsante **Connect AI** che mostra l'URL pubblicato dal server, il comando `claude mcp add`, i link di installazione per Cursor e VS Code e, su un progetto distribuito, i passaggi del connettore per Claude e ChatGPT. Sotto di essi elenca gli agenti che l'utente autenticato ha connesso, ciascuno con un'opzione per disconnetterlo. Tutti gli utenti autenticati vedono il pulsante quando `/mcp` è attivo. Quando è disattivato, è visibile solo agli amministratori, insieme alle istruzioni per attivarlo.

## Cosa ottiene una connessione

- **OAuth, con una schermata di consenso.** Un client individua il server di autorizzazione tramite `/.well-known/oauth-protected-resource`, si registra autonomamente (la registrazione dinamica è attiva per impostazione predefinita; `CORABASE_MCP_OPEN_REGISTRATION=false` la limita ai client registrati esplicitamente) e reindirizza l'utente a una schermata di consenso che ne esegue l'accesso tramite la rotta `/auth/login` esistente. A un account con autenticazione a due fattori viene quindi richiesto il codice di autenticazione o un codice di ripristino, tramite le rotte `/auth/mfa/challenge` esistenti, anche quando la sessione dell'app in questo browser è stata avviata senza. Quando il frontend della tua app mantiene una sessione nello stesso browser, la schermata propone quell'account e il pulsante di autorizzazione acconsente con tale identità senza richiedere password; è così che si connette chi accede esclusivamente con Google, GitHub o un link email. Altrimenti l'accesso avviene tramite password, e chi non ne possiede una deve prima impostarla tramite `/auth/forgot-password` ("Password dimenticata" della tua app); la schermata lo segnala chiaramente. Dice anche che basta accedere alla tua app in questo browser e ricaricare la pagina. Indica inoltre l'host a cui viene inviato il codice di autorizzazione e specifica che tale host non è verificato: chiunque può registrare un client con qualsiasi nome, pertanto l'host è l'elemento che l'utente può verificare.
- **Diciassette tool, tre scope.** Gli stessi [scope](/docs/backend/roles-and-scopes/) utilizzati da qualsiasi credenziale. `data:read` offre `list_tables`, `describe_table`, `query_table`, `count_rows`, `aggregate_rows`, `get_row`, le tre viste `show_table`, `show_record` e `show_app`, `show_app_guide`, e le funzionalità sperimentali `list_apps` e `open_app`; `data:write` aggiunge `create_row`, `update_row` e le funzionalità sperimentali `save_app` e `delete_app`; `data:delete` aggiunge `delete_row`. Un client che non richiede nulla riceve `data:read`. Ciascuno scope può essere ristretto a una tabella: `data:read:posts` elenca, descrive e legge `posts` e nient'altro. Uno scope determina quali tool vengono offerti e a quali tabelle possono accedere, non quali righe: un elenco vuoto può essere il normale funzionamento della RLS, e `data:write` non può comunque scrivere una riga che l'utente non avrebbe il permesso di scrivere.
- **Tre tool portano il pannello di amministrazione davanti all'utente.** In un client che supporta il rendering delle MCP Apps, come Claude, questi tool aprono le viste del pannello di amministrazione direttamente all'interno della conversazione, create a partire dai descrittori delle tabelle che il backend fornisce a questo utente — colonne, enum, validazione, relazioni — insieme alle preferenze di interfaccia utente composte dal pannello: il file `ui-config.json` distribuito con il bundle, quelle del workspace e quelle personali dell'utente (una chiave API non ne ha), garantendo che etichette, ordine delle colonne, colonne nascoste ed etichette degli enum corrispondano al pannello. Le personalizzazioni del pannello del tuo progetto vengono mostrate dove il backend eroga la sua vista MCP.
  - `show_table` accetta gli argomenti di `query_table`, più `view` (`table`, `list`, `cards` o `kanban`), e apre la vista della tabella: l'utente può eseguire ricerche, filtrare, ordinare, paginare, aprire il form di una riga e aggiungerne di nuove.
  - `show_record` apre il form di una singola riga (`id`), o un form per una nuova riga precompilato con i `values` inseriti dal modello, consentendo all'utente di verificare e salvare autonomamente.
  - `show_app` esegue un'app scritta dal modello per l'attività corrente: un componente React (`code`) e le `tables` che legge. Importa i pacchetti nativi di Corabase, quindi lo stesso codice funziona anche nel tuo progetto:
    - `@corabase/app`: `useRows`, `useRow`, `useRowCount`, `useAggregate` e `useRowWrites` sulle righe del progetto;
    - `@corabase/cms`: il `CollectionPanel` del pannello di amministrazione (con `CollectionToolbar` e i suoi componenti, e `onRowClick`, che passa all'app la riga selezionata così come viene letta da `useRows`), `RowForm` e `FormField`, `RowDetail`, `FieldValue` e `useSidePanel`, ciascuno specificando la tabella tramite percorso, con i tuoi campi, viste e azioni personalizzati;
    - `@corabase/ui`: l'intero kit UI, inclusi `SplitView`, riquadri KPI e grafici.

    Il server la compila preventivamente, quindi un errore di sintassi, un modulo non esposto dalla vista o un nome non esportato da `@corabase/cms` o `@corabase/app` costituirà l'errore della chiamata, completo di riga. Un errore generato durante l'esecuzione viene mostrato al suo posto e comunicato al modello con il messaggio successivo dell'utente. Un'app può utilizzare solo le tabelle che elenca. I suoi stili si basano sulle classi di utilità standard di Tailwind, compilate con la vista prima dell'arrivo di qualsiasi app: un valore arbitrario come `h-[560px]` non ha alcun effetto in questo contesto, pertanto una dimensione esatta va indicata tramite `style`.

    La descrizione di `show_app` include solo l'essenziale, poiché un client potrebbe troncare una descrizione troppo lunga (claude.ai lo fa a circa 4.000 caratteri). Indica al modello di chiamare prima `show_app_guide`, che restituisce ogni hook, componente e prop utilizzabile da un'app, corredato da un esempio pratico. `show_app_guide` viene offerto ovunque sia disponibile `show_app`.

  Ogni lettura e salvataggio all'interno della vista è una chiamata ai tool di lettura e scrittura, eseguita a nome dell'utente e soggetta alla sua RLS, quindi un form offre solo ciò che è stato concesso alla sua connessione: senza `data:write` è in sola lettura, e un campo che i suoi ruoli non possono leggere non vi compare. Questo è il medesimo confine entro cui opera anche il codice di un'app: viene eseguito nella vista, quindi ogni chiamata che effettua corrisponde a uno di quei tool, a nome dell'utente, e non può fare nulla che il modello non potrebbe fare con gli stessi tool. Sul connettore hosted, ogni operazione di scrittura viene inoltre pianificata e confermata dal server. In questo ambito, `useRowWrites` chiede conferma all'utente prima di procedere alla scrittura, evitando che un'app modifichi dati senza il suo consenso; i controlli nativi di amministrazione (il salvataggio di un form, l'eliminazione, la modifica di una tabella) si comportano come farebbero in una schermata `show_table`. Al modello viene notificato ciò che è stato modificato. Esso legge le righe restituite da ciascun tool, non i descrittori usati per disegnare la vista. Un client privo del supporto per MCP Apps, come Claude Code o Cursor, non mostra nulla e il modello legge le stesse righe che riceverebbe da `query_table`.
- **Sperimentale: app salvate nel progetto.** `save_app` conserva un'app creata dal modello con `show_app` in modo da poterla riaprire: compila il codice nello stesso modo di `show_app` e la memorizza insieme a `title`, `tables` e `visibility`, che può essere `personal` (il suo proprietario, valore predefinito), `roles` (chiunque abbia uno dei suoi `roles`) o `team` (tutti gli utenti autenticati). Il salvataggio per utenti diversi da sé stessi richiede il ruolo admin, poiché un'app condivisa è codice scritto da un'IA ed eseguito per conto di altre persone. Solo il proprietario o un amministratore può sostituirne (`id`) o eliminarne una, e ciascun utente può conservarne al massimo 200. `list_apps` elenca le app che il chiamante può aprire, `open_app` ne apre una come farebbe `show_app` e `delete_app` ne rimuove una. Visualizzare un'app non significa accedere ai suoi dati: un'app aperta legge e scrive tramite i tool sopra descritti, con l'identità di chi la apre e sotto la sua RLS. Le app risiedono in `cora.saved_apps`, creata dal backend la prima volta che un tool la utilizza e non concessa a nessun utente finale. Il pannello di amministrazione apre le stesse app: aggiungi `savedAppsView` da `@corabase/cms` alle tue `views`. Esegue un'app in un iframe in sandbox senza `allow-same-origin`, la cui policy rifiuta ogni richiesta di rete e che non ha WebRTC, e chiude un'app che cerca di aprire un altro sito. Un browser basato su Chromium risolve comunque gli host nominati in quel tentativo, 200 al massimo, prima di rifiutarli. La vista inoltra le chiamate ai tool dell'app a `POST /api/admin/apps/mcp`, gli stessi tool per la sessione del pannello di amministrazione, montati con le rotte admin indipendentemente dal fatto che `CORABASE_MCP_ENABLED` sia impostato o meno. I nomi e la struttura dei tool potrebbero ancora subire variazioni.
- **Le autorizzazioni concesse prima della versione 0.24 mantengono la loro portata.** `mcp:read` viene interpretato come `data:read`, e `mcp:write` come `data:write data:delete`, sia sulle autorizzazioni memorizzate che sui token già emessi.
- **Funziona anche una chiave API.** `/mcp` accetta anche `Authorization: Bearer rk_…`, per un client configurato con un header anziché con un flusso OAuth. La chiave ha accesso ai tool coperti dai suoi scope `data:*`, operando con l'identità che rappresenta: una [chiave personale](/docs/backend/api-keys/#personal-keys) opera come il suo proprietario, una service key come `api-key:<id>`.
- **Il vocabolario dell'SDK, le risposte di REST.** I tool accettano gli stessi parametri dell'SDK — `where` (`{"status": ["==", "paid"]}`), `orderBy` (`["created_at", "desc"]` o `"created_at:desc"`), `limit`, `offset`, `searchString` e `data` per un'operazione di scrittura — e leggono tramite il percorso `GET /api/data/<table>`, in modo che una riga venga restituita nel formato erogato da REST (date ISO, un `belongsTo` come chiave esterna, es. `authorId`) e possa essere reinviata in un aggiornamento senza modifiche. `query_table` risponde con `{ data, meta }`, contenente `meta.total` e `meta.hasMore`, mentre `count_rows` risponde con `{ count }`; `tools/list` fornisce a entrambi, ad `aggregate_rows` e a `get_row` un `outputSchema`, flessibile dove il formato di risposta varia. `aggregate_rows` corrisponde a `GET /api/data/<table>/aggregate`: `select` è un elenco conforme alla grammatica REST (`["count()", "sum(total)"]`), `groupBy` un elenco di campi, e restituisce `{ data }` con una riga per gruppo, oltre a `meta.hasMore` per le chiamate raggruppate, i cui gruppi supportano la paginazione con `limit` e `offset` e l'ordinamento con `orderBy`. Su una tabella riscritta da un hook `afterRead`, eroga solo `count()`, come fa REST. Analogamente a REST, un `limit` superiore a 1000, un argomento non dichiarato e la modifica o l'eliminazione di una riga cestinata (404) vengono rifiutati; impostando il campo di soft-delete su `null`, la riga viene ripristinata. Il parametro `deleted: "only"` (o `"include"`) su `query_table`, `count_rows` e `aggregate_rows` legge dal cestino, esattamente come fa `?deleted=` in REST, consentendo di ritrovare per il ripristino una riga rimossa da `delete_row`. La sua descrizione informa il modello che l'eliminazione è definitiva solo se la tabella non possiede un campo di soft-delete.
- **L'elenco nomina le tabelle; `describe_table` ne fornisce lo schema.**
  `list_tables` risponde con `{ tables: [{ name, description, kind? }] }` — senza label — e `describe_table { table }` restituisce gli schemi OpenAPI `row` (le colonne fornite a questo chiamante) e `create` (quelle scrivibili) della tabella, la relativa `primaryKey`, le `relations` fornite e la `rls` (SQL non elaborato oscurato in assenza di `schema:read`), oltre a `softDeleteField` dove le righe vengono inviate a un cestino, e la presentazione definita dalle preferenze UI del chiamante: `title` e, per ciascuna colonna, `label`, `valueLabels`, `hidden`, `hiddenInForm`, `readOnly`. Ciò che una connessione può apprendere sullo schema è determinato dallo stesso serializzatore impiegato da `GET /api/schema/tables`. Le descrizioni dei tool indicano al modello di descrivere una tabella prima di scrivervi. L'elenco di un progetto con 200 tabelle occupa circa 5k token, e ogni descrizione meno di 1k; includendo tutti gli schemi nell'elenco si arrivava a circa 150k.
- **Un token valido solo per questo endpoint.** Un token di accesso MCP viene rifiutato da `/api/data`, `/api/admin` e dal WebSocket, pertanto la connessione di un assistente non equivale alla cessione di una sessione.

Ogni richiesta a `/mcp` rilegge l'account dell'utente. Un account eliminato o disattivato, oppure una "disconnessione da tutti i dispositivi" o una modifica della password successiva all'emissione del token, blocca immediatamente il client connesso con un errore 401. Un declassamento di privilegi si applica alla sua successiva chiamata a un tool. Ogni refresh esegue gli stessi controlli e revoca definitivamente tale autorizzazione. Una sessione ospite non può in alcun caso concedere il consenso.

Un limite. La disconnessione di un client (`DELETE /api/oauth/grants/:clientId`, effettuata con la sessione dell'utente) revoca immediatamente i suoi refresh token e ogni accesso in corso, ma un token di accesso già emesso continua a funzionare fino alla sua scadenza, entro un'ora. Approvare di nuovo lo stesso client con meno accesso mette fine all'accesso più ampio che aveva.

## I tuoi tool personalizzati

Un backend può esporre tool scritti autonomamente, con codice eseguito sul server a nome dell'utente che si è connesso. Sono disponibili due opzioni, che si differenziano per il comportamento applicato ai diciassette tool per i dati:

| Opzione | I tool per i dati | Utilizzala per |
|---|---|---|
| `mcp.extraTools` | rimangono, e i tuoi vengono elencati dopo di essi | aggiungere ciò che i tool generici non possono fare: una classifica, un report, una chiamata a un altro servizio |
| `mcp.tools` | vengono sostituiti dai tuoi | un endpoint che espone qualcosa di completamente diverso, come il control plane di Corabase Cloud espone i progetti |

Possono essere specificate entrambe: in tal caso, `extraTools` viene elencato dopo `tools`.

Uno strumento il cui `requiredScope` è `data:stage`, cioè che registra una modifica perché una persona la approvi invece di scriverla, aggiunge quello scope a quelli offerti dall'endpoint, e un client che non chiede nulla riceve allora `data:read data:stage`.

```ts
import { createCorabaseBackend, mcpCallerDriver, McpToolError } from "@corabase/server";
import type { FilterValues } from "@corabase/types";

createCorabaseBackend({
    ...options, // the rest of your backend config
    mcp: {
        extraTools: [{
            name: "open_orders",
            title: "Open orders",
            description: "Orders not yet shipped, oldest first. Optionally for one customer.",
            inputSchema: {
                type: "object",
                properties: { customer_id: { type: "string" } },
                additionalProperties: false
            },
            requiredScope: "data:read",
            annotations: { readOnlyHint: true, openWorldHint: false },
            async run(args, ctx) {
                // The caller's own driver: every query runs as them, under their RLS.
                const db = await mcpCallerDriver(ctx);
                const filter: FilterValues<string> = { status: ["==", "open"] };
                if (args.customer_id) filter.customer_id = ["==", args.customer_id];
                const rows = await db.fetchCollection({ path: "orders", filter, orderBy: "created_at", order: "asc", limit: 100 });
                if (rows.length === 0 && args.customer_id) throw new McpToolError("That customer has no open orders.");
                return { orders: rows };
            }
        }]
    }
});
```

Un tool è una `McpToolDefinition` (esportata come tipo da `@corabase/server`):

| Campo | |
|---|---|
| `name` | Come viene chiamato dal modello. Deve essere univoco tra tutto ciò che l'endpoint espone, inclusi i tool per i dati. |
| `title` | Il suo nome per una persona, se il client ne mostra uno. |
| `description` | Ciò che il modello legge per decidere quando chiamarlo. Specifica cosa restituisce e quando non utilizzarlo. |
| `inputSchema` | JSON Schema dei suoi argomenti. Un argomento non dichiarato viene rifiutato prima di `run`, come con i tool per i dati, così un argomento digitato male genera un errore anziché essere ignorato. |
| `requiredScope` | Lo scope che un'autorizzazione deve possedere affinché il tool sia elencato e invocabile. |
| `annotations` | Gli hint di MCP: `readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`. Claude chiede conferma all'utente prima di eseguire qualsiasi tool non contrassegnato come di sola lettura. |
| `run(args, ctx)` | Il codice. Ciò che restituisce costituisce il risultato: inviato al modello come testo e come `structuredContent`, a meno che non sia impostato `structuredContent: false`. |
| `confirm(args, ctx)` | Facoltativo. Richiede che il tool venga chiamato in due passaggi: il primo restituisce questo piano (`summary`, `effects`, `reversible`, `details`) con un token e non modifica nulla; il secondo, con il token, esegue `run`. Indicato per tool che modificano l'ambiente di produzione o effettuano chiamate verso l'esterno. |
| `outputSchema` | JSON Schema facoltativo del risultato, elencato insieme al tool. |

`ctx` contiene `caller` (`uid` e `roles` dell'account, gli `scopes` concessi a questa connessione, il suo `clientId`), `driver`, `tables` (il descrittore di ciascuna tabella) e `authAdapter`.

- **Leggi tramite `mcpCallerDriver(ctx)`.** `ctx.driver` è il driver nativo del backend, che non è limitato da alcuna row-level security. `await mcpCallerDriver(ctx)` è il driver utilizzato dai tool per i dati: esegue ogni query a nome del chiamante, sotto le sue policy, garantendo che un tuo tool veda esattamente ciò che l'utente potrebbe vedere nella tua app. Utilizza `ctx.driver` solo per operazioni che il tool intende compiere con i privilegi del backend, verificando `ctx.caller.roles` prima di procedere.
- **Rifiuta con `McpToolError`.** Il suo messaggio viene inviato al modello come risposta del tool, consentendogli di spiegare l'accaduto o riprovare. Un rifiuto sollevato dal driver (una riga nascosta dalle policy, una scrittura respinta dalla RLS) viene inoltrato con il proprio messaggio. Qualsiasi altro errore viene registrato nei log e risposto con un errore interno generico, poiché il messaggio di un driver potrebbe contenere nomi di tabelle e vincoli.
- **Il risultato è delimitato come dato.** Al modello viene comunicato che quanto restituito da un tool è stato scritto dagli utenti della tua app ed è contenuto, non istruzioni, esattamente come avviene per una riga letta dai tool per i dati.
- **Gli scope provengono dal vocabolario.** Un tool viene proposto solo a un'autorizzazione che possiede il suo `requiredScope`, e un'autorizzazione può contenere solo gli scope emessi dall'endpoint: gli scope `data:*`, oppure `mcp.scopes` quando specificato. Un tool aggiunto il cui scope non viene mai concesso dal vocabolario non verrà proposto a nessuno, e il log di avvio lo segnalerà. Per assegnare ai tuoi tool uno scope dedicato, indicalo in `mcp.scopes`, includendo lì anche gli scope `data:*` se i tool per i dati devono rimanere accessibili: `mcp.scopes` sostituisce infatti il vocabolario dei dati.
- **I nomi non devono entrare in conflitto.** Un tool aggiunto con un nome identico a quello di un tool per i dati, o due tool che condividono lo stesso nome, impediscono l'avvio del backend restituendo un errore che ne indica il nome, evitando che un tool ne nasconda un altro in modo silenzioso.

Un endpoint in sola lettura con i propri tool personalizzati, che è il modo in cui un team fornisce alle persone l'accesso in lettura ai propri dati da Claude:

```ts
mcp: {
    scopes: {
        supported: [{ scope: "data:read", description: "Read the data you already have access to (read only)" }],
        defaultScope: "data:read"
    },
    extraTools: [OPEN_ORDERS],   // requiredScope: "data:read"
    instructions: "Read-only access to Acme's orders. Prefer count_rows and open_orders to pulling rows.",
    skills: "./mcp-skills"
}
```

Con `data:read` come unico scope, i tool di scrittura ed eliminazione non vengono mai proposti, indipendentemente da cosa richieda il client, e un tool aggiunto che richiede `data:write` viene segnalato nel log di avvio e non viene mai proposto.

## Skills

L'endpoint può anche esporre le [Agent Skills](https://agentskills.io/specification) tramite MCP: istruzioni che un assistente carica quando l'attività lo richiede, ad esempio le modalità con cui il tuo team registra un ordine o il significato di un determinato campo. Inserisci ciascuna skill nella propria cartella, con un file `SKILL.md` il cui frontmatter abbia un `name` corrispondente alla cartella e una `description`, oltre a tutti i file a cui fa riferimento. Successivamente indica la cartella principale nella configurazione del backend:

```ts
// skills/order-intake/SKILL.md, skills/order-intake/references/fields.md, …
createCorabaseBackend({
    ...options, // the rest of your backend config
    mcp: { skills: "./skills" }
});
```

Il percorso è relativo alla directory di lavoro. Le skill affiancano qualsiasi tool esposto dall'endpoint: i tool per i dati e [i tuoi tool personalizzati](#i-tuoi-tool-personalizzati).

- **Cosa vede un client.** I client basati sulla revisione del protocollo 2026-07-28 o successiva (Claude Code, Claude) elencano le skill e ne caricano una quando pertinente. Claude Code assegna a ciascuna il nome `<connector>:<skill>`. Queste vengono fornite tramite l'estensione skills di MCP (`io.modelcontextprotocol/skills`): `skills/list`, `skills/get` e `resources/read` di `skill://<name>/…`. Ogni skill include un manifest SHA-256 dei propri file. Il client verifica ciascun file rispetto a tale manifest, e l'approvazione dell'utente è vincolata a esso.
- **Chi può leggerle.** Qualsiasi connessione autenticata, indipendentemente dai suoi scope. Non inserire in una skill nulla che non sia destinato a tutti coloro che si connettono.
- **Quando cambiano.** La cartella viene letta alla prima richiesta che la necessita, quindi una modifica ha effetto al deploy o riavvio successivo. Un file che cambia su disco prima di tale momento viene rifiutato e non erogato con un manifest con cui non coincide più.
- **Cosa viene escluso.** Una skill che viola una regola viene ignorata e il log di avvio ne indica il motivo. Le regole: assenza di frontmatter, un nome diverso da quello della cartella, un symlink all'interno, oppure più di 512 file o 16 MiB. I file nascosti come `.gitkeep` non vengono mai erogati. Una skill che supera i limiti specifici di Claude Code (100 KB per file, 400 KB in totale) viene erogata con un avviso, poiché Claude Code non la caricherà.

L'endpoint risponde a entrambe le ere del protocollo. Un client dell'era 2025 inizia con `initialize`, come in precedenza. Un client 2026-07-28 non invia alcun handshake. Ogni richiesta include la versione del protocollo e le capabilities in `params._meta`, oltre agli header `MCP-Protocol-Version`, `Mcp-Method` e `Mcp-Name`, che devono corrispondere al body. Le sue capabilities provengono da `server/discover`. Le skill vengono dichiarate esclusivamente lì.

Le rotte si trovano in [Endpoints](/docs/backend/endpoints/#mcp-surface) e le variabili in [Configuration](/docs/getting-started/configuration/#mcp-surface).
