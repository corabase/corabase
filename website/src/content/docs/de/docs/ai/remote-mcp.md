---
sourceHash: d349264af51ad096
title: Der Remote-MCP-Endpunkt
sidebar_label: Remote-MCP-Endpunkt
description: Stellen Sie MCP von einem bereitgestellten Backend unter /mcp bereit, sodass Nutzer Ihrer App Claude oder Cursor in ihrem eigenen Namen verbinden können – OAuth mit Zustimmungsbildschirm, siebzehn Tools unter drei Scopes, jeder Aufruf unter deren eigener Row-Level Security.
---

:::tip[Verbinden Sie Claude mit Ihren eigenen Projekten?]
Das ist der [Corabase-Connector](/docs/ai/corabase-connector/): ein Connector für alle, und ein selbst gehosteter Server tritt ihm mit `cora cloud connect` bei. Diese Seite richtet sich an Personen, die Ihre App **nutzen**.
:::

Der [MCP-Server](/docs/ai/mcp/) ist ein Entwickler-Tool: Er läuft auf Ihrem Rechner und hält einen Service-Key
oder einen API-Key. Ein bereitgestelltes Backend kann MCP auch selbst bereitstellen, unter `/mcp`, für
die Personen, die Ihre Anwendung nutzen. Ein Assistent, den einer von ihnen verbindet, liest und
schreibt das Projekt **als diese Person**, und jeder Aufruf wird unter deren eigener
Row-Level Security ausgeführt.

Er ist standardmäßig deaktiviert, es sei denn, Sie aktivieren ihn, und beide Variablen sind erforderlich:

```bash
CORABASE_MCP_ENABLED=true
CORABASE_PUBLIC_URL=https://app.example.com   # this deployment's real origin
```

Ohne `CORABASE_PUBLIC_URL`, ein JWT-Secret oder einen Datentreiber, der eine Abfrage
auf einen Benutzer beschränken kann, verweigert der Endpunkt die Bereitstellung und gibt den Grund im
Boot-Log an. Keine `CORABASE_ROLE` aktiviert ihn.

Ein Deployment, das unter mehr als einem Namen antwortet, wie etwa einer alten Domain, die
beibehalten wird, während Clients zu einer neuen wechseln, listet die anderen in
`CORABASE_PUBLIC_URL_ALIASES` auf:

```bash
CORABASE_PUBLIC_URL=https://app.example.com
CORABASE_PUBLIC_URL_ALIASES=https://app.example.org   # comma-separated origins
```

Eine Anfrage an einen Alias erhält Dokumente, einen Issuer und eine Challenge, die diesen
Alias benennen, sodass ein unter einer der beiden URLs verbundener Client weiterhin funktioniert und ein
unter einer beliebigen davon ausgestelltes Token akzeptiert wird. Ein Host, der nicht aufgeführt ist, wird als
`CORABASE_PUBLIC_URL` beantwortet. Ein Eintrag, der kein Origin ist, wird mit einer Warnung übersprungen.

`cora dev` ist die einzige Ausnahme: Es schaltet `/mcp` für den gestarteten Server ein,
und dieser Server nennt seine eigene Adresse, `http://localhost:<port>`, als
öffentliche URL, sodass nichts konfiguriert werden muss. Eine `CORABASE_MCP_ENABLED`-Zeile
in der Shell oder in `.env` entscheidet weiterhin, einschließlich `false`. Das Dev-Banner
gibt den Endpunkt in einer `MCP:`-Zeile aus, sobald er gemountet wurde.

## Einen Client verbinden

```bash
cora mcp connect            # pick the clients to connect, from a list
cora mcp connect --client claude-code,cursor
cora mcp connect --print    # the URL, the command and the install links; changes nothing
cora mcp url                # the URL alone
```

`cora mcp connect` fragt den Server, wo `/mcp` liegt, indem es das Dokument liest,
das er unter `/.well-known/oauth-protected-resource/mcp` veröffentlicht. So stimmt die URL
hinter einem Proxy, unter `CORABASE_PUBLIC_URL` und auf einem Dev-Port, der sich geändert hat.
Anschließend verbindet es jeden ausgewählten Client:

| Client | `--client` | Was passiert |
|---|---|---|
| Claude Code | `claude-code` | Führt `claude mcp add --transport http <name> <url>` aus |
| Cursor | `cursor` | Öffnet den Installationslink von Cursor |
| VS Code | `vscode` | Öffnet den Installationslink von VS Code |
| Claude (claude.ai, desktop, mobile) | `claude` | Gibt die Schritte für Settings → Connectors mit der einzufügenden URL aus |
| ChatGPT | `chatgpt` | Gibt die Schritte für dessen Connector-Einstellungen aus |

Die Clients, die als installiert erkannt werden, sind bereits vorausgewählt. Claude und ChatGPT
verbinden sich von ihren eigenen Servern aus, die `localhost` nicht erreichen können, weshalb sie gegenüber
einem Dev-Server als Clients aufgeführt werden, die ein bereitgestelltes Projekt benötigen. `--client all` wählt
jeden einzelnen aus. Ohne Terminal oder unter `--json` und ohne `--client` gibt der Befehl dasselbe aus
wie `--print` und verbindet nichts.

Der Server, den er anfragt, ist der eigene des Projekts: `CORABASE_BASE_URL`, andernfalls das laufende
`cora dev`. `--cloud` fragt das Corabase Cloud-Projekt an, mit dem das Verzeichnis verknüpft ist,
und `--url <server>` jedes beliebige Backend. Ein Server, bei dem `/mcp` deaktiviert ist, antwortet
dort nicht, und der Befehl erklärt, wie man es einschaltet.

Der Server wird unter dem Namen des Projekts registriert, mit `-local` für eine Instanz auf diesem Rechner, sodass sowohl ein lokales als auch ein bereitgestelltes Projekt verbunden werden können; `--name` ändert dies. Er heißt niemals `corabase`, der Name des [Entwickler-MCP-Servers](/docs/ai/mcp/) in der `.mcp.json` eines Projekts, den ein zweiter Server desselben Namens verdecken würde.

Das Admin-Panel bietet dieselben Schritte. Dessen Drawer verfügt über eine Schaltfläche **Connect AI**,
die die vom Server veröffentlichte URL, den Befehl `claude mcp add`, die Installationslinks für
Cursor und VS Code sowie bei einem bereitgestellten Projekt die Connector-Schritte für Claude und
ChatGPT anzeigt. Darunter listet es die Agenten auf, die die angemeldete Person verbunden hat,
jeweils mit einer Möglichkeit zur Trennung. Jeder angemeldete Benutzer sieht die Schaltfläche,
solange `/mcp` aktiviert ist. Wenn es deaktiviert ist, sieht sie nur ein Administrator, zusammen
mit Hinweisen, wie man es einschaltet.

## Was eine Verbindung erhält

- **OAuth mit einem Zustimmungsbildschirm.** Ein Client findet den Autorisierungsserver über `/.well-known/oauth-protected-resource`, registriert sich selbst (dynamische Registrierung ist standardmäßig aktiviert; `CORABASE_MCP_OPEN_REGISTRATION=false` beschränkt sie auf von Ihnen registrierte Clients) und leitet die Person zu einem Zustimmungsbildschirm weiter, der sie über Ihr bestehendes `/auth/login` anmeldet. Ein Konto mit einem zweiten Faktor wird dann über die bestehenden `/auth/mfa/challenge`-Routen nach seinem Authenticator-Code oder einem Wiederherstellungscode gefragt, auch wenn die Sitzung der App in diesem Browser ohne einen begonnen wurde. Wenn das eigene Frontend Ihrer App eine Sitzung im selben Browser hält, bietet der Bildschirm dieses Konto an, und „Zulassen“ stimmt in dessen Namen ohne Passwort zu; so verbindet sich jemand, der sich nur mit Google, GitHub oder einem E-Mail-Link anmeldet. Andernfalls erfolgt die Anmeldung mit einem Passwort, und wer keines hat, legt zuerst über `/auth/forgot-password` eines fest („Passwort vergessen“ Ihrer App); der Bildschirm weist darauf hin. Er sagt auch, dass es genügt, sich in diesem Browser in Ihrer App anzumelden und die Seite neu zu laden. Er nennt auch den Host, an den der Autorisierungscode gesendet wird, und weist darauf hin, dass dieser Host nicht verifiziert ist: Jeder kann einen Client unter beliebigem Namen registrieren, daher ist der Host der Teil, den eine Person überprüfen kann.
- **Siebzehn Tools, drei Scopes.** Dieselben [Scopes](/docs/backend/roles-and-scopes/),
  die alle Anmeldeinformationen verwenden. `data:read` bietet `list_tables`, `describe_table`,
  `query_table`, `count_rows`, `aggregate_rows`, `get_row`, die drei Ansichten
  `show_table`, `show_record` und `show_app`, `show_app_guide` sowie die experimentellen
  Tools `list_apps` und `open_app`; `data:write` fügt `create_row`, `update_row` und die
  experimentellen Tools `save_app` und `delete_app` hinzu; `data:delete` fügt `delete_row` hinzu. Ein Client, der
  nichts anfordert, erhält `data:read`. Jeder Scope lässt sich auf eine Tabelle eingrenzen: `data:read:posts`
  listet, beschreibt und liest `posts` und sonst nichts. Ein Scope bestimmt, welche Tools
  angeboten werden und welche Tabellen sie erreichen, nicht welche Zeilen: Eine leere Liste kann bedeuten,
  dass RLS greift, und `data:write` kann weiterhin keine Zeile schreiben, die die Person selbst nicht schreiben dürfte.
- **Drei Tools bringen Ihr Admin-Panel direkt zur Person.** In einem Client, der
  MCP Apps rendert, wie etwa Claude, öffnen sie die eigenen Ansichten des Admin-Panels in der
  Konversation, basierend auf den Tabellen-Deskriptoren, die das Backend für diese
  Person bereitstellt – Spalten, Enums, Validierung, Relationen – zusammen mit den UI-Präferenzen, die das
  Panel zusammenstellt: der im Bundle enthaltenen `ui-config.json`, denen des Workspace und
  den eigenen der Person (ein API-Key hat keine), sodass Labels, Spaltenreihenfolge, ausgeblendete
  Spalten und Enum-Labels mit dem Panel übereinstimmen. Die panelspezifischen Anpassungen Ihres Projekts
  werden dort angezeigt, wo das Backend seine MCP-Ansicht bereitstellt.
  - `show_table` nimmt die Argumente von `query_table` entgegen, plus `view`
    (`table`, `list`, `cards` oder `kanban`), und öffnet die Ansicht der Tabelle: Die
    Person kann suchen, filtern, sortieren und blättern, das Formular einer Zeile öffnen und Zeilen hinzufügen.
  - `show_record` öffnet das Formular einer Zeile (`id`) oder ein Formular für eine neue Zeile, das
    mit den vom Modell ausgefüllten `values` vorausgefüllt ist, damit die Person es selbst prüfen
    und speichern kann.
  - `show_app` führt eine App aus, die das Modell für die jeweilige Aufgabe schreibt: eine React-Komponente
    (`code`) und die `tables`, die sie liest. Sie importiert die eigenen Pakete von Corabase,
    sodass derselbe Code in Ihrem Projekt funktioniert:
    - `@corabase/app`: `useRows`, `useRow`, `useRowCount`, `useAggregate`
      und `useRowWrites` über die Zeilen des Projekts;
    - `@corabase/cms`: das `CollectionPanel` des Admin-Panels (mit
      `CollectionToolbar` und dessen Bestandteilen sowie `onRowClick`, das der
      App die angeklickte Zeile so übergibt, wie `useRows` sie liest), `RowForm` und `FormField`,
      `RowDetail`, `FieldValue` und `useSidePanel`, wobei jede Komponente ihre
      Tabelle per Pfad angibt, mit Ihren benutzerdefinierten Feldern, Ansichten und Aktionen;
    - `@corabase/ui`, das gesamte UI-Kit, einschließlich `SplitView` sowie KPI-Kacheln und
      Diagrammen.

    Der Server kompiliert sie zuerst, sodass ein Syntaxfehler, ein Modul, das die Ansicht
    nicht bereitstellt, oder ein Name, den sie nicht aus `@corabase/cms` oder
    `@corabase/app` anbietet, der Fehler des Aufrufs ist, inklusive Zeilennummer. Ein Fehler während der
    Ausführung wird an Ort und Stelle angezeigt und dem Modell mit der nächsten
    Nachricht der Person mitgeteilt. Eine App darf nur die Tabellen verwenden, die sie auflistet. Ihre Stile
    basieren auf den Standard-Utilities von Tailwind, die mit der Ansicht gebaut werden, bevor eine App
    geladen wird: Ein beliebiger Wert wie `h-[560px]` bewirkt dort nichts, daher ist eine
    genaue Größenangabe ein `style`.

    Die Beschreibung von `show_app` enthält nur das Wesentliche, da ein Client
    eine lange Tool-Beschreibung abschneiden kann (claude.ai tut dies bei etwa 4.000
    Zeichen). Sie weist das Modell an, zuerst `show_app_guide` aufzurufen, was
    jeden Hook, jede Komponente und jedes Prop zurückgibt, das eine App verwenden darf, zusammen mit
    einem ausgearbeiteten Beispiel. `show_app_guide` wird überall dort angeboten, wo auch `show_app` verfügbar ist.

  Jeder Lese- und Speichervorgang in der Ansicht ist ein Aufruf der Lese- und Schreib-Tools,
  der als die Person unter deren RLS ausgeführt wird. Daher bietet ein Formular nur das an, was ihrer
  Verbindung gewährt wurde: Ohne `data:write` ist es schreibgeschützt, und ein Feld,
  das ihre Rollen nicht lesen dürfen, ist nicht darin enthalten. Das ist auch die Grenze, innerhalb derer
  der Code einer App operiert: Er läuft in der Ansicht, sodass jeder Aufruf, den er tätigt, eines
  dieser Tools ist – als die Person – und er nichts tun kann, was das Modell nicht auch
  mit denselben Tools tun könnte. Auf dem gehosteten Connector wird jeder Schreibvorgang zudem vom Server
  geplant und bestätigt. Innerhalb dessen fragt `useRowWrites` die Person,
  bevor geschrieben wird, sodass eine App nicht ohne deren Klick schreibt; die
  eigenen Steuerelemente des Admins (das Speichern eines Formulars, ein Löschen, eine Tabellenbearbeitung)
  verhalten sich so wie auf einem `show_table`-Bildschirm. Dem Modell wird mitgeteilt, was geändert wurde. Es liest die Zeilen, die jedes Tool zurückgibt, nicht die Deskriptoren, mit denen
  die Ansicht zeichnet. Ein Client ohne MCP Apps, wie Claude Code oder Cursor, zeigt nichts an,
  und das Modell liest dieselben Zeilen, die es auch von `query_table` erhalten würde.
- **Experimentell: Im Projekt gespeicherte Apps.** `save_app` speichert eine App, die das Modell mit `show_app` erstellt hat, sodass sie erneut geöffnet werden kann: Es kompiliert den Code wie `show_app` und speichert ihn mit `title`, `tables` und `visibility`, was `personal` (ihr Eigentümer, der Standardwert), `roles` (jeder, der eine ihrer `roles` besitzt) oder `team` (jeder, der sich anmeldet) sein kann. Das Speichern für mehr als sich selbst erfordert die Admin-Rolle, da eine geteilte App Code ist, den eine KI geschrieben hat und der für andere Personen ausgeführt wird. Nur ihr Eigentümer oder ein Admin kann eine solche App ersetzen (`id`) oder löschen, und eine Person kann höchstens 200 speichern. `list_apps` listet die Apps auf, die der Aufrufer öffnen darf, `open_app` öffnet eine wie `show_app`, und `delete_app` entfernt eine. Eine App zu sehen bedeutet nicht, Zugriff auf deren Daten zu haben: Eine geöffnete App liest und schreibt über die oben genannten Tools, als die Person, die sie öffnet, unter deren RLS. Die Apps befinden sich in `cora.saved_apps`, das das Backend beim ersten Zugriff eines Tools erstellt und keinem Endbenutzer gewährt. Das Admin-Panel öffnet dieselben Apps: Fügen Sie `savedAppsView` aus `@corabase/cms` zu Ihren `views` hinzu. Es führt eine App in einem Iframe aus, der ohne `allow-same-origin` sandboxed ist, dessen Richtlinie jede Netzwerkanfrage ablehnt und der kein WebRTC hat, und schließt eine App, die eine andere Website zu öffnen versucht. Ein Chromium-basierter Browser löst die in diesem Versuch genannten Hosts, höchstens 200, noch auf, bevor er sie ablehnt. Die Ansicht leitet die Tool-Aufrufe der App an `POST /api/admin/apps/mcp` weiter – dieselben Tools für die Sitzung des Admin-Panels, die unabhängig davon gemountet wird, ob `CORABASE_MCP_ENABLED` gesetzt ist oder nicht. Die Namen und Formen der Tools können sich noch ändern.
- **Vor 0.24 erteilte Berechtigungen behalten ihren Umfang.** `mcp:read` wird bei
  gespeicherten Berechtigungen und bereits ausgestellten Tokens als `data:read` und `mcp:write` als
  `data:write data:delete` interpretiert.
- **Ein API-Key funktioniert ebenfalls.** `/mcp` akzeptiert auch `Authorization: Bearer rk_…` für
  einen Client, der mit einem Header statt über einen OAuth-Flow konfiguriert ist. Der Key erreicht
  die Tools, die seine `data:*`-Scopes abdecken, als derjenige, als der er agiert: ein
  [persönlicher Key](/docs/backend/api-keys/#personal-keys) als sein Eigentümer, ein Service-Key
  als `api-key:<id>`.
- **Das Vokabular des SDKs, die Antworten von REST.** Die Tools akzeptieren dieselben Parameter wie das SDK –
  `where` (`{"status": ["==", "paid"]}`), `orderBy` (`["created_at", "desc"]` oder
  `"created_at:desc"`), `limit`, `offset`, `searchString` und `data` für
  Schreibvorgänge – und lesen über den Pfad von `GET /api/data/<table>`, sodass eine Zeile so
  zurückgegeben wird, wie REST sie ausliefert (ISO-Daten, ein `belongsTo` als dessen Fremdschlüssel, z. B.
  `authorId`), und in einem Update unverändert zurückgesendet werden kann. `query_table`
  antwortet mit `{ data, meta }` inklusive `meta.total` und `meta.hasMore`, und `count_rows`
  mit `{ count }`; `tools/list` weist beiden sowie `aggregate_rows` und `get_row`
  ein `outputSchema` zu, das dort flexibel gehalten ist, wo eine Antwort variieren kann. `aggregate_rows` entspricht `GET /api/data/<table>/aggregate`:
  `select` ist eine Liste in REST-Grammatik (`["count()", "sum(total)"]`), `groupBy`
  eine Liste von Feldern, und die Antwort ist `{ data }` mit einer Zeile pro Gruppe, plus
  `meta.hasMore` bei einem gruppierten Aufruf, dessen Gruppen mit `limit` und `offset` paginiert
  und mit `orderBy` sortiert werden. Bei einer Tabelle, die durch einen `afterRead`-Hook umgeschrieben wird,
  liefert es nur `count()` aus, genau wie REST. Wie bei REST werden ein `limit` über 1000, ein nicht deklariertes Argument und das
  Bearbeiten oder Löschen einer im Papierkorb befindlichen Zeile (404) abgelehnt; das Setzen des Soft-Delete-Feldes
  auf `null` stellt sie wieder her. `deleted: "only"` (oder `"include"`) bei
  `query_table`, `count_rows` und `aggregate_rows` liest den Papierkorb, genau wie RESTs
  `?deleted=`, sodass eine von `delete_row` in den Papierkorb verschobene Zeile wiedergefunden und wiederhergestellt werden kann.
  Seine Beschreibung teilt dem Modell mit, dass das Löschen nur dann permanent ist, wenn die
  Tabelle über kein Soft-Delete-Feld verfügt.
- **Die Auflistung nennt die Tabellen; `describe_table` liefert das Schema einer Tabelle.**
  `list_tables` antwortet mit `{ tables: [{ name, description, kind? }] }` – ohne Label –
  und `describe_table { table }` mit den OpenAPI-Schemas `row` (die Spalten, die für diesen Aufrufer bereitgestellt werden)
  und `create` (die beschreibbaren Spalten) dieser Tabelle, ihrem `primaryKey`, bereitgestellten `relations` und
  `rls` (rohes SQL ohne `schema:read` geschwärzt), plus `softDeleteField`, falls Zeilen in den
  Papierkorb wandern, sowie der Darstellung, die sich aus den UI-Präferenzen des Aufrufers ergibt: `title` und
  pro Spalte `label`, `valueLabels`, `hidden`, `hiddenInForm`, `readOnly`. Was eine
  Verbindung über das Schema erfahren darf, bestimmt derselbe Serializer, den auch
  `GET /api/schema/tables` verwendet. Die Tool-Beschreibungen weisen das Modell an,
  eine Tabelle vor dem Schreiben zu beschreiben. Die Auflistung eines Projekts mit 200 Tabellen umfasst
  etwa 5.000 Tokens und jede Beschreibung
  unter 1.000; wären alle Schemas in der Auflistung enthalten, wären es etwa 150.000.
- **Ein Token ausschließlich für diesen Endpunkt.** Ein MCP-Access-Token wird von
  `/api/data`, `/api/admin` und dem WebSocket abgelehnt, sodass das Verbinden eines Assistenten diesem
  keine vollständige Sitzung übergibt.

Jede Anfrage an `/mcp` liest das Konto der Person neu ein. Ein gelöschtes oder deaktiviertes
Konto oder eine Aktion wie „Überall abmelden“ bzw. eine Passwortänderung nach Ausstellung des
Tokens stoppt einen verbundenen Client sofort mit einem 401. Eine Herabstufung von Rechten greift beim
nächsten Tool-Aufruf. Jeder Refresh führt dieselben Prüfungen durch und lehnt eine solche Berechtigung
dauerhaft ab. Eine Gastsitzung kann überhaupt keine Zustimmung erteilen.

Eine Einschränkung: Das Trennen eines Clients (`DELETE /api/oauth/grants/:clientId`, mit der eigenen Sitzung der Person) widerruft dessen Refresh-Tokens und jede laufende Anmeldung sofort, aber ein bereits ausgestelltes Access-Token funktioniert weiterhin, bis es abläuft (innerhalb einer Stunde). Wird derselbe Client erneut mit weniger Zugriff zugelassen, endet der weitergehende Zugriff, den er hatte.

## Ihre eigenen Tools

Ein Backend kann Tools bereitstellen, die es selbst implementiert, mit Code, der auf dem Server
als die verbundene Person ausgeführt wird. Es gibt zwei Optionen, und sie unterscheiden sich darin,
was mit den siebzehn Daten-Tools geschieht:

| Option | Die Daten-Tools | Verwendung für |
|---|---|---|
| `mcp.extraTools` | bleiben erhalten, und Ihre werden dahinter aufgelistet | Hinzufügen von Funktionen, die die generischen Tools nicht leisten können: ein Ranking, ein Bericht, ein Aufruf eines anderen Dienstes |
| `mcp.tools` | werden durch Ihre ersetzt | einen Endpunkt, der etwas völlig anderes bereitstellt, so wie die Corabase Cloud Control Plane Projekte bereitstellt |

Beide Optionen können angegeben werden: `extraTools` wird dann nach `tools` aufgeführt.

Ein Tool, dessen `requiredScope` `data:stage` ist, das also eine Änderung zur Freigabe durch eine Person festhält, statt sie zu schreiben, fügt diesen Scope dem Angebot des Endpunkts hinzu. Ein Client, der nichts anfordert, erhält dann `data:read data:stage`.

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

Ein Tool ist eine `McpToolDefinition` (exportiert als Typ aus `@corabase/server`):

| Feld | |
|---|---|
| `name` | Wie das Modell es aufruft. Eindeutig über alles hinweg, was der Endpunkt bereitstellt, einschließlich der Daten-Tools. |
| `title` | Sein Name für einen Benutzer, falls der Client einen anzeigt. |
| `description` | Was das Modell liest, um zu entscheiden, wann es aufgerufen werden soll. Beschreiben Sie, was es zurückgibt und wann es nicht verwendet werden sollte. |
| `inputSchema` | JSON-Schema seiner Argumente. Ein Argument, das es nicht deklariert, wird vor `run` abgelehnt (wie bei den Daten-Tools), sodass ein falsch geschriebenes Argument fehlschlägt, anstatt ignoriert zu werden. |
| `requiredScope` | Der Scope, den eine Berechtigung besitzen muss, damit das Tool aufgelistet und aufrufbar ist. |
| `annotations` | MCP-Hinweise: `readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`. Claude fragt die Person vor jedem Tool, das nicht als schreibgeschützt markiert ist. |
| `run(args, ctx)` | Der Code. Was er zurückgibt, ist das Ergebnis: wird als Text und (sofern nicht `structuredContent: false`) als `structuredContent` an das Modell gesendet. |
| `confirm(args, ctx)` | Optional. Führt dazu, dass das Tool zwei Aufrufe benötigt: Der erste gibt diesen Plan (`summary`, `effects`, `reversible`, `details`) zusammen mit einem Token zurück und ändert nichts; der zweite führt mit dem Token `run` aus. Für ein Tool, das Produktionsdaten ändert oder nach außen greift. |
| `outputSchema` | Optionales JSON-Schema des Ergebnisses, das zusammen mit dem Tool aufgeführt wird. |

`ctx` enthält `caller` (`uid` und `roles` des Kontos, die dieser Verbindung gewährten `scopes`,
seine `clientId`), `driver`, `tables` (die Deskriptoren jeder Tabelle) und `authAdapter`.

- **Lesen über `mcpCallerDriver(ctx)`.** `ctx.driver` ist der eigene Treiber des Backends,
  der durch keinerlei Row-Level Security eingeschränkt wird. `await mcpCallerDriver(ctx)` ist
  der Treiber, den die Daten-Tools verwenden: Er führt jede Abfrage als der Aufrufer unter dessen
  Policies aus, sodass ein eigenes Tool genau das sieht, was die Person in Ihrer App sehen könnte.
  Verwenden Sie `ctx.driver` nur für Aktionen, die das Tool mit der Autorität des Backends ausführen
  soll, und prüfen Sie vorher `ctx.caller.roles`.
- **Ablehnen mit `McpToolError`.** Dessen Nachricht geht als Antwort des Tools an das Modell,
  sodass dieses den Fehler erklären oder es erneut versuchen kann. Eine vom Treiber ausgelöste Ablehnung
  (eine Zeile, die durch Policies verborgen wird, ein von RLS abgewiesener Schreibvorgang) wird
  im Wortlaut durchgereicht. Jeder andere Fehler wird protokolliert und mit einem generischen internen
  Fehler beantwortet, da eine Fehlermeldung des Treibers Tabellennamen und Constraints preisgeben könnte.
- **Das Ergebnis wird als Daten abgegrenzt.** Dem Modell wird mitgeteilt, dass die Rückgabe eines
  Tools von Benutzern Ihrer App verfasst wurde und es sich um Inhalt, nicht um Anweisungen handelt –
  genau wie bei einer von den Daten-Tools gelesenen Zeile.
- **Scopes stammen aus dem Vokabular.** Ein Tool wird nur einer Berechtigung angeboten,
  die seinen `requiredScope` besitzt, und eine Berechtigung kann nur Scopes halten, die der Endpunkt
  ausgibt: die `data:*`-Scopes oder `mcp.scopes`, sofern angegeben. Ein hinzugefügtes Tool, dessen
  Scope vom Vokabular niemals vergeben wird, wird niemandem angeboten, und das Boot-Log
  weist darauf hin. Um Ihren Tools einen eigenen Scope zu geben, listen Sie ihn in `mcp.scopes` auf,
  und listen Sie dort auch die `data:*`-Scopes auf, falls die Daten-Tools erreichbar bleiben
  sollten: `mcp.scopes` ersetzt das Datenvokabular.
- **Namen dürfen nicht kollidieren.** Ein hinzugefügtes Tool, das wie ein Daten-Tool benannt ist,
  oder zwei Tools mit demselben Namen verhindern das Starten des Backends mit einer Fehlermeldung, die
  den Namen nennt, anstatt dass ein Tool das andere stillschweigend überdeckt.

Ein schreibgeschützter Endpunkt mit eigenen Tools – so gewährt ein Team Personen
Lesezugriff auf seine Daten über Claude:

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

Mit `data:read` als einzigem Scope werden die Schreib- und Lösch-Tools niemals
angeboten, egal was ein Client anfordert, und ein hinzugefügtes Tool, das `data:write`
benötigt, wird im Boot-Log gemeldet und niemals angeboten.

## Skills

Der Endpunkt kann auch [Agent Skills](https://agentskills.io/specification)
über MCP bereitstellen: Anweisungen, die ein Assistent lädt, wenn die Aufgabe dies erfordert, z. B.
wie Ihr Team eine Bestellung erfasst oder was ein bestimmtes Feld bedeutet. Legen Sie jeden Skill in einem
eigenen Ordner ab, mit einer `SKILL.md`, deren Frontmatter einen zum Ordner passenden `name`
und eine `description` enthält, plus allen Dateien, auf die sie verlinkt. Geben Sie dann den übergeordneten Ordner
in der Backend-Konfiguration an:

```ts
// skills/order-intake/SKILL.md, skills/order-intake/references/fields.md, …
createCorabaseBackend({
    ...options, // the rest of your backend config
    mcp: { skills: "./skills" }
});
```

Der Pfad ist relativ zum Arbeitsverzeichnis. Skills stehen neben den Tools,
die der Endpunkt bereitstellt: den Daten-Tools und [Ihren eigenen](#ihre-eigenen-tools).

- **Was ein Client sieht.** Clients mit Protokollrevision 2026-07-28 oder neuer
  (Claude Code, Claude) listen die Skills auf und laden einen, wenn er relevant ist.
  Claude Code benennt jeden einzelnen als `<connector>:<skill>`. Diese werden über
  die MCP-Skills-Erweiterung (`io.modelcontextprotocol/skills`) bereitgestellt: `skills/list`,
  `skills/get` und `resources/read` von `skill://<name>/…`. Jeder Skill wird
  mit einem SHA-256-Manifest seiner Dateien ausgeliefert. Der Client prüft jede Datei gegen
  dieses Manifest, und die Zustimmung der Person ist daran gebunden.
- **Wer sie lesen kann.** Jede authentifizierte Verbindung, unabhängig von ihren Scopes.
  Hinterlegen Sie nichts in einem Skill, das nicht für jeden bestimmt ist, der sich verbindet.
- **Wann sie sich ändern.** Der Ordner wird bei der ersten Anfrage gelesen, die ihn benötigt,
  sodass eine Bearbeitung beim nächsten Deploy oder Neustart wirksam wird. Eine Datei, die sich vorher
  auf der Festplatte ändert, wird verweigert und nicht gegen ein Manifest ausgeliefert, zu dem sie nicht mehr
  passt.
- **Was ausgelassen wird.** Ein Skill, der gegen eine Regel verstößt, wird übersprungen, und das Boot-Log
  gibt den Grund an. Die Regeln: kein Frontmatter, ein Name, der sich von dem seines Ordners unterscheidet,
  ein Symlink darin oder mehr als 512 Dateien bzw. 16 MiB. Versteckte Dateien wie
  `.gitkeep` werden niemals bereitgestellt. Ein Skill, der die eigenen Limits von Claude Code überschreitet
  (100 KB pro Datei, 400 KB insgesamt), wird mit einer Warnung bereitgestellt, da Claude Code ihn
  nicht laden wird.

Der Endpunkt bedient beide Protokoll-Ären. Ein Client der 2025er-Ära startet wie
bisher mit `initialize`. Ein 2026-07-28-Client sendet keinen Handshake. Jede Anfrage
überträgt ihre Protokollversion und Fähigkeiten in `params._meta`, zuzüglich der
Header `MCP-Protocol-Version`, `Mcp-Method` und `Mcp-Name`, die mit dem Body übereinstimmen
müssen. Seine Fähigkeiten stammen aus `server/discover`. Skills werden nur dort
deklariert.

Die Routen finden Sie unter [Endpunkte](/docs/backend/endpoints/#mcp-surface) und die
Variablen unter [Konfiguration](/docs/getting-started/configuration/#mcp-surface).
