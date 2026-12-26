---
sourceHash: a16e97961a03359f
slug: de/docs/cli/migrations
title: "Migrationen"
sidebar_label: "Migrationen"
description: "Eine Schemaänderung in eine SQL-Datei schreiben, prüfen und in der Produktion anwenden: cora db generate, cora db migrate, die Baseline für eine Datenbank, die Corabase schon eingerichtet hat, und eine Spalte umbenennen, ohne ihre Daten zu verlieren."
---

In der Produktion ist eine Änderung an einer Tabelle am besten eine SQL-Datei, die jemand gelesen hat.
Diese Seite enthält die Befehle, die solche Dateien schreiben und anwenden. Die anderen Wege, auf denen
eine Änderung PostgreSQL erreicht, stehen unter [Schemagenerierung](/docs/cli/schema/#which-one-do-i-use).

## `cora db generate`

SQL-Migrationsdateien aus Schemaänderungen generieren:

```bash
cora db generate
```

**Was der Befehl tut:**
- Vergleicht das Drizzle-Schema mit dem Zustand, den die Migrationen in `drizzle/migrations/` aufbauen, nicht mit Ihrer Datenbank
- Erzeugt SQL-Migrationsdateien mit Zeitstempel in `backend/drizzle/migrations/`
- Dateien können überprüft, bearbeitet und in die Versionskontrolle eingecheckt werden
- Benennt jede Anweisung in der neuen Migration, die Daten zerstört, anhand derselben Prüfung, die `db push`
  vor dem Anwenden ausführt: eine gelöschte Tabelle, Spalte, ein gelöschtes Schema, ein gelöschter View oder Typ, ein
  `TRUNCATE`, eine Spaltentypänderung, die Werte verlieren kann, eine Primärschlüsseländerung
  oder das Löschen eines CHECK- oder EXCLUDE-Constraints, das in der Datenbank vorhanden ist. Die
  Datei wird dennoch geschrieben und mit 0 beendet; der Befehl warnt also und bricht nicht ab.
- Endet mit Hinweisen zu den nächsten Schritten: `cora db migrate`, und bei der ersten Migration eines
  Projekts das `--baseline <version>`, das eine durch Boot bereits eingerichtete Datenbank stattdessen benötigt.
  Eine spätere Migration erhält keine Baseline-Zeile, da eine gebaselinte destruktive Migration ihr
  `DROP` überspringen würde; ein Durchlauf, der keine Migration schreibt, gibt nur dies aus.
- Schreibt zwei Dateien, wenn Sie einem Enum ein Label hinzufügen und es in derselben Änderung verwenden:
  `<version>_<name>_enum_labels.sql`, dann den Rest. PostgreSQL lehnt ein Label in der Transaktion ab,
  die es hinzufügt. Behalten Sie beide, in dieser Reihenfolge.

**Ein CHECK, das eine Ihrer Migrationen hinzugefügt hat, wird von der nächsten wieder gelöscht.** `db generate`
vergleicht Ihre Migrationsdateien, nicht die Datenbank, und Atlas hat keine Möglichkeit, ein Objekt von diesem
Vergleich auszunehmen. Ein CHECK- oder EXCLUDE-Constraint, das Sie manuell in eine Migration geschrieben haben
und das keine Tabelle deklarieren kann, taucht daher in der nächsten geschriebenen Migration als
`ALTER TABLE … DROP CONSTRAINT …` auf, zusammengefasst in derselben Anweisung wie die tatsächliche Änderung.
Der obige Bericht weist auf dieses Löschen hin, wenn die Datenbank das Constraint bereits enthält; er entfernt
es jedoch nicht aus der Datei. Löschen Sie die Klausel vor `cora db migrate`, oder lassen Sie
`cora db migrate --refuse-destructive` daran stoppen. `db push` liest die Datenbank und behält das Constraint bei.

Die generierten Migrationen sind reine SQL-Dateien — Sie können sie vor dem Anwenden prüfen und anpassen.
Bringen Sie nach einer Bearbeitung die Prüfsumme in `atlas.sum` auf den aktuellen Stand. Sonst stoppt `cora db migrate`, meldet, dass die Datei nach ihrer Generierung geändert wurde, und gibt diesen Befehl aus. Führen Sie ihn nur aus, wenn noch keine Datenbank die Datei ausgeführt hat. Hat das schon eine getan, stellen Sie die Datei wieder her und schreiben Sie die Änderung als neue Migration.

```bash
cd backend
pnpm exec atlas migrate hash --dir file://drizzle/migrations
```

## `cora db migrate`

Alle ausstehenden Migrationen ausführen:

```bash
cora db migrate
```

**Was der Befehl tut:**
- Durchsucht `drizzle/migrations/` nach nicht angewendeten Migrationen
- Wendet sie der Reihe nach auf die Datenbank an
- Verfolgt nach, welche Migrationen bereits angewendet wurden
- Versieht die Row-Level-Security-Policies mit einem Stempel, wie es `db push` und der Server-Boot tun,
  sodass der erste Start nach einer Migration sie unberührt lässt, anstatt jede einzelne neu zu erstellen.
  Eine Migration wurde auf Basis der Tabellen zum damaligen Zeitpunkt geschrieben; eine Policy wird
  daher nur dann gestempelt, wenn sie exakt dem entspricht, was ihre Regel heute erzeugt: Migrate
  erstellt sie testweise unter einem anderen Namen in einer Transaktion, die zurückgerollt wird, und vergleicht das
  von Postgres Gespeicherte, genau wie `db push --dry-run`. Eine abweichende Policy erhält keinen Stempel,
  und der nächste Boot wendet ihre Tabelle erneut an
- Nennt jede Migration, die er nicht ausgeführt hat, weil sie älter ist als die erste, die diese Datenbank
  ausgeführt hat. Eine solche Datei wird hier nie ausgeführt. Benennen Sie sie so um, dass ihre Version
  zuletzt kommt, führen Sie `atlas migrate hash` wie oben aus und migrieren Sie erneut

`--refuse-destructive`
sorgt stattdessen für eine Verweigerung. Es führt die ausstehenden Migrationen zuerst als Probelauf aus.
Zerstört eine Anweisung Daten (nach denselben Kriterien, die `db push` und `db generate` anwenden),
listet es diese Anweisungen auf und beendet mit Exit-Code 1. Es wird nichts angewendet, nicht einmal die Dateien
vor dieser Anweisung. Ohne das Flag verhält sich `db migrate` wie gewohnt und wendet jede ausstehende Datei an:

```bash
cora db migrate --refuse-destructive
```

Eine Migration, die eine Suchspalte neu aufbaut, löscht diese zuerst, weshalb dieses Flag auch
diese Migration verweigert. Lesen Sie die ausgegebene Liste und führen Sie dann `cora db migrate`
ohne das Flag aus, um sie anzuwenden.

### Erstellen einer Baseline für eine Datenbank, die Corabase bereits gebootet hat

Jeder Corabase-Boot stellt das Schema sicher (`ensure`), und `cora db push` wendet es direkt an. Eine Datenbank, auf der jemals eines von beiden ausgeführt wurde, enthält daher bereits die Tabellen und Typen, die die erste Migration erstellen würde. Auf einer solchen Datenbank ohne Migrationshistorie führt `cora db migrate` nichts aus: Es nennt die bereits vorhandenen Tabellen und den auszuführenden Befehl mit bereits eingesetzter Version. Das ist die Version vor der ersten Migration nach der anfänglichen, die etwas löscht, umbenennt, einen Typ ändert oder Zeilen schreibt, weil ein Boot das nie tut, oder die neueste, wenn keine Migration das tut. Es zeichnet die Baseline nicht selbstständig auf.

Mit der Migration ist alles in Ordnung — die Datenbank wurde lediglich auf anderem Wege bereitgestellt. Erfassen Sie einmalig den aktuellen Stand; derselbe Befehl führt die nachfolgenden Migrationen aus, und jedes spätere `cora db migrate` verhält sich ganz gewöhnlich:

```bash
cora db migrate --baseline 20260906101530
```

Die Version ist das numerische Präfix der Migrationsdatei, die den Zustand beschreibt, der sich *jetzt* in der Datenbank befindet. Diese Migration und alle vorherigen werden als angewendet markiert; alles danach wird ausgeführt. Boot löscht nie, benennt nie um und schreibt nie Zeilen, eine Migration, die das tut, muss also laufen: Setzen Sie die Baseline auf die Version davor, es sei denn, diese Datenbank hat die Änderung bereits, durch `cora db push` oder weil sie erst danach eingerichtet wurde. Bei einer Datenbank, gegen die noch nie gebootet wurde, ist keine Baseline erforderlich — migrieren Sie direkt.

Dasselbe geschieht später im regulären Workflow: Wenn Sie eine Tabelle bearbeiten, während `cora dev` läuft, fügt Boot die Spalte hinzu, bevor `cora db generate` die Migration schreibt, die sie hinzufügt. Dadurch bricht `cora db migrate` mit `column … already exists (42701)` ab. Setzen Sie für diese Migration auf dieselbe Weise eine Baseline. `--baseline` funktioniert auch auf einer Datenbank, die bereits Migrationen aufzeichnet: Es markiert alles bis zu dieser Version mit `atlas migrate set` als angewendet und gibt dies aus, bzw. meldet, dass nichts aufzuzeichnen ist, wenn die Historie diese Version bereits erreicht hat. Eine Version, die in keiner Datei in `drizzle/migrations` vorkommt, wird abgelehnt, bevor etwas ausgeführt wird, unter Nennung der vorhandenen Versionen.

## Eine Spalte umbenennen und ihre Daten behalten

`cora db push` und `cora db generate` vergleichen Namen. Eine umbenannte Spalte ist für sie eine gelöschte
und eine neue, und die Werte gehen mit der alten verloren. Es gibt drei Wege, sie zu behalten.

**Lassen Sie den Namen in der Datenbank.** Geben Sie der Spalte ihren neuen Schlüssel und behalten Sie den
alten Namen im Builder. In der Datenbank ändert sich nichts, deshalb ist das bei laufenden Servern sicher:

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

**Mit `cora db push` benennen Sie sie zuerst in der Datenbank um** und danach in der Tabelle:

```sql
ALTER TABLE posts RENAME COLUMN title TO headline;
```

Tun Sie das, bevor Sie die Tabellendatei speichern, denn `cora dev` fügt die neue Spalte hinzu, sobald es
eine liest. Der folgende Push schreibt die Indizes und Policies der Spalte neu und löscht keine Daten. Ist
die neue Spalte schon da, kopieren Sie die Werte und lassen Sie dann den Push die alte Spalte löschen:

```sql
UPDATE posts SET headline = title;
```

```bash
cora db push --allow-destructive
```

**Mit Migrationen bearbeiten Sie die Datei.** `cora db generate` schreibt dies und warnt, dass es Daten zerstört:

```sql
ALTER TABLE "public"."posts" DROP COLUMN "title", ADD COLUMN "headline" text NOT NULL;
```

Ersetzen Sie diese Anweisung und lassen Sie den Rest der Datei, wie er ist:

```sql
ALTER TABLE "public"."posts" RENAME COLUMN "title" TO "headline";
```

Hat die Anweisung weitere Klauseln, behalten Sie sie in einer eigenen Anweisung. Aktualisieren Sie dann die
Prüfsumme [wie oben](#cora-db-generate) und führen Sie `cora db migrate` aus, bevor Sie den neuen Server
deployen. Ein Server, der vorher startet, fügt die neue Spalte hinzu, und das Umbenennen stoppt dann mit
`already exists`. Ein Index der alten Spalte bleibt bis zu Ihrer nächsten Migration, die ihn löscht.

Sobald die Spalte in der Datenbank umbenannt ist, scheitert ein Server mit dem alten Code an dieser Tabelle,
bis der neue übernimmt. Wählen Sie eine ruhige Stunde oder den ersten Weg.

## Produktions-Workflow

Der sichere, überprüfbare Workflow für die Produktion:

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

## Nächste Schritte

- **[Schemagenerierung](/docs/cli/schema)** — Das Drizzle-Schema, `cora db push` und die `cora schema`-Befehle
- **[Datenbankbefehle](/docs/cli/database)** — Backups, Branches und der Umzug einer Datenbank
