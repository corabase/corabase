---
sourceHash: 67fea7de3bf572c0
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
| REST-API + generiertes SDK | Stabil | Routen, Query-Namen, Header und Cookies haben eine Baseline (`contracts/surfaces/http.txt` und `wire.txt`; eine Entfernung lässt die CI fehlschlagen; siehe [Die Gates, die diese Verträge absichern](#die-gates-die-diese-verträge-absichern)); `client-sdk-e2e` steuert Registrierung → Anmeldung → RLS-bezogene Lesevorgänge → Refresh → Storage → Realtime durchgängig end-to-end |
| Auth — E-Mail/Passwort, OAuth, OIDC, Magic Link, Einmalcode | Stabil | Zwölf OAuth-Provider sind enthalten. Das Auth-Schema ist ein versionierter Vertrag, der beim Booten gestempelt und geprüft wird |
| Auth — MFA (TOTP) | Beta | Registrierung, Verifizierung und Wiederherstellung funktionieren und sind getestet. Die Schlüsselrotation für den Verschlüsselungsschlüssel ist implementiert, und ein Admin setzt den Faktor eines ausgesperrten Benutzers über die Benutzeraktionen in Studio zurück (`DELETE /api/admin/users/:uid/mfa`) |
| Row-Level Security | Stabil | Das Kernstück des Produkts. `pnpm rls:check` prüft eine aktive Datenbank anhand von fünfzehn Kontrollen, und die RLS-e2e-Suite wird bei jedem Push ausgeführt |
| Storage | Stabil | Lokal, S3 und GCS. Standardmäßig auf „deny“ in der Produktion seit 0.17.0, und das Scaffold enthält einen Authorize-Hook |
| Realtime | **Beta** | Jeder Frame ist ein Lesevorgang unter dem eigenen RLS-Geltungsbereich des Abonnenten. Sockets eines Benutzers auf einer Liste teilen sich diesen Lesevorgang, und eine Liste, die nach einer Spalte der Zeile gefiltert ist (`where owner == me`), wird nur abgefragt, wenn ein Schreibvorgang sie erreichen kann: 5.000 Benutzer, die jeweils ihre eigenen Zeilen beobachten, kosten **einen** Lesevorgang pro Schreibvorgang, Auslieferungszeit ~305 ms (gemessen, `tooling/scripts/bench-realtime-fanout.mts`). Die Grenze ist eine Liste, die ausschließlich durch RLS eingegrenzt wird: ein Lesevorgang pro eindeutigem Benutzer pro Schreibvorgang, d. h. 5.000 Benutzer auf derselben ungefilterten Liste bedeuten 5.000 Lesevorgänge und ~2,6 s, bis der Fan-Out abgeschlossen ist. Korrekt bei jeder Skalierung; filtern Sie nach der Spalte, die die Policy liest, um bei einem Lesevorgang zu bleiben |
| Vektorsuche (pgvector) | Beta | Jede Vektorspalte erhält standardmäßig einen HNSW-Index für Kosinus-Distanz, anpassbar pro Spalte über `col.vector({ dimensions, index })` (Methode, Distanzen, Build-Parameter) oder deaktivierbar, was einen exakten Scan hinterlässt. pgvector kann Spalten mit mehr als 2.000 Dimensionen nicht indizieren, weshalb diese unindiziert bleiben und gescannt werden |
| Offline-Sync | Beta | Mutationen enthalten Idempotenzschlüssel, die der Server berücksichtigt, und die beim Juli-Audit festgestellten Datenverlustfehler wurden behoben. Das Konfliktmodell ist Last-Write-Wins ohne feldweises Zusammenführen |
| Entity-Historie | Stabil | Snapshot-basiert, abgesichert durch eine eigene Suite |
| Funktionen und Crons | Stabil | Der portable Einstiegspunkt (`@corabase/server/functions`) ist ein versionierter Vertrag mit einem eigenen API-Surface-Abschnitt |
| MCP-Server + Agent-Skills | Beta | `@corabase/mcp` läuft über stdio: 53 Tools, Bearer-Authentifizierung pro Projekt, destruktive Tools verweigern nicht-lokale Ziele, sofern nicht ausdrücklich aktiviert. Seit 0.21 kann der Server auch einen Remote-Endpunkt `/mcp` einhängen — OAuth 2.1, 17 Daten-Tools (die vier für gespeicherte Apps sind experimentell), jeder Aufruf unter der RLS des angemeldeten Benutzers — standardmäßig deaktiviert, es sei denn `CORABASE_MCP_ENABLED=true`, und nur für Postgres |
| Studio (SQL, Schema, RLS, API-Explorer) | Beta | Täglich im Einsatz bei echten Projekten. Branching ist im OSS-Paket vorhanden und in Corabase Cloud bewusst nicht freigeschaltet, da es für den Wechsel eines laufenden Deployments auf einen Branch noch kein Konzept gibt |
| CMS + Admin-Panel | Beta | Vollständig für CRUD, Relationen, Storage-Felder und Rollen. **Die Datentabelle besitzt keine Grid-Semantik** — kein `role`, kein `aria-rowindex`, `tabIndex` entfernt — daher können Tastatur- und Screenreader-Benutzer die Hauptansicht nicht bedienen. Keine Entwürfe, keine sprachspezifischen Inhalte, kein Block-Rich-Text |
| PGlite verwaltete Dev-Datenbank | Beta | Konfigurationsfreies `cora dev` ohne Docker. Eine Session zur Zeit, daher werden Anfragen serialisiert und Nebenläufigkeit kann dagegen nicht reproduziert werden; auf Atlas basierende Befehle (`db push`, `generate`, `migrate`) planen gegen ein zweites, temporäres PGlite, das für den Befehl gestartet wird; `db branch` funktioniert dort nicht und weist explizit darauf hin |
| Helm-Chart | Beta | Rendert die Split-Process-Topologie und wird bei jedem Release in der OCI-Registry veröffentlicht. Der Standard bleibt ein einzelner Container |
| `@corabase/firebase` | Experimentell | Firestore als Quelle, die das Admin-Panel direkt neben den Tabellen des Backends liest: `defineFirestoreCollection` in `frontend/src/cms`, übergeben als `externalCollections`. Kein RLS, keine SQL-Oberfläche; der Postgres-Funktionsumfang wird nicht übertragen. Der Firestore-Treiber ignoriert `or(...)`/`and(...)`-Filtergruppen, sodass eine Abfrage, die eine solche verwendet, jede Zeile liest, die ihre einfachen Filter zulassen |
| Corabase Cloud | **Private Beta** | Live, betreibt echte Mandanten, Zugang wird schrittweise freigeschaltet. Kein Self-Service |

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

| Oberfläche | Eingefroren | Außerhalb des Versprechens |
|---|---|---|
| Schema (`@corabase/server/schema`) | `defineTable`, `defineAuthTable`, `defineView`, `defineRpc`, `col.*` und seine Builder, `json.*`, `rel.*`, `pgEnum`, `sql`, `policy.*`, Tabellen-Hooks, `.transform()`, `InferRow`, `InferInsert`, `InferUpdate`, `database`, `bucket`, `queue`, `topic`, `StorageAuthorize`, `composeTableHooks` | Markenkonstanten, die `LEGACY_*`-Rewriter |
| Funktionen (`@corabase/server/functions`) | `defineFunction`, `defineCron`, `corabase`, `logger`, die Auth-Helfer `get*`, `has*`, `is*` und `require*`, `getSql`, `getSignal`, `rateLimit`, `getEnv`, `requireEnv`, `waitUntil`, `ApiError` | Interna von `HonoEnv` |
| Server-Root (`@corabase/server`) | `initializeCorabaseBackend`, `createCorabaseBackend`, `CorabaseBackendOptions`, `loadEnv`, die OAuth-Provider-Factories, `createCustomAuthAdapter`, die Storage-Controller, `createEmailService`, die Jobs-API, die Typen der MCP-Tools | Der Treibervertrag (zieht nach `@corabase/server/driver` um), Test-Helfer (ziehen nach `@corabase/server/testing` um), Bundle-, Boot-, Pod-, Metrik- und Probe-Code |
| Postgres (`@corabase/server-postgres`) | `createPostgresAdapter`, `createPostgresDatabaseConnection`, `openCorabase`, `postgresDriverConfigFromEnv` | CLI-Helfer, die Drizzle-Auth-Tabellen, Interna von CDC und Branching |
| HTTP | Auth-Routen; Datenrouten (list, query, count, get mit `ETag`, create, update mit `If-Match`, delete, bulk, batch, nested); Storage-Routen; Funktionen und RPC; Realtime-Frames; `/health`, `/livez`, JWKS; die REST-Fehlerhülle und `{data, meta}` | `/api/admin/*`, die Socket-Frames von Studio |
| Client-SDK (`@corabase/client`) | `createCorabaseClient` und seine Optionen, Tabellen-CRUD und der Query-Builder, `listen` und `observe`, der Auth-Kern (`signUp`, `signInWithEmail`, `signInWithOAuth`, `signOut`, die Session), Storage, `functions.invoke`, `rpc`, `batch`, `realtime.channel`, die Offline-Konfiguration und die generierte `database.types.ts` | Die Admin-Plane (Benutzer, Schlüssel, Backups, Schema, Cron), die Apple-JS-Helfer, `@corabase/codegen` |
| Admin (`@corabase/app`, `@corabase/cms`) | `Corabase`, `CorabaseAuth`, `CorabaseCMS`, `CorabaseShell`, `customizeTable` und seine Optionstypen, die Row-Hooks (`useRows`, `useRow`, `useRowWrites`, `useRowCount`, `useAggregate`), `CollectionPanel`, die Komponenten für Datensatzformular und -detailansicht, die eingebauten Aktionen, ein Slot-Mechanismus, ein `FieldProps`, `CorabasePlugin`, die fünf Funktionen des Vite-Plugins | Kontextobjekte (verwenden Sie die `use*`-Hooks), `cms-types` als Paket, `forms`, `app/debug`, gespeicherte Apps |
| UI-Kit (`@corabase/ui`) | Etwa 45 Komponenten (Namen und Props), `cls`, `ErrorBoundary`, `Icon`, die Namen der Token-Rollen | Die erzeugten Klassen, Mixins, Icons nach Namen, Charts, Interna von `VirtualTable` |
| CLI | `init`, `dev`, `build`, `start`, `upgrade`, `schema generate`, `schema introspect`, `schema stale`, `db push`, `db generate`, `db migrate`, `generate-sdk`, `doctor`, `verify`, `status`, `skills install` und ihre dokumentierten Flags | `cora cloud`; die Befehle für Daten, Benutzer, Logs und Konsole; `eject`; `db branch` |
| Konfiguration und Umgebung | Die Schlüssel von `corabase.json` (`$schema`, `corabase`, `apps.*`, `telemetry`), die festen Projektpfade, die öffentlichen Umgebungsvariablen, also jede, die die Dokumentation beschreibt (`DATABASE_URL`, `JWT_*`, `CORABASE_SERVICE_KEY`, `STORAGE_TYPE` mit `S3_*` und `GCS_*`, `SMTP_*` und weitere; die Liste ist `tooling/scripts/env-registry.mjs`), das Schema `cora`, die Rollen `cora_user`, `cora_admin` und `cora_admin_request`, die `x-corabase-*`-Header | Die internen Variablen dieser Liste: undokumentierte `CORABASE_*`-Verdrahtung |

Vor 1.0 wird jedes Barrel auf diese Namen reduziert, und jede eingefrorene
Oberfläche erhält eine durchgesetzte Baseline, sodass eine Entfernung in der CI
fehlschlägt (siehe
[Die Gates, die diese Verträge absichern](#die-gates-die-diese-verträge-absichern)).

### Deprecation: zwei Releases für jede Entfernung

Ein umbenannter oder verschobener öffentlicher Name behält seine alte Schreibweise
für mindestens ein Minor-Release, als Deklaration mit dem Tag `@deprecated`, die den
Ersatz nennt, sodass Ihr Editor sie durchstreicht. Eine als deprecated markierte
Funktion loggt außerdem einmal pro Prozess eine Warnung. Die Entfernung erfolgt in
einem späteren Release, niemals in dem, das die Deprecation einführt. Alles, was bei
Erscheinen von 1.0 noch deprecated ist, bleibt bis 2.0 erhalten.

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
Vertrag 6 unten.

### So entschieden, wie sie sind

Das API-Audit hat Formen gefunden, an denen keine Entscheidung etwas ändert. Jede
ist bei 1.0 so eingefroren, wie sie ist, oder liegt außerhalb des Versprechens, wo
die obige Tabelle das sagt:

| Befund | Bei 1.0 |
|---|---|
| `count`, `aggregate`, `query` und `bulk` teilen sich den Raum `/:slug/:id`, sodass eine Zeile, deren Text-Schlüssel eines dieser Wörter ist, nicht per ID gelesen werden kann | Unverändert eingefroren |
| OAuth-Provider-IDs werden unter `/auth/<id>` eingehängt, ohne Prüfung auf reservierte Namen | Unverändert eingefroren |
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

### 1 — `corabase` in `corabase.json`

Ein SemVer-Bereich, ähnlich zu lesen wie `engines` in einer `package.json`: welche
Runtime-Versionen dieses Projekt akzeptiert. Er heißt bewusst `corabase` und nicht
`runtime`, da `runtime` bei einer App bereits angibt, *wer den Prozess besitzt*
(`managed` | `custom`). Ein Manifest
aus der Zeit vor der Umbenennung in Corabase schreibt `rebase`; das wird weiterhin gelesen.

### 2 — `BUNDLE_FORMAT_VERSION` (aktuell 3)

Das On-Disk-Layout eines erstellten Bundles. Eine Runtime verweigert ein Bundle,
dessen Format neuer ist als ihr eigenes, und liest ein älteres, sofern das Layout
dies zulässt. Dadurch kann die Managed-Ebene einen Mandanten auf ein neues Image
umstellen, ohne dass jemand sein Projekt neu bauen muss.

- **1** — `mode: "cms" | "baas" | "static"`, `entry.static` ein einzelnes Verzeichnis,
  `entry.admin` für ein gebündeltes Admin-Panel.
- **2** — `kind: "backend" | "static"`, `entry.static` eine Liste, `entry.admin`
  entfernt.
- **3** (0.31) — Das Schema ist `entry.tables`, das kompilierte `backend/schema`,
  neben `entry.resources`, `entry.storage` und `entry.hooks`; `entry.config`,
  `entry.collections` und `entry.usersCollection` wurden entfernt. **Die Formate 1
  und 2 werden abgewiesen, nicht aktualisiert**: Sie enthalten `config/collections`,
  womit eine Runtime, die `backend/schema` liest, nichts anfangen kann; ihr Start
  würde die Datenbank introspektieren und eine abweichende API bereitstellen. Die
  Abweisung verweist auf `cora migrate collections-to-tables`; migrieren Sie den
  Quellcode und bauen Sie neu. Dies war der einzige Bruch der Abwärtskompatibilität,
  der zusammen mit der unten genannten Erhöhung des Runtime-Vertrags vorgenommen wurde.

**Wann erhöhen?** Wenn sich das Layout so ändert, dass eine ältere Runtime ein
neueres Bundle falsch interpretieren würde. Die Erhöhung verwandelt ein „startet
und liefert nichts aus“ in eine explizite Startverweigerung.

### 3 — `RUNTIME_CONTRACT_VERSION` (aktuell 1)

Die Major-Version des Bundle↔Runtime-Vertrags. Sie unterscheidet sich von der
Version des `@corabase/server`-Pakets, das beliebig viele Minor- und Patch-Releases
erhalten kann, während diese Version unverändert bleibt.

**Sie bleibt bei 1 und wird niemals erhöht.** Vertrag 1 ist das Versprechen, dass
jedes Runtime-Image jedes Bundle ausführt, das bereits darauf bereitgestellt ist.
Wenn eine Framework-Änderung ein älteres Bundle auf einem neueren Image brechen
würde, passt sich das Image an das Bundle an, das es lädt (es liest die eigenen
Versionen des Bundles und verhält sich entsprechend); es weist ein für Vertrag 1
gebautes Bundle niemals ab und schickt es niemals in einen Crash-Loop. Eine
Änderung, die ein altes Bundle nicht überstehen kann, wird so lange neu entworfen,
bis es das kann, oder erhält bei einer Layout-Änderung `BUNDLE_FORMAT_VERSION`,
niemals diese Zahl.

Ihre Geschichte erklärt die zwei Zahlen, die eine Runtime noch erkennt. Version
0.31 ging zu Vertrag 2 über, zusammen mit Bundle-Format 3, als sich das
Schema-Modell änderte und das Bundle jedes Mandanten aus migriertem Quellcode neu
gebaut wurde. Version 0.40.0 nannte den ersten Vertrag von Corabase 3, als die
Datenbankseite nach `cora` umzog. Version 0.41.0 hat die Zählung von Corabase für
denselben Vertrag bei 1 neu begonnen, sodass ein Bundle, das 3 angibt, als 1
gelesen wird. Ein Bundle mit Vertrag 2 wurde vor 0.40 gebaut, gegen eine
Datenbankseite, die noch `rebase` hieß, und ist das einzige Bundle, das abgewiesen
wird: Die Meldung fordert seinen Besitzer auf, es mit `cora build` neu zu bauen.

### 4 — `AUTH_SCHEMA_VERSION` (aktuell 2)

Wird in `cora.schema_meta` eingetragen und beim Booten verglichen. Eine Runtime
**verweigert den Start** gegen eine Datenbank, die von einer neueren
Framework-Version migriert wurde, anstatt auf einer Datenstruktur zu operieren, die
sie nicht versteht – bei einem Rolling Deploy ist das der Unterschied zwischen der
Hälfte der Flotte, die Fehler ausgibt, und der Hälfte der Flotte, die Daten korrumpiert.

Die Vorwärtsmigration erfolgt automatisch: `ensureAuthTablesExist` aktualisiert
eine ältere Datenbank. Beachten Sie, dass dieser Migrationsblock bewusst in ein
`try/catch` gekapselt ist und loggt, anstatt Exceptions zu werfen – ein humpelnder
Start ist besser als ein Crash-Loop –, weshalb **„er ist hochgefahren“ nichts
beweist**. Jede Assertion in der Upgrade-Suite liest stattdessen den Katalog oder
die Daten aus.

**Wann erhöhen?** Wenn eine Migration von einer älteren Runtime keinesfalls
übersprungen werden darf. Erhöhen Sie sie nicht bei einer additiven,
abwärtskompatiblen Spalte; ein praktisches Beispiel für diese Abwägung findet sich
in `packages/server-postgres/src/auth/ensure-tables.ts`.

### 5 — `manifest.schemaVersion`

<span class="since-badge" data-since="0.43">Seit 0.43</span>

Ein Hash der kompilierten Tabellen-Deskriptoren (`v2:…` seit 0.31), der im
Bundle-Manifest ausgegeben und von einem generierten SDK im Header `x-corabase-schema`
(`SCHEMA_VERSION_HEADER`) zurückgegeben wird. Er existiert, damit die Plattform
melden kann: „Diese App wurde gegen ein älteres Schema gebaut“, anstatt beim ersten
Request rätselhaft fehlzuschlagen.

`cora generate-sdk` schreibt den Wert in `schema.meta.ts`; übergeben Sie ihn an
den Client, um ihn zu übermitteln:

```typescript
import { SCHEMA_VERSION } from "./generated/sdk/schema.meta";

const corabase = createCorabaseClient<Database>({
    baseUrl: "http://localhost:3001",
    tables: tablesDictionary,
    schemaVersion: SCHEMA_VERSION,
});
```

Das Backend liest diesen Header bei jedem Datenaufruf aus. Ein Schema-Drift führt
niemals zur Ablehnung eines Aufrufs – ein SDK, das ein Schema hinterherhinkt, ist
meist dennoch kompatibel, und das Backend vor dem Frontend auszurollen ist die
übliche Deployment-Reihenfolge. Wenn ein Aufruf jedoch mit einem 400 oder 404
fehlschlägt, enthält der Fehler den Drift als Ursache:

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

Eine umbenannte Spalte wird so als „Ihr SDK ist veraltet, bitte neu generieren“
interpretiert und nicht als ein Feld, von dessen Existenz Ihre eigenen Typen
fälschlicherweise ausgehen. Ein erfolgreicher Request erfährt davon nichts.
`CLIENT_SCHEMA_STALE` erhält ein SDK ab 0.43; ein älterer Aufrufer liest dieselbe Ursache als `SCHEMA_DRIFT`, wie bisher (siehe unten).

Dies gilt **ausschließlich für Tabellen** – deren kompilierte Deskriptoren, in
denen ein Hook lediglich als Presence-Flag enthalten ist. Der Code eines Hooks
oder die Bearbeitung einer Funktion ändert den Vertrag des Clients nicht und darf
nicht jedes generierte SDK entwerten. Da 0.31 den Hash von Collections auf
Deskriptoren umgestellt hat, meldet jede mit `v1:` gestempelte Datenbank die
Änderung genau einmal bei der Neu-Stempelung (Boot des Schema-Owners oder
`cora db push`), und jedes generierte SDK gilt einmalig als veraltet.

### Wer ruft an?

<span class="since-badge" data-since="0.43">Seit 0.43</span>

Drei weitere Identifikationssignale, von denen keines für sich genommen den Zugriff
beschränkt:

- **`GET /api/meta/schema-version`** ist unauthentifiziert und antwortet mit der
  `schemaVersion` des Projekts *und* seiner `runtime` (`version` und `contract`).
  Ein CI-Job, der sein generiertes SDK mit einem Live-Projekt vergleicht, benötigt
  keine Zugangsdaten, ebenso wenig wie ein Client, der wissen möchte, mit welcher
  Runtime er kommuniziert.
- **`x-corabase-client: js/<version>`** wird bei jedem Request mitgesendet, den
  `@corabase/client` sendet, und als `client` im `AUTHENTICATE`-Frame des
  Realtime-Sockets. Der Server loggt ihn und lehnt deswegen nichts ab. So kann ein
  Server erkennen, welche SDKs ihn noch aufrufen, bevor sich eine Wire-Form ändert;
  ein Request ohne diesen Header stammt von einem SDK, das älter als 0.43 ist, oder
  von etwas anderem.

  Er entscheidet auch, welche Form eine Antwort hat, wo sich eine Form für 1.0 geändert hat. Ein deploytes Frontend behält das SDK, mit dem es gebaut wurde, während die Runtime darunter aktualisiert wird; ein Server antwortet mit einer geänderten Form daher nur einem SDK, das sie liest: `js/<version>` ab `0.43.0-0` (`NEW_WIRE_SHAPES_SINCE` in `@corabase/server`; jede 0.43-Vorabversion und jeder 1.0-Release-Candidate zählt). Alle anderen, auch ein Aufrufer ohne Header, erhalten durch 1.x die Antworten wie vor 0.43:

  |   | Ein SDK ab 0.43 | Alle anderen |
  | --- | --- | --- |
  | Datenbank hinter dem Code (`42P01`, `42703`) | `DATABASE_SCHEMA_STALE` | `SCHEMA_DRIFT` |
  | Ein veralteter `x-corabase-schema`, als `cause.code` | `CLIENT_SCHEMA_STALE` | `SCHEMA_DRIFT` |
  | `GET /api/storage/list` | `{ data: { prefixes, items }, meta: { limit, hasMore, nextCursor? } }` | `{ data: { prefixes, items, nextPageToken? } }` |
  | `GET /api/storage/metadata/` ohne Objekt | `404`, `NOT_FOUND` | `404 { data: null, fileNotFound: true }` |
  | `DELETE /api/storage/file/` ohne Datei | `400`, `BAD_REQUEST` | `200 { message: "No file to delete" }` |
  | Socket-Frame `error` | `payload.error` ist `{ message, code }`; Routing-Felder nur oben | `payload.error` ohne Code ein bloßer String, wiederholt als `error` oben; `channel` auch in `payload` |
  | Socket-Frame `ERROR` zu einem Kanal | `channel` nur oben | `channel` oben und in `payload` |

  Der Socket entscheidet nach dem `client` des `AUTHENTICATE`-Frames; ein Socket ohne Anmeldung erhält die Antworten wie vor 0.43. Anfragenamen sind nicht geschaltet: ein Server liest die 1.0-Schreibweise und die vorherige (`limit` und `maxResults`, `after` und `pageToken` bei einer Storage-Auflistung; `vectorSearch` und `vector_search`, `vectorDistance` und `vector_distance`, `vectorThreshold` und `vector_threshold`, `onConflict` und `on_conflict` bei der Daten-API). Envelope und Socket-Fehlerframe sind als JSON Schemas veröffentlicht: `https://corabase.dev/schemas/error-envelope.json` und `https://corabase.dev/schemas/socket-error-frame.json`.
- **`User-Agent: corabase-cli/<version>`** wird bei jedem `cora cloud`-Request
  mitgesendet. Das Wire-Format der Control Plane entwickelt sich schneller als das,
  was auf npm veröffentlicht wird. Sie muss daher in der Lage sein, einem alten
  Client mit `CLI_TOO_OLD` und der Mindestversion zu antworten – was sie nur für
  Aufrufer tun kann, die sich zu erkennen geben.

### 6 — Abgeleitete Datenbank-Bezeichner

Jeder Name, den dieses Framework eigenständig ermittelt, anstatt ihn vorgegeben
zu bekommen: eine Foreign-Key-Spalte, ein Foreign-Key-Constraint, eine
Junction-Tabelle und ihre beiden Schlüsselspalten, ein Enum-Typ, ein Policy-Name,
die `snake_case`-Spalte eines `camelCase`-Spaltenschlüssels. Seit 0.31 werden
Tabellen mit `defineTable` deklariert, was exakt dieselben Namen ableitet, die eine
Collection für ein äquivalentes Schema abgeleitet hat; `cora migrate collections-to-tables`
weist dies pro Projekt nach, indem das generierte SQL Byte für Byte verglichen wird.

> **Ein abgeleiteter Bezeichner ist in dem Moment eingefroren, in dem ein Release ihn ausgibt.**

Nicht „eingefroren bis zum nächsten Major-Release“ – sondern dauerhaft eingefroren.
Die Begründung unterscheidet sich von den anderen fünf Verträgen und wiegt
schwerer. Jene sind versioniert, sodass eine Diskrepanz *erkannt* und abgewiesen
werden kann. Dieser hier nicht: Der Name wird an dem Tag, an dem deployed wird,
in die Kundendatenbank geschrieben, und eine Spalte trägt keinen Versionsstempel.
Jede Datenbank, die jemals von einem ausgelieferten Release bereitgestellt wurde,
behält die Namen, die damals abgeleitet wurden, und kein Code in diesem Repository
kann eingreifen und sie alle nachträglich umbenennen.

Version 0.13 ist das Paradebeispiel dafür. `generateForeignKeyName` lernte,
unregelmäßige Pluralformen korrekt in den Singular zu überführen –
`categorie_id` → `category_id`, `addres_id` → `address_id` –, was unbestreitbar die
bessere Namensableitung darstellt, jedoch jede bestehende Datenbank mit einem
unregelmäßigen Plural beschädigte. Boot-Ensure migrierte die Spalte, die Daten
blieben also erhalten; die im Projekt eingecheckte `schema.generated.ts` tat dies
jedoch nicht, und der Boot-Vorgang schlug an einer Spalte fehl, die vorhanden war.
Drei Commits, ein neuer Nahtstellentest und ein dauerhafter Eintrag in den
Upgrade-Hinweisen – im Austausch für einen schöner aussehenden Spaltennamen, nach
dem niemand gefragt hatte.

**Wenn eine Ableitung nachweislich fehlerhaft ist**, wird sie für Tabellen
geändert, die *danach* erstellt werden, gesteuert über eine im Projekt
hinterlegte Namensstrategie – niemals rückwirkend und niemals als Nebeneffekt
einer Optimierung der zugrundeliegenden Funktion.

**Die einzige legitime Ausnahme** ist eine Änderung, die den Code mit einem Namen
in Einklang bringt, den die Datenbank *bereits besitzt*. Das Praxisbeispiel ist
die Kürzung von Bezeichnern: Postgres kürzt Bezeichner stillschweigend auf 63
Bytes, sodass ein längerer abgeleiteter Constraint-Name im Katalog niemals so
hieß – die Ableitung beschrieb ein Objekt, das unter dieser Schreibweise gar
nicht existierte, und Boot-Ensure führte bei jedem einzelnen Start erneut
`ADD CONSTRAINT` aus, da der Vergleich niemals zutreffen konnte. Eine Kürzung bei
der Erstellung ändert, was dieses Repo *ableitet*, und ändert absolut nichts daran,
was eine bereitgestellte Datenbank *enthält*. Das ist das anzuwendende Kriterium:
nicht „ist der neue Name besser“, sondern „muss sich eine bestehende Datenbank
ändern“.

Der andere Fall, in dem sich ein Name ändern darf, ist eine Gruppe von Namen, die
niemals alle gleichzeitig existieren konnten. Eine Regel über mehrere Operationen
auf einer Tabelle mit 42 Bytes oder mehr leitete
`<table>_default_admin_write_insert`, `_update` und `_delete` ab, und alle drei
wurden auf dieselben 63 Bytes gekürzt. Postgres speicherte eine einzige Policy,
DELETE, und verweigerte jedes Admin-INSERT und -UPDATE. Nur wenn die Namen einer
Regel auf diese Weise kollidieren, werden sie Suffix-orientiert abgeleitet, als
`<head>_<hash8>_<op>`. Jeder Name, der heute funktioniert, behält seine
Schreibweise. Beim nächsten Boot oder Push wird die eine abgeschnittene Policy
entfernt und eine Policy für jede Operation angelegt.

Was immer sicher ist: einen alten Namen zu *erkennen*, um ihn zu migrieren.
`legacyForeignKeyName` existiert, um erkannt zu werden, niemals um generiert zu
werden, und die Baseline fixiert auch diese Erkennungen. Das Entfernen einer
Erkennung würde jede Datenbank, die diese Schreibweise noch nutzt, stillschweigend
wieder in einen unmigrierten Zustand versetzen.

**Das Gate.** `tooling/scripts/derived-names.mts` schleust eine Naming-Stress-Fixture
– unregelmäßige Pluralformen, eine `ss`-Endung, ein Akronym, eine Junction über
einen Plural-Slug, explizite Overrides, ein Slug, der lang genug ist, um gekürzt
zu werden – durch beide Generatoren für Schema-DDL und gibt jeden Bezeichner aus,
den einer von beiden erzeugt:

```bash
pnpm check:derived-names
```

Eine geänderte oder entfernte Zeile schlägt als Vertragsbruch fehl, wobei die alte
und neue Schreibweise nebeneinander dargestellt werden. Eine rein additive Änderung
schlägt ebenfalls fehl, jedoch mit dem Hinweis „regenerate“ – damit die Baseline
nicht unbemerkt abdriften kann.

Es stellt außerdem sicher, dass `cora db push` und das Boot-Ensure der Managed
Runtime dieselben Namen ableiten – was einen zweiten Vertrag darstellt, der im
ersten verborgen liegt: Beide kompilieren dieselben Tabellen über unterschiedlichen
Code, und ein Projekt, das einmal per Push übertragen und später gebootet wird, darf
nicht am Ende zwei verschiedene Schemata aufweisen.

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

## Die Gates, die diese Verträge absichern

Nichts von alledem ist bloße Konvention – hinter jedem Punkt steht ein Test, der
fehlschlägt, sobald er verletzt wird:

| Gate | Was es absichert |
|---|---|
| `pnpm verify:corpus` | Jede Bundle-Form, die jemals ausgeliefert wurde, gestartet auf der heutigen Runtime. Fixtures in `tests/fixtures/bundles/` sind **manuell erstellt und eingefroren** — ein Fixture, das der Builder neu generiert, würde sich jedes Mal verändern, wenn sich der Builder ändert |
| `pnpm verify:selfhost` | Ein echtes Bundle, gebaut, zusammengefasst, gebootet und abgerufen, wie es ein Browser tun würde |
| `upgrade-e2e.test.ts` | Alte Datenbankschemata (`schema-snapshots/`), verarbeitet durch die aktuelle Runtime |
| `tests/e2e/tests/cli-init-e2e.ts` | Ein Scaffold-Projekt, installiert aus **echten Tarballs**, nicht aus Workspace-Links |
| `tests/e2e/tests/client-sdk-e2e.ts` | Der Endbenutzer-Pfad: Registrieren → Anmelden → RLS-bezogene Lesevorgänge → Refresh → Storage → Realtime |
| `pnpm check:derived-names` | Jeder Spalten-, Constraint-, Junction-, Enum- und Policy-Name, den das Framework ableitet – und dass Boot und `db push` diese identisch ableiten |
| `pnpm rls:check` | Die Policies des generierten Schemas |
| `pnpm check:api-surface` | Jeder Export und dessen Member der fünf Pakete, die das Image bereitstellt — `@corabase/server`, `types`, `client`, `common`, `utils` — plus drei Subpfade, `@corabase/server/functions`, `@corabase/server/schema` und `@corabase/common/migrate`, abgeglichen gegen die acht Abschnitte von `contracts/server.api.txt`. Dies sind die Pakete, die `infra/docker/entrypoint.mjs` per Symlink über die eigenen Kopien eines bereitgestellten Bundles legt. Das Entfernen eines Exports aus einem dieser Pakete führt bei niemandem zu einem Kompilierfehler — sondern zu einem Boot-Fehler in der gesamten Flotte während eines Rollouts, den niemand angefordert hat |
| `pnpm check:surfaces` | Eine Baseline pro öffentlicher Oberfläche in `contracts/surfaces/`: `http.txt` (Routen, Query-Namen, Fehlercodes), `wire.txt` (Header, Cookies, Socket-Frames, Rollen, die `cora.*`-SQL-Funktionen, API-Key-Präfixe), `cli.txt` (Befehle und Flags), `config.txt` (Schlüssel von `corabase.json`), `env.txt` (Umgebungsvariablen) und `deprecated.txt` (Aliase, die Editoren nicht sehen können), die leer bleiben muss und fehlschlägt, wenn sie es nicht ist. Bei den übrigen schlägt eine Entfernung fehl, lokal und in der CI, bis sie bewusst übernommen wird; eine Ergänzung wird in die Datei geschrieben und in der CI als Warnung gemeldet. Siehe [Noch nicht durch Gates abgesichert](#noch-nicht-durch-gates-abgesichert) |
| `pnpm check:surfaces:exports` | Die gebauten `.d.ts`-Exporte von `@corabase/app`, `cms`, `server-postgres`, `studio` und `ui`, abgeglichen gegen `contracts/surfaces/exports.txt`, und jeder JavaScript-Export der fünf Pakete, die das Image liefert, einschließlich der in den Typen verborgenen Namen, abgeglichen gegen `runtime-exports.txt`. Durchgesetzt wie oben. Es läuft nach dem Build und weist ein veraltetes `dist` ab |
| `pnpm test:gates` | Die eigenen Tests der Gates anhand von Fixtures — 80 Dateien, darunter `check:api-surface` und die unten beschriebene Release-Bump-Prüfung —, sodass ein Gate, das den zu schützenden Bereich nicht mehr erfasst, hier fehlschlägt. `check:api-surface` konnte während seiner gesamten bisherigen Laufzeit nicht feststellen, wenn ein Member aus `const corabase` verschwand |
| `node tooling/scripts/check-release-bump.mjs` | Dass die Bump-Stufe, unter der ein Release ausgeliefert wird, zu den Änderungen passt, die das Release an den obigen Baselines vorgenommen hat — ausgeführt von `publish.yml`, bevor das Changelog gestempelt wird |
| saas CI | Die Control Plane, gebaut gegen den `main`-Branch dieses Repositories, bei eigenen Pushes und nächtlich |

**Erstellen Sie pro Release genau einmal ein Bundle-Fixture und einen Schema-Snapshot.**
Der Wert beider Sammlungen hängt ausschließlich davon ab, wie weit die älteste
Version zurückreicht, und keine von beiden kann im Nachhinein rekonstruiert werden.

### Noch nicht durch Gates abgesichert

Die obige Tabelle zeigt, was abgesichert ist. Dies sind die Teile der Richtlinie,
die noch von keinem Gate geschützt werden – aufgeführt, damit niemand unberechtigte
Zusagen hineinliest:

- **Die Baselines der Oberflächen fixieren Namen, keine Formen.** `check:surfaces` und
  `check:surfaces:exports` schlagen fehl, wenn ein Name aus dem HTTP-Wire-Format, der
  CLI, `corabase.json`, den Umgebungsvariablen oder den Exporten der Admin-Pakete
  verschwindet. Ein geänderter Response-Body wird weiterhin nur von einer e2e-Suite
  bemerkt, die ihn zufällig ausliest, abgesehen vom Fehler-Envelope und dem
  Socket-Fehler-Frame, für die es ein JSON-Schema gibt. Auch was ein CLI-Befehl bei Erfolg
  mit `--json` ausgibt und die Spalten der `cora`-Tabellen haben keine Baseline.
- **`data:stage` und `admitScopes` von `defineFunction` sind experimentell.** Sie dienen der
  Review-Warteschlange, die noch nicht veröffentlicht ist, und können noch umbenannt werden.
- **Fixes erreichen nur das neueste Minor-Release.** Kein älteres Minor-Release
  erhält Fixes, auch keine Sicherheitsfixes. Die Deprecation-Frist ist die
  Zwei-Release-Regel in [Was 1.0 verspricht](#was-10-verspricht).
- **Ein CI-Release erfasst keinen der beiden Korpora.** Der Publish-Workflow
  zeichnet weder ein Bundle-Fixture noch einen Schema-Snapshot auf; nur das lokale
  Release-Skript versucht dies und warnt lediglich, statt abzubrechen, falls es
  nicht möglich ist. Die Versionen 0.18 bis 0.21 besitzen keinen aufgezeichneten
  Projekt-Snapshot.

## Einen Vertrag ändern

1. Entscheiden Sie, um welchen der sechs Verträge es sich handelt. Die meisten
   Änderungen betreffen keinen von ihnen – doch „keiner der sechs“ bedeutet nicht
   „unkritisch“. Das Entfernen oder Umbenennen eines Exports von `@corabase/server`
   oder eines Members davon betrifft keinen der sechs und ist die gefährlichste
   Änderung im gesamten Repository, da der Code, der dadurch bricht, bereits gebaut
   ist und nicht neu kompiliert wird. `pnpm check:api-surface` ist der Mechanismus,
   der diese Grenze absichert, und [Was 1.0 verspricht](#was-10-verspricht) sagt,
   welche Namen eingefroren sind.
2. Fügen Sie zuerst ein Fixture oder einen Snapshot für die **alte** Form hinzu
   und vergewissern Sie sich, dass der Test erfolgreich durchläuft.
3. Nehmen Sie die Änderung vor und erhöhen Sie die Konstante.
4. Bestätigen Sie, dass das alte Fixture weiterhin erfolgreich durchläuft oder
   dass es nun *mit genau der Meldung fehlschlägt, die ein Benutzer benötigt*.
   Beides sind gültige Ergebnisse; stilles Fehlverhalten ist es nicht.
5. Planen Sie bei Vertrag 3 den Rebuild jedes bereitgestellten Bundles vor dem Mergen.
6. Vertrag 6 ist die Ausnahme zu den Schritten 3 und 4: Es gibt keine Konstante,
   die erhöht werden könnte, und keine Version, anhand derer abgewiesen werden
   könnte, da eine Spalte keinen Versionsstempel trägt. Der Schritt, der sie ersetzt,
   besteht darin, zu entscheiden, die Änderung nicht vorzunehmen – siehe den
   obigen Abschnitt darüber, wie die Alternative aussieht.

## Verwandte Themen

- [Upgrading](/docs/upgrading/) — Was sich von Release zu Release tatsächlich geändert hat
- [Changelog](/docs/changelog/) — Jede Änderung, einschließlich derjenigen, die abwärtskompatibel waren
- [Runtime & Bundles](/docs/architecture/runtime-and-bundles/) — Vertrag 3 — Das Bundle-Format, gegen das ein bereitgestelltes Projekt bereits gebaut ist
