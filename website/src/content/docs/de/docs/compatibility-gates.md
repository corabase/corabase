---
sourceHash: eddafdad8be403f3
slug: de/docs/compatibility-gates
title: Kompatibilitäts-Gates
description: Die Tests, die absichern, was Corabase über Versionen hinweg verspricht, was noch kein Test absichert, und die Schritte zum Ändern eines versionierten Vertrags.
---

Die Tests, die absichern, was [Kompatibilität](/docs/compatibility/) verspricht, und die Schritte zum
Ändern eines Vertrags. Diese Seite richtet sich an alle, die an Corabase selbst arbeiten.

Keines der Versprechen in [Kompatibilität](/docs/compatibility/) ist bloße Konvention – hinter jedem steht ein Test, der fehlschlägt, sobald es verletzt wird:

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
| `pnpm check:surfaces` | Eine Baseline pro öffentlicher Oberfläche in `contracts/surfaces/`: `http.txt` (Routen, Query-Namen, Fehlercodes), `wire.txt` (Header, Cookies, Socket-Frames, Webhook-Zustellungen, Rollen, die `cora.*`-SQL-Funktionen, API-Key-Präfixe), `cli.txt` (Befehle und Flags), `config.txt` (Schlüssel von `corabase.json`), `env.txt` (Umgebungsvariablen), `sdk.txt` (der Client: jedes Member, das von dem aus erreichbar ist, was `@corabase/client` exportiert, in beliebiger Tiefe, mit seinen Parametern, Optionen und Antworten), `authoring.txt` (dasselbe für Backend-Code: `corabase`, was einer Funktion, einem Hook, einem Cron und einem Job übergeben wird, die Schema-Builder) und `deprecated.txt` (Aliase, die Editoren nicht sehen können), die leer bleiben muss und fehlschlägt, wenn sie es nicht ist. Bei den übrigen schlägt eine Entfernung fehl, lokal und in der CI, bis sie bewusst übernommen wird; eine Ergänzung wird in die Datei geschrieben und in der CI als Warnung gemeldet. Siehe [Noch nicht durch Gates abgesichert](#noch-nicht-durch-gates-abgesichert) |
| `pnpm check:surfaces:exports` | Die gebauten `.d.ts`-Exporte von `@corabase/app`, `cms`, `server-postgres`, `studio` und `ui`, abgeglichen gegen `contracts/surfaces/exports.txt`, und jeder JavaScript-Export der fünf Pakete, die das Image liefert, einschließlich der in den Typen verborgenen Namen, abgeglichen gegen `runtime-exports.txt`. Durchgesetzt wie oben. Es läuft nach dem Build und weist ein veraltetes `dist` ab |
| `pnpm check:surfaces:recorded` | Die Form dessen, was ein laufender Server antwortet, aufgezeichnet auf PGlite: `responses.txt` (Schlüssel und JSON-Typen der HTTP-Antworten und Socket-Frames, für ein SDK unter 0.43 und eines ab 0.43), `cli-json.txt` (was ein Befehl bei Erfolg unter `--json` ausgibt) und `cora-tables.txt` (die Tabellen und Spalten des Schemas `cora`, festgehalten, weil ein älterer Server auf derselben Datenbank laufen kann). Ein Schlüssel, der verschwindet oder den Typ wechselt, schlägt fehl; ein neuer besteht, bis er aufgezeichnet wird. `pnpm test` führt dieselben drei Tests aus. Siehe [Noch nicht durch Gates abgesichert](#noch-nicht-durch-gates-abgesichert) |
| `pnpm test:gates` | Die eigenen Tests der Gates anhand von Fixtures — 84 Dateien, darunter `check:api-surface` und die unten beschriebene Release-Bump-Prüfung —, sodass ein Gate, das den zu schützenden Bereich nicht mehr erfasst, hier fehlschlägt. Einer davon, `compatibility.test.mjs`, vergleicht die Tabellen von [Kompatibilität](/docs/compatibility/) mit den obigen Baselines. `check:api-surface` konnte während seiner gesamten bisherigen Laufzeit nicht feststellen, wenn ein Member aus `const corabase` verschwand |
| `node tooling/scripts/check-release-bump.mjs` | Dass die Bump-Stufe, unter der ein Release ausgeliefert wird, zu den Änderungen passt, die das Release an den obigen Baselines vorgenommen hat — ausgeführt von `publish.yml`, bevor das Changelog gestempelt wird |
| saas CI | Die Control Plane, gebaut gegen den `main`-Branch dieses Repositories, bei eigenen Pushes und nächtlich |

**Erstellen Sie pro Release genau einmal ein Bundle-Fixture und einen Schema-Snapshot.**
Der Wert beider Sammlungen hängt ausschließlich davon ab, wie weit die älteste
Version zurückreicht, und keine von beiden kann im Nachhinein rekonstruiert werden.

## Noch nicht durch Gates abgesichert

Die obige Tabelle zeigt, was abgesichert ist. Dies sind die Teile der Richtlinie,
die noch von keinem Gate geschützt werden – aufgeführt, damit niemand unberechtigte
Zusagen hineinliest:

- **Die aufgezeichneten Formen enden dort, wo die Aufzeichnung endet.**
  `check:surfaces:recorded` vergleicht die Antworten eines festen Szenarios; ein Schlüssel,
  der nur in einem Fall erscheint, den das Szenario nicht erreicht, wird von nichts gehalten.
  `/mcp`, der Ablauf `/api/oauth`, fortsetzbare Uploads, die Anmeldung über einen Anbieter
  und `/metrics` sind nicht enthalten, ebenso wenig der größte Teil von `/api/admin`.
  `cli-json.txt` listet die Befehle auf, die es nicht aufzeichnet, darunter die meisten von `cora cloud`.
- **Die Bump-Stufe eines Releases liest weder `sdk.txt` noch `authoring.txt`.** Eine Zeile
  dort ist eine ganze Signatur, sodass ein neues optionales Argument sie genauso ändert wie ein
  Bruch. Wer eine geänderte Zeile übernimmt, entscheidet, was davon vorliegt, und schreibt den
  `### Breaking`-Eintrag, wenn es ein Bruch ist.
- **`data:stage` und `admitScopes` von `defineFunction` sind experimentell.** Sie dienen der
  Review-Warteschlange, die noch nicht veröffentlicht ist, und können noch umbenannt werden.
- **Fixes erreichen nur das neueste Minor-Release.** Kein älteres Minor-Release
  erhält Fixes, auch keine Sicherheitsfixes. Die Deprecation-Frist ist die
  Zwei-Release-Regel in [Was 1.0 verspricht](/docs/compatibility/#what-10-promises).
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
   der diese Grenze absichert, und [Was 1.0 verspricht](/docs/compatibility/#what-10-promises) sagt,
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
   besteht darin, zu entscheiden, die Änderung nicht vorzunehmen – wie die
   Alternative aussieht, steht unter [6 — Abgeleitete Datenbank-Bezeichner](/docs/compatibility-contracts/#6--derived-database-identifiers).
