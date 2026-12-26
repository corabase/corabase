---
sourceHash: 3755a6df7682eba2
slug: de/docs/compatibility-contracts
title: Versionierte Verträge
description: Die sechs versionierten Verträge zwischen einem Corabase-Projekt, seinem Bundle, der Runtime und seiner Datenbank – was jede Nummer bedeutet, wie eine Abweichung fehlschlägt und wann sie erhöht wird.
---

Die sechs Verträge aus [Kompatibilität](/docs/compatibility/#the-versioned-contracts), einer nach
dem anderen: was jede Nummer bedeutet, was geschieht, wenn zwei Seiten nicht übereinstimmen, und
wann sie erhöht wird.

## 1 — `corabase` in `corabase.json`

Ein SemVer-Bereich, ähnlich zu lesen wie `engines` in einer `package.json`: welche
Runtime-Versionen dieses Projekt akzeptiert. Er heißt bewusst `corabase` und nicht
`runtime`, da `runtime` bei einer App bereits angibt, *wer den Prozess besitzt*
(`managed` | `custom`). Ein Manifest
aus der Zeit vor der Umbenennung in Corabase schreibt `rebase`; das wird weiterhin gelesen.

## 2 — `BUNDLE_FORMAT_VERSION` (aktuell 3)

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

## 3 — `RUNTIME_CONTRACT_VERSION` (aktuell 1)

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

## 4 — `AUTH_SCHEMA_VERSION` (aktuell 3)

Wird in `cora.schema_meta` eingetragen und beim Booten verglichen. Eine Runtime **verweigert den Start** gegen eine Datenbank, die von einer neueren Framework-Version migriert wurde, anstatt auf einer Datenstruktur zu operieren, die sie nicht versteht – bei einem Rolling Deploy ist das der Unterschied zwischen der Hälfte der Flotte, die Fehler ausgibt, und der Hälfte der Flotte, die Daten korrumpiert. Eine Runtime, die bereits läuft, wenn eine neuere die Datenbank migriert, arbeitet weiter: `/health` bleibt bei 200 und meldet `notices: ["auth_schema_newer"]`. Zwei weitere Hinweise benennen den Zustand der Datenbank selbst: `database_read_only` und `database_disk_full`.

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

## 5 — `manifest.schemaVersion`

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
interpretiert und nicht als ein Feld, auf dessen Existenz Ihre eigenen Typen
bestehen. Ein erfolgreicher Request erfährt davon nichts.
`CLIENT_SCHEMA_STALE` erhält ein SDK ab 0.43; ein älterer Aufrufer liest dieselbe Ursache als `SCHEMA_DRIFT`, wie bisher (siehe unten).

Dies gilt **ausschließlich für Tabellen** – deren kompilierte Deskriptoren, in
denen ein Hook lediglich als Presence-Flag enthalten ist. Der Code eines Hooks
oder die Bearbeitung einer Funktion ändert den Vertrag des Clients nicht und darf
nicht jedes generierte SDK entwerten. Da 0.31 den Hash von Collections auf
Deskriptoren umgestellt hat, meldet jede mit `v1:` gestempelte Datenbank die
Änderung genau einmal bei der Neu-Stempelung (Boot des Schema-Owners oder
`cora db push`), und jedes generierte SDK gilt einmalig als veraltet.

### Wer aufruft

Drei weitere Identifikationssignale, von denen keines für sich genommen den Zugriff
beschränkt:

- **`GET /api/meta/schema-version`** ist unauthentifiziert und antwortet mit der
  `schemaVersion` des Projekts *und* seiner `runtime` (`version` und `contract`).
  Ein CI-Job, der sein generiertes SDK mit einem Live-Projekt vergleicht, benötigt
  keine Zugangsdaten, ebenso wenig wie ein Client, der wissen möchte, mit welcher
  Runtime er kommuniziert.
- **`x-corabase-client: js/<version>`** wird bei jedem Request mitgesendet, den
  `@corabase/client` sendet, und als `client` im `AUTHENTICATE`-Frame des
  Realtime-Sockets. Der Server lehnt deswegen nichts ab. So kann ein
  Server erkennen, welche SDKs ihn noch aufrufen, bevor sich eine Wire-Form ändert;
  ein Request ohne diesen Header stammt von einem SDK, das älter als 0.43 ist, oder
  von etwas anderem.

  Er entscheidet auch, welche Form eine Antwort hat, wo sich eine Form für 1.0 geändert hat. Ein deploytes Frontend behält das SDK, mit dem es gebaut wurde, während die Runtime darunter aktualisiert wird; ein Server antwortet mit einer geänderten Form daher nur einem SDK, das sie liest: `js/<version>` ab `0.43.0-0` (`NEW_WIRE_SHAPES_SINCE` in `@corabase/server`; jede 0.43-Vorabversion und jeder 1.0-Release-Candidate zählt). Alle anderen, auch ein Aufrufer ohne Header, erhalten während der gesamten 1.x-Reihe die Antworten wie vor 0.43. Was das umfasst:

  | | Ein SDK ab 0.43 | Alle anderen |
  | --- | --- | --- |
  | Datenbank hinter dem Code (`42P01`, `42703`) | `DATABASE_SCHEMA_STALE` | `SCHEMA_DRIFT` |
  | Ein veralteter `x-corabase-schema`, als `cause.code` | `CLIENT_SCHEMA_STALE` | `SCHEMA_DRIFT` |
  | `GET /api/storage/list` | `{ data: { prefixes, items }, meta: { limit, hasMore, nextCursor? } }` | `{ data: { prefixes, items, nextPageToken? } }` |
  | `GET /api/storage/metadata/`, das kein Objekt nennt | `404`-Envelope, `NOT_FOUND` | `404 { data: null, fileNotFound: true }` |
  | `DELETE /api/storage/file/`, das keine Datei nennt | `400`-Envelope, `BAD_REQUEST` | `200 { message: "No file to delete" }` |
  | Socket-Frame `error` | `payload.error` ist `{ message, code }`; Routing-Felder nur oben | `payload.error` ohne Code ein bloßer String, wiederholt als `error` oben; `channel` auch in `payload` |
  | Socket-Frame `ERROR` zu einem Kanal | `channel` nur oben | `channel` oben und in `payload` |

  Der Socket entscheidet nach dem `client` des `AUTHENTICATE`-Frames; ein Socket ohne Anmeldung erhält die Antworten wie vor 0.43. Bei den Namen in Anfragen gibt es keine solche Unterscheidung: Ein Server liest die 1.0-Schreibweise und die vorherige (`limit` und `maxResults`, `after` und `pageToken` bei einer Storage-Auflistung; `vectorSearch` und `vector_search`, `vectorDistance` und `vector_distance`, `vectorThreshold` und `vector_threshold`, `onConflict` und `on_conflict` bei der Daten-API). Envelope und Socket-Fehlerframe sind als JSON Schemas veröffentlicht: `https://corabase.dev/schemas/error-envelope.json` und `https://corabase.dev/schemas/socket-error-frame.json`.
- **`User-Agent: corabase-cli/<version>`** wird bei jedem `cora cloud`-Request
  mitgesendet. Das Wire-Format der Control Plane entwickelt sich schneller als das,
  was auf npm veröffentlicht wird. Sie muss daher in der Lage sein, einem alten
  Client mit `CLI_TOO_OLD` und der Mindestversion zu antworten – was sie nur für
  Aufrufer tun kann, die sich zu erkennen geben.

## 6 — Abgeleitete Datenbank-Bezeichner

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
Regel auf diese Weise kollidieren, werden sie mit dem Suffix voran abgeleitet, als
`<head>_<hash8>_<op>`. Jeder Name, der heute funktioniert, behält seine
Schreibweise. Beim nächsten Boot oder Push wird die eine abgeschnittene Policy
entfernt und eine Policy für jede Operation angelegt.

Zwei Namen dieser Art stehen in jeder Datenbank mit Suchspalten: `rebase_search_text` und `rebase_search_unaccent`, Funktionen in `public`, die die Ausdrücke der Spalten selbst aufrufen. Sie behalten diese Namen.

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
Runtime *dieselben* Namen ableiten – was einen zweiten Vertrag darstellt, der im
ersten verborgen liegt: Beide kompilieren dieselben Tabellen über unterschiedlichen
Code, und ein Projekt, das einmal per Push übertragen und später gebootet wird, darf
nicht am Ende zwei verschiedene Schemata aufweisen.

## Verwandte Themen

- [Kompatibilität](/docs/compatibility/) — was 1.0 verspricht und was nicht eingefroren ist
- [Kompatibilitäts-Gates](/docs/compatibility-gates/) — die Tests, die diese Verträge absichern
- [Runtime & Bundles](/docs/architecture/runtime-and-bundles/) — wie ein Bundle und eine Runtime zusammenkommen
