---
sourceHash: 949cde2490653c77
slug: de/docs/compatibility
title: Kompatibilität
description: Was Corabase über Versionen hinweg verspricht und was nicht – die sechs versionierten Verträge, wie jeder einzelne fehlschlägt und was sich in einem Minor-Release noch ändern kann.
---

Was Corabase über Versionen hinweg verspricht und was nicht.

Dies ist das Dokument, das Sie lesen sollten, bevor Sie etwas ändern, von dem ein
bereitgestelltes Projekt oder ein laufender Corabase Cloud-Tenant bereits abhängt. Es
ist auch die ehrliche Antwort auf die Frage: „Wenn ich heute auf Corabase baue, was
bricht mir später unter den Füßen weg?“

## Was „Beta“ hier bedeutet

Corabase befindet sich in der öffentlichen Beta. Die meisten Projekte verwenden dieses
Wort im Sinne von „alles kann kaputtgehen“, was dem Leser keine verlässliche
Planungsgrundlage bietet. Hier ist also die Grenze, die dieses Projekt tatsächlich zieht:

> **Die API, gegen die Sie entwickeln, kann sich in einem Minor-Release mit einem
> Changelog-Eintrag ändern. Ihre Daten können nicht still und leise Schaden nehmen.**

Die erste Hälfte ist gewöhnliches `0.x`-Verhalten und wird weiter unten beschrieben.
Die zweite Hälfte ist der Teil, der eine genauere Betrachtung lohnt, da es sich um eine
Aussage über Mechanismen und nicht über Absichten handelt: Die versionierten Verträge
im nächsten Abschnitt sind jeweils in einem Artefakt oder einer Datenbank fest verankert,
jeder wird beim Booten oder beim Einlesen überprüft, und jeder **schlägt laut und
präzise fehl**, anstatt schleichend zu degradieren. Ein Schema-Push, der eine Spalte
löschen würde, wird durch ein destruktives Gate abgelehnt
(`packages/server-postgres/test/e2e/db-push-safety.test.ts`), und der Upgrade-Pfad
selbst ist ein Test: `upgrade-e2e.test.ts` stellt Datenbanken so wieder her, wie
ältere Releases sie hinterlassen haben, führt den aktuellen Migrationspfad über jede
einzelne aus und stellt sicher, dass die Zeilen überleben – und nicht bloß der Boot-Vorgang.

Was Beta tatsächlich bedeutet: Features fehlen noch, manche Subsysteme sind neuer
als andere, und die Beschaffenheit einer Ecke und Kante besteht darin, dass etwas fehlt
oder unhandlich ist – nicht darin, dass im Stillen Daten korrumpiert werden. Welche
Subsysteme wie eingestuft sind, wird veröffentlicht und datiert, anstatt dem Zufall
überlassen zu werden – die nachfolgende Tabelle stellt diese Veröffentlichung dar.

## Reifegrad nach Subsystem

**Zuletzt überarbeitet am 15. Dezember 2026, bezogen auf 0.42.0.** Lesen Sie dies
bei jedem Minor-Release erneut; eine Einstufung, die sich in drei Releases nicht
geändert hat, ist entweder gefestigt oder vergessen – und dieser Hinweis steht hier,
damit der Unterschied überprüft wird.

Die drei Einstufungen bedeuten:

- **Stabil** — Die Form ist festgelegt und durch ein Gate in der CI abgedeckt. Es
  können weiterhin Features hinzukommen; sie wird innerhalb von 0.x nicht grundlegend
  neu gestaltet, und eine Änderung, die Breaking Changes mit sich bringt, wird im
  Changelog angekündigt.
- **Beta** — Es funktioniert und wird in der Produktion eingesetzt, und es ist
  bekannt, dass bestimmte Aspekte noch unausgereift sind: ein Limit, an das Sie
  stoßen können, eine unpraktische Kante oder eine noch nicht getroffene
  Designentscheidung. Der unausgereifte Teil wird in den Notizen benannt, da „Beta“
  alleine keine verlässliche Planungsgrundlage bietet.
- **Experimentell** — Veröffentlicht, damit es verwendet und evaluiert werden kann.
  Stellen Sie sich darauf ein, auf Bereiche zu stoßen, die noch niemand betreten hat.

| Subsystem | Einstufung | Worauf die Einstufung basiert |
|---|---|---|
| REST-API + generiertes SDK | Stabil | Routen, Query-Namen, Header und Cookies haben eine Baseline (`contracts/surfaces/http.txt` und `wire.txt`; eine Entfernung lässt die CI fehlschlagen; siehe [Die Gates, die diese Verträge absichern](/docs/compatibility-gates/)); `client-sdk-e2e` steuert Registrierung → Anmeldung → RLS-bezogene Lesevorgänge → Refresh → Storage → Realtime durchgängig end-to-end |
| Auth — E-Mail/Passwort, OAuth, OIDC, Magic Link, Einmalcode | Stabil | Zwölf OAuth-Provider sind enthalten. Das Auth-Schema ist ein versionierter Vertrag, der beim Booten gestempelt und geprüft wird |
| Auth — MFA (TOTP) | Beta | Registrierung, Verifizierung und Wiederherstellung funktionieren und sind getestet. Die Schlüsselrotation für den Verschlüsselungsschlüssel ist implementiert, und ein Admin setzt den Faktor eines ausgesperrten Benutzers über die Benutzeraktionen in Studio zurück (`DELETE /api/admin/users/:uid/mfa`) |
| Row-Level Security | Stabil | Das Kernstück des Produkts. `pnpm rls:check` prüft eine aktive Datenbank anhand von fünfzehn Kontrollen, und die RLS-e2e-Suite wird bei jedem Push ausgeführt |
| Storage | Stabil | Lokal, S3 und GCS. Standardmäßig auf „deny“ in der Produktion seit 0.17.0, und das Scaffold enthält einen Authorize-Hook |
| Realtime | **Beta** | Jeder Frame ist ein Lesevorgang unter dem eigenen RLS-Geltungsbereich des Abonnenten. Sockets eines Benutzers auf einer Liste teilen sich diesen Lesevorgang, und eine Liste, die nach einer Spalte der Zeile gefiltert ist (`where owner == me`), wird nur abgefragt, wenn ein Schreibvorgang sie erreichen kann: 5.000 Benutzer, die jeweils ihre eigenen Zeilen beobachten, kosten **einen** Lesevorgang pro Schreibvorgang, Auslieferungszeit ~305 ms (gemessen, `tooling/scripts/bench-realtime-fanout.mts`). Die Grenze ist eine Liste, die ausschließlich durch RLS eingegrenzt wird: ein Lesevorgang pro eindeutigem Benutzer pro Schreibvorgang, d. h. 5.000 Benutzer auf derselben ungefilterten Liste bedeuten 5.000 Lesevorgänge und ~2,6 s, bis der Fan-Out abgeschlossen ist. Korrekt bei jeder Skalierung; filtern Sie nach der Spalte, die die Policy liest, um bei einem Lesevorgang zu bleiben. Eine Liste, deren Lesevorgang fehlschlägt, wird erneut gelesen, bis er antwortet, und Listen, Channels und Presence erholen sich nach einem Neustart der Datenbank oder eines Servers von selbst |
| Vektorsuche (pgvector) | Beta | Jede Vektorspalte erhält standardmäßig einen HNSW-Index für Kosinus-Distanz, anpassbar pro Spalte über `col.vector({ dimensions, index })` (Methode, Distanzen, Build-Parameter) oder deaktivierbar, was einen exakten Scan hinterlässt. pgvector kann Spalten mit mehr als 2.000 Dimensionen nicht indizieren, weshalb diese unindiziert bleiben und gescannt werden |
| Offline-Sync | Beta | Eingereihte Schreibvorgänge tragen Idempotenzschlüssel, die der Server berücksichtigt, und warten über Ausfälle, Neuladen und eine abgelaufene Anmeldung hinweg. Die Tests des Clients spielen zufällige Folgen von Tabs, Ausfällen und Kontowechseln gegen ein Modell, nach dem kein Schreibvorgang verloren gehen, doppelt ausgeführt oder als jemand anderes gesendet werden darf. Konflikte sind Last-Write-Wins pro Feld, sofern die App nicht `onConflict` übergibt |
| Entity-Historie | Stabil | Snapshot-basiert, abgesichert durch eine eigene Suite. Ein Aufrufer sieht die Einträge der jetzt gespeicherten Zeile, nicht die einer früheren Zeile mit demselben Schlüssel |
| Funktionen und Crons | Stabil | Der portable Einstiegspunkt (`@corabase/server/functions`) ist ein versionierter Vertrag mit einem eigenen API-Surface-Abschnitt |
| MCP-Server + Agent-Skills | Beta | `@corabase/mcp` läuft über stdio: 53 Tools, Bearer-Authentifizierung pro Projekt, destruktive Tools verweigern nicht-lokale Ziele, sofern nicht ausdrücklich aktiviert. Seit 0.21 kann der Server auch einen Remote-Endpunkt `/mcp` einhängen — OAuth 2.1, 17 Daten-Tools (die vier für gespeicherte Apps sind experimentell), jeder Aufruf unter der RLS des angemeldeten Benutzers — standardmäßig deaktiviert, es sei denn `CORABASE_MCP_ENABLED=true`, und nur für Postgres |
| Studio (SQL, Schema, RLS, API-Explorer) | Beta | Täglich im Einsatz bei echten Projekten. Branching ist im OSS-Paket vorhanden und in Corabase Cloud bewusst nicht freigeschaltet, da es für den Wechsel eines laufenden Deployments auf einen Branch noch kein Konzept gibt |
| CMS + Admin-Panel | Beta | Vollständig für CRUD, Relationen, Storage-Felder und Rollen. **Die Datentabelle besitzt keine Grid-Semantik** — kein `role`, kein `aria-rowindex`, `tabIndex` entfernt — daher können Tastatur- und Screenreader-Benutzer die Hauptansicht nicht bedienen. Keine Entwürfe, keine sprachspezifischen Inhalte, kein Block-Rich-Text |
| PGlite verwaltete Dev-Datenbank | Beta | Konfigurationsfreies `cora dev` ohne Docker. Eine Session zur Zeit, daher werden Anfragen serialisiert und Nebenläufigkeit kann dagegen nicht reproduziert werden; auf Atlas basierende Befehle (`db push`, `generate`, `migrate`) planen gegen ein zweites, temporäres PGlite, das für den Befehl gestartet wird; `db branch` funktioniert dort nicht und weist explizit darauf hin |
| Helm-Chart | Beta | Rendert die Split-Process-Topologie und wird bei jedem Release in der OCI-Registry veröffentlicht. Der Standard bleibt ein einzelner Container |
| `@corabase/firebase` | Experimentell | Firestore als Quelle, die das Admin-Panel direkt neben den Tabellen des Backends liest: `defineFirestoreCollection` in `frontend/src/cms`, übergeben als `externalCollections`. Kein RLS, keine SQL-Oberfläche; der Postgres-Funktionsumfang wird nicht übertragen. Der Firestore-Treiber ignoriert `or(...)`/`and(...)`-Filtergruppen, sodass eine Abfrage, die eine solche verwendet, jede Zeile liest, die ihre einfachen Filter zulassen |
| Corabase Cloud | **Beta** | Live, betreibt echte Mandanten, Zugang wird schrittweise freigeschaltet. Kein Self-Service |

Zwei der obigen Einträge sind der ehrliche Preis für die Veröffentlichung dieser
Tabelle: Der Realtime-Fan-Out für Listen, die nur durch RLS eingegrenzt werden, und
die Barrierefreiheit der Datentabelle sind bekannte Einschränkungen, keine Roadmap-Punkte,
und beide werden aufgeführt, statt dem Leser erst bei der Nutzung aufzufallen.

Diese Tabelle zeigt, was existiert. Was noch nicht existiert, steht auf der
[Roadmap](https://corabase.dev/roadmap), ein Eintrag pro GitHub-Issue, wobei die für
1.0 erforderliche Teilmenge markiert ist.

## Das 0.x-Versprechen

Corabase ist `0.x`. Dieser Abschnitt ist so verfasst, dass er für jedes 0.x-Release
Gültigkeit hat und nicht nur für eines, damit er nicht mit jeder Version veraltet.
**Breaking Changes an der bereitgestellten TypeScript-API sind in einem Minor-Release
weiterhin zulässig**, und das Changelog ist der Ort, an dem sie angekündigt werden.
Was *nicht* stillschweigend kaputtgehen darf, ist die Reihe der nachfolgenden
versionierten Verträge: Jeder ist fest in ein Artefakt oder eine Datenbank
eingeprägt, jeder wird beim Booten oder Einlesen überprüft, und jeder schlägt
**laut und eindeutig fehl**, anstatt schleichend zu degradieren.

Dieser Unterschied macht das gesamte Versprechen aus. Ein umbenannter Export kostet
Sie einen Kompilierfehler und fünf Minuten. Ein Bundle, das gegen die falsche Runtime
startet und subtil falsche Daten ausliefert, kostet Sie einen Incident – und die
Verträge existieren, damit die zweite Kategorie niemals still und leise auftreten kann.

Corabase Cloud verwendet exakt diese Verträge und nichts sonst. Alles, was hier nicht
aufgeführt ist, ist ein Implementierungsdetail, von dem die Plattform nicht abhängt.

### Versions-Badges und Canaries

Die Dokumentation wird aus `main` heraus veröffentlicht, daher kann eine Seite
etwas beschreiben, das noch in keinem stabilen Release enthalten ist. Ein *Since*-Badge
nennt das erste stabile Release, das die Funktion enthält, und der Text daneben
erläutert das Verhalten des vorherigen Releases.

Ein Canary ist ein Build von `main`, nummeriert nach dem Release, auf das er
zusteuert: `0.25.0-canary.g<commit>` ist `main` bei diesem Commit, nach 0.24.0 und
vor 0.25.0, und `cora upgrade --to canary` installiert die neueste Version. Er
enthält alles, was `main` zum Zeitpunkt des Builds erreicht hatte; ein Badge mit
dieser Version gilt also für Sie, und der Hinweis zum vorherigen Release beschreibt
das stabile Release, von dem Sie gekommen sind.

## Was 1.0 verspricht

Ab 1.0 ändert sich die bereitgestellte API in Minor-Releases nicht mehr. Dieser
Abschnitt sagt, welcher Teil davon: einige hundert Namen und Wire-Formen, nah an
dem, was unsere eigenen Apps, die Beispiele, die Dokumentation und die Agent-Skills
bereits verwenden. Alles andere wird vor 1.0 als experimentell oder intern
deklariert, damit niemand versehentlich darauf aufbaut. Bis 1.0 erscheint, gilt
weiterhin [das 0.x-Versprechen](#das-0x-versprechen) oben.

### Paket für Paket

Das Release-Skript versioniert alle Pakete gemeinsam, daher wird jedes Paket zu
1.0.0. Die Versionsnummer ist gemeinsam; das Versprechen ist es nicht.

| Paket | Versprechen für 1.0 |
|---|---|
| `@corabase/server` | **Eingefroren**: die unten kuratierten Namen, im Root, in `/functions` und `/schema` |
| `@corabase/server-postgres` | **Eingefroren**: die unten kuratierten Namen. `@corabase/server-postgres/supabase`, das die Supabase-Migration der CLI ausführt, ist **intern** |
| `@corabase/client` | **Eingefroren**, mit Ausnahme des Admin-Plane-SDK (Benutzer, Schlüssel, Backups, Schema, Cron), das **experimentell** ist |
| `@corabase/app` (mit `/vitePlugin`) | **Eingefroren**: die unten kuratierten Namen |
| `@corabase/cms` | **Eingefroren**: die unten kuratierten Namen |
| `@corabase/ui` | **Eingefroren**: etwa 45 Komponenten nach Name und Props, `cls`, `ErrorBoundary`, `Icon` und die Namen der Token-Rollen in `theme.css` |
| `@corabase/studio` | **Eingefroren**: `CorabaseStudio` und seine Konfiguration |
| `@corabase/rls-check` | **Eingefroren**: die Flags des Binaries, die Exit-Codes und ein versioniertes JSON-Ergebnis |
| `@corabase/cli` | **Eingefroren**: die unten aufgeführten Befehle und dokumentierten Flags. `cora cloud` ist **experimentell**. Die JavaScript-Exporte des Pakets sind **intern** |
| `@corabase/firebase` | **Experimentell** |
| `@corabase/plugin-ai`, `@corabase/plugin-insights`, `@corabase/plugin-review` | **Experimentell** |
| `@corabase/mcp` | **Intern** als JavaScript-API; seine Tools liegen außerhalb des Versprechens |
| `@corabase/types`, `@corabase/cms-types`, `@corabase/common`, `@corabase/utils`, `@corabase/codegen`, `@corabase/inference`, `@corabase/forms` | **Intern**: kein Versprechen auf Import-Ebene. Importieren Sie, was Sie brauchen, aus den eingefrorenen Paketen, die es re-exportieren |
| `@corabase/server/esm-resolve-cache`, `@corabase/app/debug`, `@corabase/cms/editor`, `/collection_editor_ui` und `/mcp-view` | **Intern**: Einstiegspunkte, die unser eigenes Runtime-Image, Studio und gespeicherte Apps verwenden |

Die drei Bedeutungen:

- **Eingefroren**: Ein hier aufgeführter Name oder eine hier aufgeführte Form wird
  vor 2.0 weder entfernt noch umbenannt noch in der Bedeutung geändert. Neue Namen
  können in jedem Minor-Release hinzukommen.
- **Experimentell**: ausgeliefert und nutzbar; kann sich in einem Minor-Release mit
  einem Changelog-Eintrag ändern.
- **Intern**: zwischen unseren eigenen Paketen geteilt. Jedes Release kann es
  ändern. `@corabase/types`, `common` und `utils` sind für Sie intern, aber das
  Runtime-Image setzt sie unter jeder bereitgestellten App ein, daher sichern wir
  ihre Exporte weiterhin mit einem Gate ab (`check:api-surface`): Eine Entfernung
  dort würde ein bereitgestelltes Bundle beim Booten brechen.

### Hono und zod sind Teil des Vertrags

`defineFunction` nimmt eine `Hono<HonoEnv>`-App entgegen und gibt sie zurück, und
das Root re-exportiert `z` aus zod. Corabase kapselt keine der beiden Bibliotheken:
Beide sind **fest gepinnte Verträge**. Die Major-Version von Hono und von zod, mit
der 1.0 ausgeliefert wird, ist Teil des 1.x-Versprechens, und der Wechsel einer der
beiden auf eine neue Major-Version ist ein Corabase-Major-Release. Die
Drizzle-Auth-Tabellen sind intern.

### Die eingefrorenen Namen

**Was die Spalte „Eingefroren“ nicht nennt, steht außerhalb des Versprechens.** Die letzte Spalte nennt, was man für eingefroren halten könnte und was es nicht ist. Die Liste ist nicht vollständig. Was außerhalb steht, funktioniert und ist dort dokumentiert, wo es verwendet werden soll; es kann sich in einem Minor-Release ändern, mit einem Changelog-Eintrag.

| Oberfläche | Eingefroren | Außerhalb des Versprechens |
|---|---|---|
| Schema (`@corabase/server/schema`) | `defineTable`, `defineAuthTable`, `defineView`, `defineRpc`, `col.*` und seine Builder, `json.*`, `rel.*`, `pgEnum`, `sql`, `policy.*`, Tabellen-Hooks, `.transform()`, `InferRow`, `InferInsert`, `InferUpdate`, `database`, `bucket`, `queue`, `topic`, `StorageAuthorize`, `composeTableHooks` | Markenkonstanten, die `LEGACY_*`-Rewriter |
| Funktionen (`@corabase/server/functions`) | `defineFunction`, `defineCron`, `corabase`, `logger`, die Auth-Helfer `get*`, `has*`, `is*` und `require*`, `getSql`, `getSignal`, `rateLimit`, `getEnv`, `requireEnv`, `waitUntil`, `ApiError` | Interna von `HonoEnv` |
| Server-Root (`@corabase/server`) | `initializeCorabaseBackend`, `createCorabaseBackend`, `CorabaseBackendOptions`, `loadEnv`, die OAuth-Provider-Factories, `createCustomAuthAdapter`, die Storage-Controller, `createEmailService`, die Jobs-API, die Typen der MCP-Tools | Der Treibervertrag (zieht nach `@corabase/server/driver` um), Test-Helfer (ziehen nach `@corabase/server/testing` um), Bundle-, Boot-, Pod-, Metrik- und Probe-Code |
| Postgres (`@corabase/server-postgres`) | `createPostgresAdapter`, `createPostgresDatabaseConnection`, `openCorabase`, `postgresDriverConfigFromEnv` | CLI-Helfer, die Drizzle-Auth-Tabellen, Interna von CDC und Branching |
| HTTP | Auth-Routen; Datenrouten (list, query, count, `aggregate`, get mit `ETag`, create, update mit `If-Match`, delete, bulk, batch, nested, das `refresh` eines Views); Storage-Routen; Funktionen und RPC; Realtime-Frames; `/health`, `/livez`, JWKS; die REST-Fehlerhülle und `{data, meta}` | Die Routen, die in [Die HTTP-Routen, Pfad für Pfad](#die-http-routen-pfad-für-pfad) so markiert sind; die Socket-Frames von Studio; der Text jeder `message` |
| Webhook-Zustellungen | Die Header `X-Webhook-Id`, `X-Webhook-Event`, `X-Webhook-Delivery`, `X-Webhook-Attempt` und `X-Webhook-Signature` (`sha256=` und der hexadezimale HMAC-SHA256 des rohen Bodys); im Body `type`, `table`, `record`, `old_record`, `schema` und `timestamp` | Wie oft und wann eine Zustellung versucht wird |
| Client-SDK (`@corabase/client`) | `createCorabaseClient` und seine Optionen, Tabellen-CRUD und der Query-Builder, `listen` und `observe`, der Auth-Kern (`signUp`, `signInWithEmail`, `signInWithOAuth`, `signOut`, die Session), Storage, `functions.invoke`, `rpc`, `batch`, `realtime.channel`, die Offline-Konfiguration und die generierte `database.types.ts` | Die Admin-Plane (Benutzer, Schlüssel, Backups, Schema, Cron), die Apple-JS-Helfer, `@corabase/codegen` und die [in den Typen so markierten Member](#member-außerhalb-des-versprechens) |
| Admin (`@corabase/app`, `@corabase/cms`) | `Corabase`, `CorabaseAuth`, `CorabaseCMS`, `CorabaseShell`, `customizeTable` und seine Optionstypen, die Row-Hooks (`useRows`, `useRow`, `useRowWrites`, `useRowCount`, `useAggregate`), `CollectionPanel`, die Komponenten für Datensatzformular und -detailansicht, die eingebauten Aktionen, ein Slot-Mechanismus, ein `FieldProps`, `CorabasePlugin`, die fünf Funktionen des Vite-Plugins | Kontextobjekte (verwenden Sie die `use*`-Hooks), `cms-types` als Paket, `forms`, `app/debug`, gespeicherte Apps |
| UI-Kit (`@corabase/ui`) | Etwa 45 Komponenten (Namen und Props), `cls`, `ErrorBoundary`, `iconSize`, die Namen der Token-Rollen | Die erzeugten Klassen, Mixins, Icons nach Namen, Charts, Interna von `VirtualTable` |
| CLI | `init`, `dev`, `build`, `start`, `upgrade`, `schema generate`, `schema introspect`, `schema stale`, `db push`, `db generate`, `db migrate`, `generate-sdk`, `doctor`, `verify`, `status`, `skills install` und ihre dokumentierten Flags | Jeder andere Befehl, dokumentiert oder nicht: `cora cloud`, `api`, `data`, `users`, `auth`, `api-keys`, `functions`, `cron`, `storage`, `rls`, `logs`, `console`, `mcp`, `migrate`, `eject`, `db branch`, `db backup`, `db restore` und die übrigen |
| Konfiguration und Umgebung | Die Schlüssel von `corabase.json` (`$schema`, `corabase`, `apps.*`, `telemetry`), die festen Projektpfade, die öffentlichen Umgebungsvariablen, also jede, die die Dokumentation beschreibt (`DATABASE_URL`, `JWT_*`, `CORABASE_SERVICE_KEY`, `STORAGE_TYPE` mit `S3_*` und `GCS_*`, `SMTP_*` und weitere; die Liste ist `tooling/scripts/env-registry.mjs`), das Schema `cora`, die Rollen `cora_user`, `cora_admin` und `cora_admin_request`, die `x-corabase-*`-Header | Die internen Variablen dieser Liste: undokumentierte `CORABASE_*`-Verdrahtung |

#### Member außerhalb des Versprechens

Ein Objekt, das Sie in der Hand haben, kann ein Member besitzen, das für unsere eigenen Pakete
da ist. Solche Member sind in den Typen mit `@outsidePromise` markiert, und jedes Release kann
sie ändern:

<!-- outsidePromise -->
- `auth.handleUnauthorized`: die eigene Reaktion des Clients auf einen 401. Installieren Sie
  Ihre mit `client.setOnUnauthorized()`.
- `auth.signInWithPlatformToken`: zwischen dem Admin-Panel und der Plattform, die es hostet.
- `auth.stopAutoRefresh`: Teil von `client.close()`. Wenn Sie keinen geplanten Refresh wollen,
  erstellen Sie den Client mit `auth: { autoRefresh: false }`.
- `CorabaseWebSocketClient`: die Klasse hinter `client.ws`. Versprochen ist von `client.ws` der
  Typ `CorabaseWebSocket`: `state`, `onStateChange`, `on`, `disconnect` und `authenticate`.
- `AuthRepository`: was ein Datenbanktreiber für die Auth-Routen implementiert. Ein Auth-Hook,
  dem eines übergeben wird, kann sich auf die Member verlassen, die `AuthHookRepository` nennt:
  ein Konto finden, anlegen und ändern, seine Rollen und das Beenden seiner Sitzungen.
- `DataDriver.key`, `DataDriver.initialised`, `DataDriver.listenCollection`,
  `DataDriver.listenOne`, `DataDriver.subscribeToExternalChanges`,
  `DataDriver.saveMany`, `DataDriver.updateMany`, `DataDriver.updateWhere`,
  `DataDriver.deleteWhere`, `DataDriver.refreshView`, `DataDriver.delete`,
  `DataDriver.deleteAll`, `DataDriver.updateRelationPivot`,
  `DataDriver.deleteMany`, `DataDriver.batchWrite`,
  `DataDriver.recordingOutcome`, `DataDriver.checkUniqueField`,
  `DataDriver.count`, `DataDriver.readTogether`, `DataDriver.sql`,
  `DataDriver.scanStoredRows`, `DataDriver.scanOtherTables`,
  `DataDriver.serveStoredRows`, `DataDriver.isFilterCombinationValid`,
  `DataDriver.currentTime`, `DataDriver.delegateToCMSModel`,
  `DataDriver.cmsToDelegateModel`, `DataDriver.needsInitTextSearch`,
  `DataDriver.restFetchService`, `DataDriver.checksRowPreconditions`: zwischen dem Server und seinem Treiber. Eine Funktion oder ein Hook, dem ein Treiber
  übergeben wird, kann sich auf `fetchCollection`, `fetchOne`, `save` und `admin` verlassen. Um
  Zeilen anderweitig zu zählen, zu ändern oder zu löschen, hat ein Hook `context.data`, eine
  Funktion `getSql(c)`, und beide haben `corabase.dataAsAdmin`.
- `QueuedMutation.generatedId`, `QueuedMutation.mintedIds`,
  `QueuedMutation.parts`, `QueuedMutation.rollback`,
  `QueuedMutation.schemaVersion`, `QueuedMutation.sent`,
  `QueuedMutation.unservedSince`, `PendingMutation.generatedId`,
  `PendingMutation.mintedIds`, `PendingMutation.parts`,
  `PendingMutation.rollback`, `PendingMutation.schemaVersion`,
  `PendingMutation.sent`, `PendingMutation.unservedSince`, `MutationRollback`: wie die Offline-Warteschlange einen Schreibvorgang erneut abspielt. Ein eigener
  `OfflineStore` bewahrt einen Eintrag vollständig auf und gibt ihn unverändert zurück.
- `DatabaseAdapter.defaultAuthTable`, `DatabaseAdapter.destroy`,
  `DatabaseAdapter.ensureRlsRuntime`, `DatabaseAdapter.ensureSqlFiles`,
  `DatabaseAdapter.ensureTablePolicies`,
  `DatabaseAdapter.finalizeSecurityPosture`, `DatabaseAdapter.getAdmin`,
  `DatabaseAdapter.holdProvisioningLock`, `DatabaseAdapter.initializeAuth`,
  `DatabaseAdapter.initializeDriver`, `DatabaseAdapter.initializeHistory`,
  `DatabaseAdapter.initializeRealtime`, `DatabaseAdapter.initializeWebsockets`,
  `DatabaseAdapter.readTablesSchemaVersion`,
  `DatabaseAdapter.stampTablesSchemaVersion`, `DatabaseAdapter.type`,
  `DatabaseAdapter.verifyConnection`: zwischen dem Server und seinem Treiber. Was `createPostgresAdapter()` zurückgibt,
  geht als Ganzes in die Option `database`, und Sie können sein `ensureTableSchema` aufrufen,
  bevor Sie den Treiber selbst öffnen.
- `DatabaseAdmin.aroundSchemaChange`, `DatabaseAdmin.describeUnmappedTables`,
  `DatabaseAdmin.executeSqlTransaction`, `DatabaseAdmin.fetchApplicationRoles`,
  `DatabaseAdmin.fetchAvailableDatabases`, `DatabaseAdmin.fetchAvailableRoles`,
  `DatabaseAdmin.fetchCurrentDatabase`, `DatabaseAdmin.fetchTableMetadata`,
  `DatabaseAdmin.fetchUnmappedTables`, `DatabaseAdmin.listen`,
  `DatabaseAdmin.openSqlCursor`, `DatabaseAdmin.planSchemaChange`,
  `DatabaseAdmin.planSchemaReconcile`, `DatabaseAdmin.poolStats`,
  `DatabaseAdmin.probe`, `DatabaseAdmin.runSqlScript`,
  `DatabaseAdmin.sampleHealth`, `DatabaseAdmin.syncCompatibilitySchema`: was der Server und Studio von der Datenbank erfragen. Auf `driver.admin` können Sie
  sich auf `executeSql`, `createBranch`, `listBranches`, `getBranchInfo`, `diffBranch`,
  `mergeBranch` und `deleteBranch` verlassen.
- `BackendBootstrapper`, `InitializedDriver`, `RealtimeProvider`: wie ein Treiber geöffnet wird
  und wie er Realtime bereitstellt. Ein eigener Realtime-Transport ist ein `ChannelBus`.
- `ApiKeyStore`, `CronStore`: die eigenen Tabellen des Servers für API-Keys und Cron-Durchläufe.
  Verwalten Sie sie mit dem Client und der CLI.
- `HistoryService`: was ein Treiber für die Zeilenhistorie implementiert und was
  `backend.history.historyService` ist. Um die Historie einzuschalten, verwenden Sie die Option
  `history`.
- `base64Of`, `bytesOf`, `BYTES_TAKEN`: wie der Server und sein Treiber ein `bytea`
  lesen und schreiben, exportiert von `@corabase/server`. In Ihrem eigenen Code tun
  `Buffer.from(value, "base64")` und `buffer.toString("base64")` dasselbe.
- `NavigationViewInternal`, `NavigationViewRowInternal`,
  `NavigationViewCollectionInternal`, `NavigationViewRowCustomInternal`: wie das Admin-Panel
  seine eigenen Adressen liest. Um eine Zeile aus Ihrem Code zu öffnen, verwenden Sie
  `useSidePanel()`.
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
  `PostgresDriverInternals.withholdUnprotectedTables`: was der Postgres-Treiber für seinen
  eigenen Boot aufbewahrt. `db`, `readDb`, `realtimeService`, `driver` und `poolManager`, die Ihnen
  `openPostgresDriver()` daneben gibt, fallen unter das Versprechen.
- `PostgresBackendDriver.source`, `PostgresTableRegistry.declaredTables`,
  `PostgresTableRegistry.refuseOpenTables`,
  `PostgresTableRegistry.refuseWithheldSearch`,
  `PostgresTableRegistry.withholdAsIn`, `PostgresTableRegistry.withholdSearch`, `RealtimeService.listFilterFields`,
  `RealtimeService.narrowsListsOn`, `RealtimeService.resyncSubscriptions`: wie
  die Teile des Postgres-Treibers untereinander zusammenarbeiten.
- `CallerSqlOptions.rowsOf`, `RowPrecondition.onlyPresence`: zwischen den
  Routen des Servers und seinem Treiber.
- `RowTableCellProps.notice`: zwischen den Zellen der eigenen Tabelle des Panels.
<!-- /outsidePromise -->

Wenn Sie einen dieser Typen implementieren, einen Treiber oder einen Speicher, kann jedes
Minor-Release ein Member hinzufügen, das Sie schreiben müssen.

#### Typen, die Sie selbst implementieren

Diese gehören zum Versprechen, und Ihr Code implementiert sie. Bis 2.0 ist ein Member, das wir
einem davon oder dem, was seine Methoden zurückgeben, hinzufügen, optional, sodass sich das, was
Sie geschrieben haben, weiterhin kompilieren lässt:

<!-- implemented -->
- `AuthAdapter`, für [Ihre eigene Anmeldung](/docs/backend/auth-adapters/)
- `UserManagementAdapter`, das `userManagement` eines `AuthAdapter`
- `StorageController`, für [einen eigenen Dateispeicher](/docs/backend/storage/)
- `EmailService`, das `email` eines Ersatzobjekts für `corabase` in Ihren Tests
- `RateLimitStore`, der `store` der Option `rateLimit`
- `ChannelBus`, für [einen Realtime-Transport](/docs/backend/realtime-transports/#writing-your-own-transport)
- `OfflineStore`, für [die Offline-Datenbank](/docs/sdk/offline/)
- `AuthStorage`, wo der Client die Sitzung aufbewahrt
<!-- /implemented -->

#### Die HTTP-Routen, Pfad für Pfad

Ein Pfad, der auf `/*` endet, steht für sich selbst und alles darunter, und der längste passende Pfad entscheidet. Jede Route, die der Server registriert, fällt unter einen davon, und ein Test gleicht die Tabelle mit `contracts/surfaces/http.txt` ab.

| Pfad | In 1.0 | Warum er außerhalb steht |
|---|---|---|
| `/api/auth/*`, `/api/data/*`, `/api/storage/*`, `/api/functions/*`, `/api/rpc/*` | Eingefroren | |
| `/health`, `/api/health`, `/livez`, `/.well-known/jwks.json` | Eingefroren | |
| `/api/auth/keys/*`, `/api/data/:slug/:id/history/*` | Außerhalb | Persönliche API-Schlüssel und die Zeilenhistorie samt Zurücksetzen: Ihre Felder sind noch in snake_case geschrieben |
| `/api/auth/platform-signin`, `/api/auth/platform-revoke` | Außerhalb | Werden von der Hosting-Plattform aufgerufen |
| `/api/admin/*` | Außerhalb | Die eigenen Routen des Admin-Panels und von Studio |
| `/api/cron/*`, `/api/logs/*`, `/api/schema-editor/*` | Außerhalb | Wo diese Admin-Routen lagen, bevor sie unter `/api/admin` umzogen |
| `/api/meta/*`, `/api/schema/*`, `/api/docs`, `/api/swagger` | Außerhalb | Sie beschreiben das Projekt für Werkzeuge und Menschen. Die Routen im OpenAPI-Dokument sind eingefroren, wo diese Tabelle es sagt; die eigene Form des Dokuments ist es nicht |
| `/api/push/*` | Außerhalb | Noch nicht festgelegt |
| `/metrics/*` | Außerhalb | Namen und Labels der Metriken folgen dem, was gemessen wird |
| `/mcp`, `/api/oauth/*`, `/.well-known/oauth-authorization-server`, `/.well-known/oauth-protected-resource/*` | Außerhalb | Sie folgen dem Model Context Protocol und seinem Anmeldestandard |

#### Eingefroren, wie sie heute antworten

Einige eingefrorene Antworten unterscheiden sich voneinander. Sie bleiben, wie sie sind:

- Ein Anlegen antwortet mit 201. Bulk- und Batch-Schreibvorgänge antworten mit 200, weil einer von ihnen Zeilen anlegen, aktualisieren und überspringen kann.
- Das Löschen einer Zeile antwortet mit 204. Das Löschen einer Datei, einer Sitzung oder mehrerer Zeilen antwortet mit 200 und einem Body. Verlassen Sie sich auf den Status: Der Text von `message` wird nicht versprochen.
- `PUT` auf einer Datenroute wirkt wie `PATCH` und antwortet mit dem Header `Deprecation: true`. Es bleibt bis 2.0.
- Die Geräteanmeldung antwortet mit `authorization_pending`, `slow_down` und den anderen Codes aus RFC 8628 in Kleinbuchstaben, wie der Standard sie schreibt.
- Socket-Frames sind für das SDK bestimmt. Einige sagen noch `COLLECTION`, und ein Fehler zu einem Feld oder Wert nennt die Tabelle, auch über HTTP, in `details.collection`.

Vor 1.0 wird jedes Barrel auf diese Namen reduziert, und jede eingefrorene Oberfläche erhält eine durchgesetzte Baseline, sodass eine Entfernung in der CI fehlschlägt (siehe [Die Gates, die diese Verträge absichern](/docs/compatibility-gates/)).

### Deprecation: zwei Releases für jede Entfernung

Ein eingefrorener Name verschwindet erst nach einer Deprecation. Das geschieht in drei Schritten:

1. **Der neue Name kommt, und der alte bleibt als Alias.** Beide tun dasselbe. Die alte Deklaration trägt `@deprecated` und nennt den Ersatz, sodass Ihr Editor sie durchstreicht, und das Changelog führt sie unter Deprecated auf.
2. **Der Alias warnt einmal.** Die erste Verwendung in einem Prozess loggt eine Warnung, die den Ersatz nennt. Ein Typ hat keine Verwendung, die sich loggen ließe; dort ist die Markierung im Editor das einzige Zeichen.
3. **Der Alias geht, frühestens im nächsten Minor-Release vor 1.0 und in 2.0 bei allem Eingefrorenen.** Ein Name wird nie im selben Release als deprecated markiert und entfernt. Was bei Erscheinen von 1.0 noch deprecated ist, bleibt bis 2.0.

Auch was ein Name *bedeutet*, ändert sich nicht: Ein neues Verhalten bekommt einen neuen Namen. Für das, was außerhalb des Versprechens steht, sind dieselben Schritte die Gewohnheit und nicht das Versprechen.

### Namen aus der Zeit vor der Umbenennung

Corabase hieß bis 0.39 Rebase. Corabase schreibt die alten Namen nicht mehr und
liest jeden der folgenden während 1.x weiterhin, wobei einmal pro Prozess eine
Warnung geloggt wird. Entfernt werden sie in 2.0:

- `REBASE_*`-Umgebungsvariablen, gelesen als ihre `CORABASE_*`-Namen
- eine Projektdatei `rebase.json`, gelesen als `corabase.json`
- das Binary `rebase`, das `cora` ausführt
- der Schlüssel `"rebase"` in `corabase.json`, gelesen als `"corabase"`
- die MCP-Tool-Namen `rebase_*`, beantwortet unter ihren `corabase_*`-Namen
- die Request-Header `x-rebase-*`, gelesen neben `x-corabase-*`
- Dateireferenzen `rebase-storage:`, die in den Zeilen bleiben, die sie enthalten,
  und immer aufgelöst werden

Die `Rebase*`-Code-Aliase (`RebaseClient`, das Singleton `rebase` und die übrigen)
sind entfernt: Importieren Sie die `Corabase*`-Namen. Das CHANGELOG führt jeden
einzelnen mit seinem Ersatz auf.
Namen, die eine Datenbank bereits enthält (das Kompatibilitätsschema `rebase`,
Stempel in bestehenden Zeilen, abgeleitete Namen), werden niemals umbenannt: siehe
[Vertrag 6](/docs/compatibility-contracts/#6--derived-database-identifiers).

### So entschieden, wie sie sind

Das API-Audit hat Formen gefunden, an denen keine Entscheidung etwas ändert. Jede
ist bei 1.0 so eingefroren, wie sie ist, oder liegt außerhalb des Versprechens, wo
die obige Tabelle das sagt:

| Befund | Bei 1.0 |
|---|---|
| `count`, `aggregate`, `query` und `bulk` teilen sich den Raum `/:slug/:id`, sodass eine Zeile, deren Text-Schlüssel eines dieser Wörter ist, nicht per ID gelesen werden kann | Unverändert eingefroren |
| OAuth-Provider-IDs werden unter `/auth/<id>` eingehängt, ohne Prüfung auf reservierte Namen | Unverändert eingefroren |
| Ein Realtime-Kanal (Broadcast, Presence, aufbewahrter Verlauf) steht jedem Client offen, der ihn benennen kann | Als Standard eingefroren. Regeln dafür, wer beitreten darf, können in 1.x hinzukommen, für Projekte, die danach fragen |
| Drei SQL-Zugänge, wobei `corabase.sql` unter dem schlichtesten Namen RLS umgeht und `sqlAsAdmin` sowie `getSql(c)` unter RLS laufen | Unverändert eingefroren |
| Sieben flache `storage*`-Optionen neben den verschachtelten `jobs`, `push`, `mcp` und `history` in `CorabaseBackendOptions` | Unverändert eingefroren |
| `setDefaultBackend`, `configureJwt` und `configureAccess` im Server-Root | Außerhalb des Versprechens |
| `_setCorabaseMock` im Server-Root | Außerhalb des Versprechens: ein Test-Helfer, der nach `@corabase/server/testing` umzieht |
| Optionstypen, die nichts exportiert (`RenditionCacheConfig` und weitere) | Unverändert eingefroren |
| `CorabaseApiError` zugleich als Interface und als Klasse | Unverändert eingefroren |
| Die Option `tables`, die an einer Stelle bereitgestellte und an einer anderen kompilierte Tabellen bedeutet | Unverändert eingefroren |
| `@corabase/server/esm-resolve-cache` als Einstiegspunkt | Außerhalb des Versprechens |
| `signInWithLinkedin` neben `signInWithGitHub` | Unverändert eingefroren |
| `cron.toggleJob(id, enabled)` | Außerhalb des Versprechens (Admin-Plane) |
| Der Client, der Slugs errät, wenn er keine `tables` erhält | Unverändert eingefroren |
| `sort` in `customizeTable` neben `orderBy` in `CollectionPanel` | Unverändert eingefroren |
| `FormContext.formex`, das einem benutzerdefinierten Feld den Controller von `@corabase/forms` übergibt | Unverändert eingefroren |
| `any` in veröffentlichten Typen | Unverändert eingefroren |
| `--json` in einer Pipe, das drei Regeln folgt | Eine Regel: JSON mit `--json` oder `CORABASE_JSON=1`, nie, weil stdout eine Pipe ist |
| Befehle mit zwei Schreibweisen (`auth reset-password` und `users reset-password`, `cron` und `cloud cron`) | Unverändert eingefroren |
| `ALLOW_REGISTRATION` neben `DISABLE_SELF_REGISTRATION` | Als zwei Schalter eingefroren: `ALLOW_REGISTRATION=false` lässt den ersten Nutzer noch zu (das Bootstrap-Fenster), `DISABLE_SELF_REGISTRATION=true` nicht |
| Flags, Exit-Codes und JSON-Ergebnis von `rls-check`; die Komponenten und Props des UI-Kits; die Namen der Token-Rollen in `theme.css` | Eingefroren, noch ohne Gate |

## Die versionierten Verträge

Die untenstehenden Werte werden aus dem Quellcode ausgelesen; betrachten Sie die
Dateireferenzen als maßgebliche Wahrheit und diese Tabelle als Übersicht.

```bash
grep -rn "BUNDLE_FORMAT_VERSION =\|RUNTIME_CONTRACT_VERSION =" packages/types/src/types/project_manifest.ts
grep -n "AUTH_SCHEMA_VERSION =" packages/server-postgres/src/auth/schema-version.ts
```

| # | Vertrag | Deklariert in | Geprüft in | Kompatibilitätsrichtung |
|---|---|---|---|---|
| 1 | `corabase`-Bereich in `corabase.json` | Projekt des Benutzers | nur die Deploy-Annahme von Corabase Cloud: Weder die CLI noch eine selbst gehostete Runtime wertet den Bereich aus | Projekt gibt an, welche Runtimes es akzeptiert |
| 2 | `BUNDLE_FORMAT_VERSION` | `packages/types/src/types/project_manifest.ts` | `packages/server/src/boot/bundle.ts` | **abwärtskompatibel**, wo das Layout es erlaubt — Format 3 weist die Formate 1 und 2 ab |
| 3 | `RUNTIME_CONTRACT_VERSION` | dieselbe Datei | dieselbe Datei | **bleibt 1** — die Runtime passt sich jedem für 1 gebauten Bundle an; nur ein Bundle aus der Zeit vor 0.40 wird abgewiesen |
| 4 | `AUTH_SCHEMA_VERSION` | `packages/server-postgres/src/auth/schema-version.ts` | beim Booten, gegen `cora.schema_meta` | **nur vorwärtskompatibel** — neue Runtime migriert alte Datenbanken |
| 5 | `manifest.schemaVersion` | ausgegeben von `cora build` | vom SDK als `x-corabase-schema` gesendet, sofern konfiguriert | informativ — identifiziert, gegen welches Schema ein Client gebaut wurde |
| 6 | Abgeleitete Datenbank-Bezeichner | `contracts/derived-names.txt` | `pnpm check:derived-names` | **eingefroren** — ein Name, den ein Release einmal erzeugt hat, wird niemals neu abgeleitet |

Wie sich jeder einzelne verhält und wann er erhöht wird, steht unter
[Versionierte Verträge](/docs/compatibility-contracts/).

## Was *nicht* eingefroren ist

Klar und deutlich formuliert, damit niemand ein Versprechen hineininterpretiert,
das nie gegeben wurde:

- Vor 1.0 die bereitgestellte TypeScript-API — `defineTable` und `customizeTable`,
  `initializeCorabaseBackend`-Optionen, Admin-Props, SDK-Methodennamen. Version 0.31
  hat Collections in einem Minor-Release durch Tables ersetzt, mit einem Codemod,
  der belegt, dass das generierte SQL unverändert bleibt. Breaking Changes erfolgen
  in Minor-Releases und werden im Changelog angekündigt. Ab 1.0 sind die Namen in
  [Was 1.0 verspricht](#was-10-verspricht) eingefroren.
- `@corabase/studio` über `CorabaseStudio` und seine Konfiguration hinaus,
  `@corabase/mcp`, `@corabase/inference`, `@corabase/plugin-*` — diese entwickeln
  sich am schnellsten und haben die wenigsten Verwender.
- Alles unterhalb des `src/` eines Pakets, das nicht aus dessen Barrel re-exportiert
  wird. `packages/client/src/index.ts` enthält einen Hinweis, der erklärt, dass
  seine Export-Liste genau deshalb kuratiert ist, damit ein interner Export nicht
  versehentlich öffentlich werden kann.
- Das Datenbankschema *Ihrer* Tabellen. Das gehört Ihnen; Corabase besitzt nur das
  `cora`-Schema, daneben `rebase`, sobald eine Datenbank von diesem Namen
  umgezogen ist (0.40) – das Kompatibilitätsschema mit den alten Namen –, und bei
  einer vor 0.13 bereitgestellten Datenbank das alte `auth`-Schema, bis das Booten
  dieses ablöst.

## Verwandte Themen

- [Versionierte Verträge](/docs/compatibility-contracts/) — die sechs Verträge einzeln, und wann jeder erhöht wird
- [Kompatibilitäts-Gates](/docs/compatibility-gates/) — die Tests, die diese Seite absichern, und wie man einen Vertrag ändert
- [Upgrading](/docs/upgrading/) — Was sich von Release zu Release tatsächlich geändert hat
- [Changelog](/docs/changelog/) — Jede Änderung, einschließlich derjenigen, die abwärtskompatibel waren
- [Runtime & Bundles](/docs/architecture/runtime-and-bundles/) — Vertrag 3 — Das Bundle-Format, gegen das ein bereitgestelltes Projekt bereits gebaut ist
