---
sourceHash: 38bd0b725e2a9dc9
title: "CLI: Migration von Supabase"
sidebar_label: Migration von Supabase
description: "cora migrate supabase macht aus einer Supabase-Datenbank oder einem Ordner supabase/migrations ein Corabase-Projekt: Tabellen, Policies, Konten, Buckets, Funktionen und Trigger, mit einem Bericht darüber, was eine Person erledigen muss."
---

## Übersicht

`cora migrate supabase` liest das Schema eines Supabase-Projekts und schreibt daraus ein
Corabase-Projekt, mit einem Bericht darüber, was umgewandelt wurde, was eine Person erledigen
muss und was nicht übernommen werden konnte.

```bash
cora migrate supabase ./supabase my-app --dry-run
```

```bash
cora migrate supabase ./supabase my-app
```

Der Befehl wandelt das Schema um. Konten, Zeilen und Dateien werden nicht kopiert; das
[Migrationsrezept](/docs/recipes/migrate-from-supabase/) behandelt sie, ebenso Edge
Functions und das Deployment.

## Die Quelle

Das erste Argument ist eines von diesen:

- **Ein Ordner `supabase` oder `supabase/migrations`.** Die Migrationen laufen in einem
  Postgres innerhalb des Prozesses des Befehls, und `config.toml` sagt, welche Schemata
  die API bereitgestellt hat und welche Buckets es gibt. `seed.sql` wird nicht gelesen. Eine
  Migration, die nicht läuft, hält den Befehl mit ihrer Datei und Zeile an, und
  es wird nichts geschrieben.
- **Ein Verbindungsstring**, als Rolle `postgres`. Verwenden Sie ihn, wenn die Datenbank
  Änderungen hat, die in keiner Migration stehen. Die Verbindung ist verschlüsselt, sofern die URL nicht
  `sslmode=disable` angibt oder diesen Rechner nennt. Supabase signiert seine Zertifikate selbst,
  daher wird eines nur mit `sslmode=verify-full&sslrootcert=<file>` geprüft.

Die Quelle wird nur gelesen. Eine Datenbank erhält eine einzige schreibgeschützte Transaktion, die
zurückgerollt wird.

Das zweite Argument ist das Verzeichnis des Projekts (standardmäßig `./corabase-app`). Für ein
neues wird zuerst ein Scaffold angelegt. In einem bestehenden Corabase-Projekt werden die neuen Dateien
hinzugefügt. Die Dateien für Konten, Storage und Ressourcen, die `cora init` geschrieben hat, werden ersetzt,
wenn niemand sie bearbeitet hat. Ist eine andere Datei bereits mit anderem Inhalt
vorhanden, nennt der Befehl sie und schreibt nichts, es sei denn, Sie übergeben `--force`,
womit Ihre Version als `<file>.before-migration` erhalten bleibt. Eine vorhandene `.env` wird
nie geändert.

## Optionen

| Option | Was sie tut |
|---|---|
| `--dry-run` | Gibt den Bericht aus und schreibt nichts |
| `--json` | Gibt den Bericht als ein JSON-Dokument aus |
| `--force` | Ersetzt Dateien, die das Projekt bereits hat, und behält von jeder eine Kopie. `backend/schema/index.ts` wird zusammengeführt, nicht ersetzt |
| `--expose-schema <name>` | Lässt Anfragen auch die Tabellen dieses Schemas erreichen, unter ihren Policies. Für mehrere wiederholen |

Der Befehl endet mit 0, wenn er das Projekt geschrieben hat (oder es mit `--dry-run` geplant hat),
auch wenn etwas für eine Person übrig bleibt. Ein Skript liest `items` in `--json` und
sucht nach einem `outcome` von `needs-a-person` oder `not-carried`. Er endet mit 1, wenn
nichts geschrieben wurde.

## Was er schreibt

| In Supabase | Im Projekt |
|---|---|
| Tabellen, Relationen, Checks, einfache Indizes | `backend/schema/<table>.ts` |
| Policies | das `rls` der Tabelle |
| `auth.users` | eine Kontentabelle: `cora.users` oder `cora.auth_users`, wenn die Quelle eine Tabelle namens `users` hat |
| Funktionen und Trigger | `backend/sql/10-functions.sql` und `20-triggers.sql` |
| Andere Indizes, `EXCLUDE`-Constraints, mehrspaltige Fremdschlüssel, Standardwerte, die eine Funktion aufrufen | `backend/sql/30-constraints.sql` |
| Das Aus- und Einschalten der übernommenen Trigger rund um das Laden der Zeilen | `scripts/before-rows.sql` und `after-rows.sql` |
| Buckets und die Policies auf `storage.objects` | `backend/resources.ts` und `backend/storage.ts` |
| Was von Hand portiert werden muss | `backend/sql/_drafts.sql`, auskommentiert |
| Der Bericht | `SUPABASE-MIGRATION.md` |

IDs bleiben `uuid`, und Konten behalten die IDs, die sie hatten. Wo eine Policy oder eine
Funktion `auth.uid()` aufruft, ruft sie stattdessen `supabase.uid()` auf: eine Funktion, die dem
Projekt gehört, in `backend/sql/00-supabase.sql`, und die für einen nicht angemeldeten Aufrufer
`NULL` zurückgibt, wie die von Supabase. Das Schema `supabase` und seine Funktionen gehören
Ihnen: Behalten Sie sie, benennen Sie sie um, oder löschen Sie sie, sobald keine Policy sie mehr verwendet.

## Zugriffsregeln

Keine Tabelle ist danach für Benutzer offener, als sie es war. Wenn der Befehl eine
Policy nicht exakt übersetzen kann, führt er sie mit ihrem SQL auf und schließt die
Tabelle (`rls: "admin-only"`): Administratoren und der eigene Code des Servers erreichen sie,
und sonst niemand, bis Sie ihre Regeln schreiben.

Eine Tabelle wird geschlossen, wenn:

- eine Policy einen Token-Claim liest, den Corabase nicht mitführt, etwa `app_metadata`;
- eine Policy eine Funktion aufruft, die zurückgehalten wird, oder eine Tabelle liest, deren Zeilen ihre
  Aufrufer nicht mehr sehen können;
- ihre Privilegien Spalte für Spalte vergeben sind;
- Row-Level Security ausgeschaltet war oder eingeschaltet ohne Policy;
- ihr Schema nicht von der API bereitgestellt wurde und `--expose-schema` es nicht nennt.

Wenn ein Trigger, der eine Tabelle schützt, nicht übernommen wird, fehlen die Operationen, die er
geschützt hat, in den Regeln der Tabelle.

Administratoren sind neu: Die Rolle `admin` von Corabase liest und schreibt jede Tabelle,
auch die geschlossenen. Kein importiertes Konto erhält diese Rolle.

Eine Policy, die `auth.email()` verwendet, lässt einen Aufrufer erst zu, wenn seine Adresse
verifiziert ist, und niemals einen Gast: Jeder kann sich mit einer Adresse registrieren, die ihm
nicht gehört. Ein importiertes Konto behält den Zustand, den es hatte.

Wenn die Quelle nicht sagt, welche Schemata ihre API bereitgestellt hat, nimmt der Befehl
`public` an, und der Bericht sagt das.

## Was eine Person erledigen muss

- **Funktionen**, die Supabase-eigene Schemata verwenden (`auth.users`, `net`, `vault`),
  die Datenbankrolle mit `current_user` prüfen oder andere Token-Claims lesen.
- **Trigger auf `auth.users`**, etwa der, der ein Profil anlegt. Schalten Sie ihn ein,
  nachdem die Konten importiert sind, oder schreiben Sie ihn als
  [Auth-Hook](/docs/backend/hooks/).
- **Funktionen, die die App mit `supabase.rpc()` aufgerufen hat**. Deklarieren Sie jede mit
  [`defineRpc`](/docs/backend/rpc/).
- **Views, geplante Jobs und Edge Functions.** Sie werden aufgelistet, nicht umgewandelt.
- **Storage-Policies**, die mehr prüfen als den Bucket und einen nach dem Aufrufer benannten
  Ordner. Was sie erlaubt haben, ist nur noch Administratoren möglich.
- **Private Buckets mit Dateien unter `public/`.** Corabase liefert einen Schlüssel, der
  mit `public/` beginnt, an jeden aus, in jedem Bucket. Verschieben Sie diese Dateien, bevor Sie
  sie kopieren. Der Bericht zählt sie, wenn er eine laufende Datenbank liest.
- **Konten, die gesperrt oder gelöscht sind, Gäste sind oder keine E-Mail haben.** Die Schritte des
  Berichts übernehmen sie abgeschaltet, sodass sich die Zeilen laden lassen, die auf sie verweisen. Eines
  ohne E-Mail erhält eine Platzhalteradresse. `cora users update <id> --enable`
  schaltet eines ein.
- **Zweite Faktoren**, die nicht importiert werden: Ein solches Konto meldet sich ohne
  einen an, bis sein Besitzer ihn neu einrichtet.
- **Tabellen, zu denen Personen hinzufügen, die sie aber nicht lesen dürfen**, etwa ein Kontaktformular, brauchen eine
  Option in Ihrer App. Fügen Sie die Zeile mit `returning: false` hinzu
  ([`Prefer: return=minimal`](/docs/backend/writes/#tables-a-caller-may-add-to-and-not-read)
  über REST). Wird die neue Zeile angefordert, lehnt die API den Insert ab, weil der
  Aufrufer sie nicht lesen darf. In Supabase ist das `.insert()` ohne `.select()`.
- **Größen- und Dateityp-Limits von Buckets** und Fremdschlüssel, die deferrable sind.

Werte, die wie Zugangsdaten aussehen, werden aus jeder Datei und aus dem
Bericht entfernt: bekannte Schlüsselformate und das, was auf einen Header, eine Variable oder einen URL-Parameter
folgt, der danach benannt ist (`Authorization`, `apikey`, `…_token`, `…_secret`). Zugangsdaten,
die wie ein gewöhnliches Wort aussehen, können dem entgehen; lesen Sie den Bericht also, bevor Sie
ihn weitergeben.

Als nicht übernommen aufgeführt werden: Tabellen ohne Primärschlüssel, Partitionen, eine Tabelle
namens `index`, die zweite von zwei Tabellen, deren Namen sich nur durch das Schema oder die
Groß- und Kleinschreibung unterscheiden, und Policies auf `realtime.messages`.

## Danach

Lesen Sie „Needs a person“ im Bericht, installieren Sie die Abhängigkeiten, und führen Sie den Push in eine
neue Datenbank aus:

```bash
cora db push
```

Verwenden Sie beim ersten Mal `cora db push`, nicht `cora db generate` und `cora db migrate`.
Eine Migration führt `backend/sql` nicht aus, und Policies können Funktionen daraus aufrufen.

Folgen Sie dann „Next steps“ im Bericht. Dort stehen die Befehle für die Konten und
die Zeilen, mit jedem Schema, das Tabellen hat. Die Zeilen werden in einer Transaktion geladen,
während die übernommenen Trigger ausgeschaltet sind. Die Befehle funktionieren auch mit der verwalteten
Entwicklungsdatenbank, und `cora db url` gibt die Adresse aus, die sie brauchen.

Richten Sie `DATABASE_URL` niemals auf die Supabase-Datenbank: Ein Push ändert die Datenbank,
die er erhält.

## Nächste Schritte

- **[Migration von Supabase](/docs/recipes/migrate-from-supabase/)**: Konten, Zeilen und Dateien kopieren (ab Schritt 4), Edge Functions portieren, deployen
- **[Row-Level Security](/docs/collections/security-rules/)**: die Regeln einer Tabelle schreiben, die die Migration geschlossen hat
- **[Remote Procedures](/docs/backend/rpc/)**: eine übernommene SQL-Funktion aus der App aufrufen
