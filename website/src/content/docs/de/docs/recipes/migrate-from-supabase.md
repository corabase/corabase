---
sourceHash: 94fb8f0ba2c83e14
title: "Rezept: Migration von Supabase"
sidebar_label: Migration von Supabase
description: "Ein Supabase-Projekt zu Corabase migrieren: das Schema mit einem Befehl umwandeln, Konten, Zeilen und Dateien unter Beibehaltung der Benutzer-IDs kopieren, Edge Functions portieren und deployen – alles über das CLI."
---

## Übersicht

Hierbei wird ein Supabase-Projekt (Tabellen, Row-Level Security, SQL-Funktionen und
-Trigger, Benutzer, Storage-Buckets, Edge Functions) in ein Corabase-Projekt migriert,
zuerst lokal und anschließend auf [Corabase Cloud](/docs/deployment/cloud/). Um die
Supabase-Datenbank weiter zu verwenden, anstatt sie zu verlassen, siehe
[Supabase](/docs/deployment/existing-database/#supabase) auf der Seite für bestehende
Datenbanken.

## 1. Schema umwandeln

`cora migrate supabase` liest Ihren `supabase`-Ordner und schreibt ein neues
Corabase-Projekt nach `my-app`:

```bash
cora migrate supabase ./supabase my-app --dry-run   # the report only
cora migrate supabase ./supabase my-app
```

Hat die Datenbank Änderungen, die in keiner Migration stehen, geben Sie statt des
Ordners ihren Verbindungsstring an (Supabase-Dashboard: Connect → Direct connection,
als Rolle `postgres`). Die Quelle wird in beiden Fällen nur gelesen. Die
[Seite des Befehls](/docs/cli/migrate-supabase/) führt auf, was er wie umwandelt.

IDs bleiben `uuid`, und Konten behalten ihre. Keine Tabelle ist danach offener als
zuvor: Eine Tabelle, deren Policy sich nicht genau übersetzen ließ, ist für alle außer
Administratoren geschlossen.

## 2. Bericht lesen

`my-app/SUPABASE-MIGRATION.md` führt unter „Needs a person“ auf, was geschlossen oder
abgeschaltet ist, bis Sie entscheiden: Schreiben Sie die Regeln, die diese Tabellen haben sollen, und
portieren Sie die Funktionen, die Supabases eigene Schemas oder `pg_net` verwendet haben (dafür eignet sich
eine [benutzerdefinierte Funktion](/docs/backend/custom-functions/) besser).

Der Abschnitt „Next steps“ enthält die Befehle der Schritte 3 und 4 mit Ihren eigenen
Schemas und Triggern. Wo sie von dieser Seite abweichen, führen Sie die des Berichts aus.

## 3. Neue Datenbank anlegen

```bash
cd my-app
pnpm install
cora db push
```

Ohne `DATABASE_URL` nutzt der Befehl die eigene Entwicklungsdatenbank des Projekts. Setzen
Sie die Variable auf eine neue, leere Datenbank, wenn Sie dorthin umziehen, und nie auf die
von Supabase: Ein Push verändert die Datenbank, die er bekommt.

Der Push erstellt die Tabellen, führt die SQL-Dateien in `backend/sql` aus und erstellt dann
die Policies. Verwenden Sie ihn beim ersten Mal, nicht `cora db generate` und
`cora db migrate`: Eine Migration führt `backend/sql` nicht aus.

Eine Funktion, die der Browser mit `supabase.rpc('fn')` aufgerufen hat, wird mit
[`defineRpc`](/docs/backend/rpc/) neben den Tabellen deklariert. Sie wird dann unter
`POST /api/rpc/<name>` bereitgestellt und unter Row-Level Security als Aufrufer ausgeführt, sodass sich eine
`SECURITY DEFINER`-Funktion wie auf Supabase verhält:

```ts
// backend/schema/rpc.ts, exported from backend/schema/index.ts
import { defineRpc, json } from "@corabase/server/schema";

export const getPublicProposal = defineRpc("get_public_proposal", {
    access: "public",                         // supabase's anon key; "authenticated" for signed-in only
    args: { token: json.string().required() } // validated before the function runs
});
```

```ts
// in the browser: supabase.rpc("get_public_proposal", { token })
const proposal = await corabase.rpc("get_public_proposal", { token });
```

Nur deklarierte Funktionen können aufgerufen werden, und jede `public`-Funktion ist ratenbegrenzt.
Eine Funktion, die Schreibvorgänge durchführt, erfordert `write: true`.

## 4. Daten unter Beibehaltung der Benutzer-IDs kopieren

Behalten Sie die Supabase-Benutzer-IDs bei, damit jede `owner_id` weiterhin auf ihren Benutzer verweist:
Importieren Sie zuerst die Benutzer mit ihren IDs und anschließend die Anwendungstabellen.
`cora users import` erstellt die Konten unter ihren bisherigen IDs, übernimmt mit der Option `--password-hashes bcrypt` die
Supabase-Passwort-Hashes, versendet keine E-Mails und überspringt Konten, deren ID oder E-Mail-Adresse bereits vorhanden ist,
sodass der Befehl wiederholt ausgeführt werden kann. Er erreicht Corabase Cloud wie jeder andere `cora users`-Befehl
(`--project <slug>` oder `--cloud` in einem verknüpften Verzeichnis).

```bash
SUPABASE_DB_URL="postgresql://postgres:<password>@db.<project-ref>.supabase.co:5432/postgres"
psql "$SUPABASE_DB_URL" -c "\copy (select id, email, created_at, email_confirmed_at is not null as email_verified, encrypted_password from auth.users where deleted_at is null and (banned_until is null or banned_until < now()) and coalesce(email, '') <> '') to users.csv csv header"
cora users import users.csv --password-hashes bcrypt --dry-run
cora users import users.csv --password-hashes bcrypt
rm users.csv
```

Der Befehl meldet jedes Konto als erstellt, übersprungen oder fehlgeschlagen mit dem entsprechenden Grund und
beendet sich mit Statuscode 1, falls Fehler aufgetreten sind. Siehe [Konten importieren](/docs/cli/project/#importing-accounts)
für die Spalten, die gelesen werden (auch `display_name` und `roles`).

Danach folgen die Anwendungstabellen mittels `pg_dump` für Quelle und
Ziel. `TARGET_URL` ist der Verbindungsstring der neuen Datenbank: Ihre
`DATABASE_URL` oder auf Corabase Cloud der `connectionString`, den
`cora cloud db connect --reveal` während der Ausführung ausgibt.

Der Export lässt Konten aus, die gesperrt oder gelöscht sind, Gastkonten und Konten ohne
E-Mail-Adresse: Nach einem Import könnte sich ein gesperrtes Konto wieder anmelden. Die ersten
beiden Befehle unten legen diese Konten deaktiviert an, damit die Zeilen, die auf sie verweisen,
geladen werden. Ein Konto ohne E-Mail-Adresse erhält eine Platzhalteradresse.
`cora users update <id> --enable` aktiviert ein Konto.

```bash
SUPABASE_DB_URL="postgresql://postgres:<password>@db.<project-ref>.supabase.co:5432/postgres"
TARGET_URL="postgresql://…"   # the new database: your DATABASE_URL, or the tunnel's URL on Corabase Cloud
psql "$SUPABASE_DB_URL" -Atc "select format('insert into cora.users (id, email, created_at, email_verified, disabled_at) values (%L, %L, %L, %L, now());', id, coalesce(nullif(email, ''), id || '@anonymous.local'), coalesce(created_at, now()), email_confirmed_at is not null) from auth.users where not (deleted_at is null and (banned_until is null or banned_until < now()) and coalesce(email, '') <> '')" > left-out.sql
psql "$TARGET_URL" -v ON_ERROR_STOP=1 --single-transaction -f left-out.sql
pg_dump "$SUPABASE_DB_URL" --data-only --rows-per-insert=500 --schema=public --no-owner > data.sql
psql "$TARGET_URL" -v ON_ERROR_STOP=1 --single-transaction -f data.sql -c "reset all"
```

Passwörter werden als Hashes übertragen. Supabase speichert bcrypt in
`auth.users.encrypted_password`, sodass sich jeder Benutzer mit seinem bisherigen Passwort
unter derselben ID wie zuvor anmeldet; bei der ersten Anmeldung wird der Hash durch
den von Corabase ersetzt. Ein Konto ohne Passwort (Magic Link, ein
Provider) hat ein leeres `encrypted_password` und meldet sich wie gewohnt an. Lassen
Sie die Spalte und das Flag weg, um ohne Passwörter zu importieren: Diese Benutzer melden sich
dann über einen Magic Link, einen E-Mail-Code oder einen Passwort-Reset an.

## 5. Storage

Ein öffentlicher Supabase-Bucket entspricht einer [Storage-Quelle](/docs/backend/storage/)
mit Pfaden unter `public/`, die ohne Token bereitgestellt werden. Kopieren Sie die Objekte
mit einem beliebigen S3-Client unter Beibehaltung ihrer Keys.

## 6. Edge Functions

Eine Deno Edge Function wird zu einer [benutzerdefinierten Funktion](/docs/backend/custom-functions/)
in `backend/functions/`. Die üblichen Ersetzungen:

| Supabase | Corabase |
|---|---|
| `Deno.serve(handler)` | `defineFunction((app) => app.post("/", handler))` |
| `Deno.env.get("X")` | `requireEnv(c, "X")` inside the handler |
| `createClient(url, serviceRoleKey)` | `corabase.dataAsAdmin` oder `corabase.sql` auf dem Server |
| Ein Client mit dem JWT des Benutzers | `getSql(c)`: SQL als Aufrufer unter Row-Level Security |
| `EdgeRuntime.waitUntil(p)` | `waitUntil(c, p)` ([Hintergrundaufgaben](/docs/backend/background-work/)) |

Supabase erlaubt einer Edge Function eine Laufzeit von 150 s; der Standardwert bei Corabase beträgt 30 s. Eine
Funktion, die ein LLM aufruft, deklariert ihren eigenen Timeout, den der Server bei
`CORABASE_FUNCTIONS_MAX_TIMEOUT_MS` (standardmäßig 300 s) begrenzt:

```ts
export default defineFunction((app) => {
    app.post("/", handler);
}, { timeoutMs: 150_000 });
```

Übergeben Sie `getSignal(c)` an den `fetch`-Aufruf für das Modell, damit der Aufruf stoppt,
wenn der Request abbricht. Siehe [Timeout einer Funktion](/docs/backend/custom-functions/#timeouts-and-rate-limits).

## 7. Anmelde-E-Mails

Die Anmeldung per Magic Link und E-Mail-Code erfordert einen E-Mail-Dienst. Konfigurieren Sie `SMTP_HOST`,
`SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` und `SMTP_FROM` (`cora cloud env set`
in der Cloud). Ohne diese Einstellungen antwortet die Route mit 503 und `cora cloud status`
meldet `blockedOn: email_not_configured`.

## 8. Deploy

```bash
cora cloud projects create --name my-app --link
cora cloud deploy
```

Das Deployment wendet `backend/sql` genauso an wie `cora db push`: Das Bundle enthält
die Dateien, und beim Start der neuen Revision wird jede neue oder geänderte Datei einmal ausgeführt – nach
den Tabellen und vor den Policies. Schlägt eine Datei fehl, bricht der Start ab und der Dateiname wird
ausgegeben, sodass Fehler bereits beim Deployment sichtbar werden und nicht erst in einer laufenden Anwendung.
