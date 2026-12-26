---
sourceHash: eddafdad8be403f3
slug: it/docs/compatibility-gates
title: Gate di compatibilità
description: I test che presidiano ciò che Corabase promette tra le versioni, ciò che nessun test presidia ancora e i passi per modificare un contratto versionato.
---

I test che presidiano ciò che [Compatibilità](/docs/compatibility/) promette, e i passi per
modificare un contratto. Questa pagina è per chi lavora su Corabase stesso.

Nessuna delle promesse di [Compatibilità](/docs/compatibility/) è una convenzione — ognuna ha un test che fallisce quando viene infranta:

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
| `pnpm check:surfaces` | una baseline per ogni superficie pubblica in `contracts/surfaces/`: `http.txt` (route, nomi delle query, codici di errore), `wire.txt` (header, cookie, frame socket, consegne dei webhook, ruoli, le funzioni SQL `cora.*`, prefissi delle chiavi API), `cli.txt` (comandi e flag), `config.txt` (chiavi di `corabase.json`), `env.txt` (variabili d'ambiente), `sdk.txt` (il client: ogni membro raggiungibile da ciò che `@corabase/client` esporta, a qualsiasi profondità, con i suoi parametri, le sue opzioni e le sue risposte), `authoring.txt` (lo stesso per il codice backend: `corabase`, ciò che ricevono una funzione, un hook, un cron e un job, i builder dello schema) e `deprecated.txt` (alias che gli editor non vedono), che deve restare vuoto e fallisce quando non lo è. Nelle altre una rimozione fallisce, in locale e in CI, finché non viene registrata di proposito; un'aggiunta viene scritta nel file e segnalata con un avviso in CI. Vedi [Non ancora protetto da gate](#non-ancora-protetto-da-gate) |
| `pnpm check:surfaces:exports` | gli export `.d.ts` compilati di `@corabase/app`, `cms`, `server-postgres`, `studio` e `ui`, rispetto a `contracts/surfaces/exports.txt`, e ogni export JavaScript dei cinque pacchetti forniti dall'immagine, compresi i nomi nascosti nei loro tipi, rispetto a `runtime-exports.txt`. Applicata come sopra. Viene eseguito dopo la build e rifiuta un `dist` non aggiornato |
| `pnpm check:surfaces:recorded` | la forma di ciò che risponde un server in esecuzione, registrata su PGlite: `responses.txt` (chiavi e tipi JSON delle risposte HTTP e dei frame socket, per un SDK precedente alla 0.43 e uno dalla 0.43 in poi), `cli-json.txt` (ciò che un comando stampa con `--json` quando va a buon fine) e `cora-tables.txt` (le tabelle e le colonne dello schema `cora`, fissate perché un server più vecchio può essere in esecuzione sullo stesso database). Una chiave che sparisce o cambia tipo fallisce; una nuova passa finché non viene registrata. `pnpm test` esegue gli stessi tre test. Vedi [Non ancora protetto da gate](#non-ancora-protetto-da-gate) |
| `pnpm test:gates` | i test interni dei gate stessi, eseguiti sulle fixture — ottantaquattro file, tra cui `check:api-surface` e il controllo release-bump descritto sotto — in modo che un gate che smette di monitorare ciò che dovrebbe proteggere fallisca qui. Uno di essi, `compatibility.test.mjs`, confronta le tabelle di [Compatibilità](/docs/compatibility/) con le baseline qui sopra. `check:api-surface` ha trascorso la sua intera esistenza incapace di rilevare la scomparsa di un membro da `const corabase` |
| `node tooling/scripts/check-release-bump.mjs` | che il livello di incremento (bump) associato a una release corrisponda a quanto modificato rispetto alle baseline sopra indicate — eseguito da `publish.yml` prima che il changelog venga registrato |
| saas CI | il control plane compilato rispetto al branch `main` di questo repository, sui propri push e ogni notte (nightly) |

**Registra una fixture del bundle e uno snapshot dello schema una volta per release.** Il valore
di entrambi i corpus risiede interamente nell'anzianità del reperto più vecchio, e nessuno dei due può
essere ricostruito retroattivamente.

## Non ancora protetto da gate

La tabella sopra rappresenta ciò che viene garantito. Di seguito sono riportate le parti della policy non
ancora presidiate, elencate affinché nessuno vi legga promesse inesistenti:

- **Le forme registrate finiscono dove finisce la registrazione.**
  `check:surfaces:recorded` confronta le risposte di uno scenario fisso, quindi una chiave
  che compare solo in un caso che lo scenario non raggiunge non è presidiata da nulla.
  `/mcp`, il flusso `/api/oauth`, i caricamenti riprendibili, l'accesso tramite un provider
  e `/metrics` non ci sono, e nemmeno la maggior parte di `/api/admin`. `cli-json.txt`
  elenca i comandi che non registra, tra cui la maggior parte di `cora cloud`.
- **Il livello di versione di una release non tiene conto di `sdk.txt` né di `authoring.txt`.** Lì una
  riga è un'intera firma, quindi un nuovo argomento opzionale la cambia quanto una rottura. Chi
  registra una riga modificata decide di quale dei due casi si tratta, e scrive la voce
  `### Breaking` quando è una rottura.
- **`data:stage` e `admitScopes` di `defineFunction` sono sperimentali.** Servono alla coda di
  revisione, che non è ancora pubblicata, e possono ancora cambiare nome.
- **Le correzioni arrivano solo all'ultima minor.** Nessuna minor precedente riceve
  correzioni, comprese quelle di sicurezza. La finestra di deprecazione è la regola delle
  due release descritta in [Cosa promette la 1.0](/docs/compatibility/#what-10-promises).
- **Una release da CI non registra nessuno dei due corpus.** Il workflow di pubblicazione non registra alcuna fixture
  di bundle né alcuno snapshot di schema; solo lo script di rilascio locale tenta di farlo, e genera un avviso
  anziché interrompersi quando non ci riesce. Dalla 0.18 alla 0.21 non è presente alcuno snapshot di progetto registrato.

## Modificare un contratto

1. Determina quale dei sei contratti viene coinvolto. La maggior parte delle modifiche non riguarda
   nessuno di essi — ma "nessuno dei sei" non significa "privo di rischi". Rimuovere o rinominare
   un export di `@corabase/server`, o un suo membro, non appartiene a nessuno dei sei ed è la modifica
   più pericolosa in assoluto in questo repository, poiché il codice che va a rompere è già compilato
   e non verrà ricompilato. `pnpm check:api-surface` è ciò che presidia questo limite, e
   [Cosa promette la 1.0](/docs/compatibility/#what-10-promises) indica quali nomi sono bloccati.
2. Aggiungi prima una fixture o uno snapshot per la **vecchia** struttura e verifica che il test passi.
3. Applica la modifica e incrementa la costante.
4. Verifica che la vecchia fixture passi ancora, oppure che fallisca *con il messaggio necessario all'utente*.
   Entrambi sono esiti validi; il silenzio non lo è.
5. Per il contratto 3, pianifica la ricompilazione di ogni bundle distribuito prima di procedere con il merge.
6. Il contratto 6 rappresenta l'eccezione ai passaggi 3 e 4: non c'è alcuna costante da incrementare
   né alcuna versione su cui opporre un rifiuto, poiché una colonna non reca alcun indicatore di versione.
   Il passaggio alternativo consiste nel decidere di non applicare la modifica — consulta
   [6 — Identificatori derivati del database](/docs/compatibility-contracts/#6--derived-database-identifiers) per vedere quale sia l'alternativa.
