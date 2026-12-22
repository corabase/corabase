---
sourceHash: d349264af51ad096
title: Le point de terminaison MCP distant
sidebar_label: Point de terminaison MCP distant
description: Servez MCP depuis un backend déployé sur /mcp, afin que les utilisateurs de votre application puissent connecter Claude ou Cursor en leur propre nom — OAuth avec écran de consentement, dix-sept outils sous trois portées, chaque appel sous leur propre sécurité au niveau des lignes.
---

:::tip[Connecter Claude à vos propres projets ?]
C'est le rôle du [connecteur Corabase](/docs/ai/corabase-connector/) : un seul connecteur pour
tous vos projets, et un serveur auto-hébergé le rejoint avec `cora cloud connect`. Cette
page s'adresse aux personnes qui **utilisent** votre application.
:::

Le [serveur MCP](/docs/ai/mcp/) est un outil pour développeurs : il s'exécute sur votre machine et détient une clé de service ou une clé d'API. Un backend déployé peut également servir MCP lui-même, à l'adresse `/mcp`, pour les personnes qui utilisent votre application. Un assistant connecté par l'une d'elles lit et écrit dans le projet **en tant que cette personne**, et chaque appel s'exécute sous sa propre sécurité au niveau des lignes (row-level security).

Il est désactivé sauf si vous l'activez, et les deux variables sont obligatoires :

```bash
CORABASE_MCP_ENABLED=true
CORABASE_PUBLIC_URL=https://app.example.com   # this deployment's real origin
```

Sans `CORABASE_PUBLIC_URL`, secret JWT ou pilote de données capable de limiter la portée d'une requête à un utilisateur, l'endpoint refuse de se monter et en indique la raison dans les logs de démarrage. Aucun `CORABASE_ROLE` ne l'active.

Un déploiement qui répond sous plusieurs noms, comme un ancien domaine conservé pendant que les clients migrent vers un nouveau, liste les autres dans `CORABASE_PUBLIC_URL_ALIASES` :

```bash
CORABASE_PUBLIC_URL=https://app.example.com
CORABASE_PUBLIC_URL_ALIASES=https://app.example.org   # comma-separated origins
```

Une requête vers un alias reçoit des documents, un émetteur (issuer) et un challenge mentionnant cet alias, de sorte qu'un client connecté sous l'une ou l'autre des URL continue de fonctionner, et un jeton généré sous n'importe laquelle d'entre elles est accepté. Un hôte non listé reçoit une réponse en tant que `CORABASE_PUBLIC_URL`. Une entrée qui n'est pas une origine est ignorée avec un avertissement.

`cora dev` est la seule exception : il active `/mcp` pour le serveur qu'il démarre, et ce serveur désigne sa propre adresse, `http://localhost:<port>`, comme URL publique, il n'y a donc rien à configurer. Une ligne `CORABASE_MCP_ENABLED` dans le shell ou dans `.env` reste prioritaire pour décider, y compris pour `false`. La bannière de développement affiche l'endpoint sur une ligne `MCP:` une fois qu'il est monté.

## Connecter un client

```bash
cora mcp connect            # pick the clients to connect, from a list
cora mcp connect --client claude-code,cursor
cora mcp connect --print    # the URL, the command and the install links; changes nothing
cora mcp url                # the URL alone
```

`cora mcp connect` demande au serveur où se trouve `/mcp`, en lisant le document qu'il publie à l'adresse `/.well-known/oauth-protected-resource/mcp`, garantissant ainsi que l'URL est correcte derrière un proxy, sous `CORABASE_PUBLIC_URL`, ou sur un port de dev qui a changé. Ensuite, il connecte chaque client que vous choisissez :

| Client | `--client` | Ce qui se passe |
|---|---|---|
| Claude Code | `claude-code` | Exécute `claude mcp add --transport http <name> <url>` |
| Cursor | `cursor` | Ouvre le lien d'installation de Cursor |
| VS Code | `vscode` | Ouvre le lien d'installation de VS Code |
| Claude (claude.ai, desktop, mobile) | `claude` | Affiche les étapes pour Paramètres → Connecteurs, avec l'URL à coller |
| ChatGPT | `chatgpt` | Affiche les étapes pour les paramètres de ses connecteurs |

Les clients qu'il détecte comme installés sont déjà cochés. Claude et ChatGPT se connectent depuis leurs propres serveurs, qui ne peuvent pas joindre `localhost` ; ils sont donc répertoriés face à un serveur de dev comme nécessitant un projet déployé. `--client all` les sélectionne tous. Sans terminal, ou avec `--json`, et sans `--client`, la commande affiche ce que fait `--print` et ne connecte rien.

Le serveur interrogé est celui du projet : `CORABASE_BASE_URL`, sinon l'instance de `cora dev` en cours d'exécution. `--cloud` interroge le projet Corabase Cloud auquel le répertoire est lié, et `--url <server>` n'importe quel backend. Un serveur dont `/mcp` est désactivé ne renvoie rien à cet endroit, et la commande explique comment l'activer.

Le serveur est enregistré sous le nom du projet, avec `-local` pour une instance sur cette
machine, afin qu'un projet local et un projet déployé puissent tous deux être connectés ; `--name`
permet de le modifier. Il ne s'appelle jamais `corabase`, qui est le nom du [serveur MCP
pour développeurs](/docs/ai/mcp/) dans le fichier `.mcp.json` d'un projet, qu'un second serveur du
même nom masquerait.

Le panneau d'administration propose les mêmes étapes. Son volet latéral comporte un bouton **Connect AI** qui affiche l'URL publiée par le serveur, la commande `claude mcp add`, les liens d'installation pour Cursor et VS Code et, sur un projet déployé, les étapes de connexion pour Claude et ChatGPT. En dessous, il liste les agents que la personne connectée a associés, chacun disposant d'un moyen de le déconnecter. Toute personne connectée voit le bouton tant que `/mcp` est activé. Lorsqu'il est désactivé, seul un administrateur le voit, avec les instructions pour l'activer.

## Ce qu'obtient une connexion

- **OAuth, avec un écran de consentement.** Un client trouve le serveur d'autorisation via `/.well-known/oauth-protected-resource`, s'enregistre (l'enregistrement dynamique est activé par défaut ; `CORABASE_MCP_OPEN_REGISTRATION=false` le limite aux clients que vous enregistrez), et redirige l'utilisateur vers un écran de consentement qui le connecte via votre `/auth/login` existant. Un compte avec un second facteur est ensuite invité à saisir son code d'authentification ou un code de récupération, via les routes `/auth/mfa/challenge` existantes, y compris quand la session de l'application dans ce navigateur a été ouverte sans ce code. Lorsque le frontend de votre application conserve une session dans le même navigateur, l'écran propose ce compte, et « Autoriser » donne son consentement sous cette identité sans mot de passe ; c'est ainsi qu'une personne se connectant uniquement avec Google, GitHub ou un lien par e-mail se connecte. Sinon, elle se connecte avec un mot de passe, et une personne n'en ayant aucun en définit un au préalable via `/auth/forgot-password` (« Mot de passe oublié » de votre application) ; l'écran le lui indique. Il indique aussi qu'il suffit de se connecter à votre application dans ce navigateur et de recharger la page. Il mentionne également l'hôte auquel le code d'autorisation est envoyé et précise que cet hôte n'est pas vérifié : n'importe qui pouvant enregistrer un client sous n'importe quel nom, l'hôte est la seule partie que l'utilisateur peut vérifier.
- **Dix-sept outils, trois portées.** Les mêmes [portées](/docs/backend/roles-and-scopes/) que celles utilisées par chaque identifiant. `data:read` propose `list_tables`, `describe_table`, `query_table`, `count_rows`, `aggregate_rows`, `get_row`, les trois vues, `show_table`, `show_record` et `show_app`, `show_app_guide`, ainsi que les fonctions expérimentales `list_apps` et `open_app` ; `data:write` ajoute `create_row`, `update_row` ainsi que les fonctions expérimentales `save_app` et `delete_app` ; `data:delete` ajoute `delete_row`. Un client qui ne demande rien obtient `data:read`. Chacune peut être restreinte à une table : `data:read:posts` liste, décrit et lit `posts` et rien d'autre. Une portée détermine les outils proposés et les tables qu'ils peuvent atteindre, et non les lignes : une liste vide peut simplement signifier que la RLS fonctionne, et `data:write` ne peut toujours pas écrire une ligne que la personne ne pourrait pas écrire elle-même.
- **Trois outils mettent votre panneau d'administration sous les yeux de l'utilisateur.** Dans un client prenant en charge le rendu des applications MCP (MCP Apps), tel que Claude, ils ouvrent les vues propres au panneau d'administration au sein de la conversation, générées à partir des descripteurs de table que le backend transmet à cet utilisateur — colonnes, énumérations, validation, relations — avec les préférences d'interface utilisateur composées par le panneau : le fichier `ui-config.json` inclus dans le bundle, celui de l'espace de travail et celui de l'utilisateur lui-même (une clé d'API n'en a pas), garantissant ainsi que les libellés, l'ordre des colonnes, les colonnes masquées et les libellés d'énumérations correspondent au panneau. Les personnalisations de panneau propres à votre projet s'affichent là où le backend diffuse sa vue MCP.
  - `show_table` prend les arguments de `query_table`, plus `view` (`table`, `list`, `cards` ou `kanban`), et ouvre la vue de la table : l'utilisateur peut rechercher, filtrer, trier et paginer, ouvrir le formulaire d'une ligne et ajouter des lignes.
  - `show_record` ouvre le formulaire d'une ligne (`id`), ou un formulaire pour une nouvelle ligne prérempli à partir des `values` fournies par le modèle, pour que l'utilisateur puisse vérifier et enregistrer lui-même.
  - `show_app` exécute une application que le modèle écrit pour la tâche en cours : un composant React (`code`) et les tables (`tables`) qu'il lit. Il importe les packages propres à Corabase, afin que le même code fonctionne dans votre projet :
    - `@corabase/app` : `useRows`, `useRow`, `useRowCount`, `useAggregate` et `useRowWrites` sur les lignes du projet ;
    - `@corabase/cms` : le `CollectionPanel` du panneau d'administration (avec `CollectionToolbar` et ses éléments, ainsi que `onRowClick`, qui transmet à l'application la ligne cliquée telle que `useRows` la lit), `RowForm` et `FormField`, `RowDetail`, `FieldValue` et `useSidePanel`, chacun référençant sa table par son chemin, avec vos champs, vues et actions personnalisés ;
    - `@corabase/ui`, l'intégralité du kit d'interface utilisateur, y compris `SplitView`, les tuiles KPI et les graphiques.

    Le serveur le compile d'abord ; ainsi, une erreur de syntaxe, un module non servi par la vue ou un nom non fourni par `@corabase/cms` ou `@corabase/app` constitue l'erreur de l'appel, avec son numéro de ligne. Une erreur lors de son exécution s'affiche à sa place et est signalée au modèle avec le message suivant de l'utilisateur. Une application ne peut utiliser que les tables qu'elle énumère. Ses styles reposent sur les utilitaires standard de Tailwind, compilés avec la vue avant l'arrivée de toute application : une valeur arbitraire telle que `h-[560px]` n'a aucun effet ici, une taille exacte doit donc être passée sous forme d'attribut `style`.

    La description de `show_app` ne contient que l'essentiel, car un client peut tronquer une description d'outil trop longue (claude.ai le fait à environ 4 000 caractères). Elle indique au modèle d'appeler d'abord `show_app_guide`, qui renvoie chaque hook, composant et prop qu'une application peut utiliser, accompagné d'un exemple concret. `show_app_guide` est proposé partout où `show_app` l'est.

  Chaque lecture et enregistrement dans la vue correspond à l'un des appels d'outils de lecture et d'écriture, effectué en tant que l'utilisateur sous sa RLS ; un formulaire ne propose donc que ce qui a été accordé à sa connexion : sans `data:write`, il est en lecture seule, et un champ que ses rôles ne peuvent pas lire n'y figure pas. C'est également la limite dans laquelle s'exécute le code d'une application : il s'exécute dans la vue, donc chaque appel qu'il effectue passe par l'un de ces outils, en tant que l'utilisateur, et il ne peut rien faire que le modèle ne pourrait pas faire avec ces mêmes outils. Sur le connecteur hébergé, chaque écriture est également planifiée et confirmée par le serveur. Dans ce cadre, `useRowWrites` demande confirmation à l'utilisateur avant d'écrire, afin qu'une application n'écrive rien sans son clic ; les contrôles propres à l'administration (le bouton Enregistrer d'un formulaire, une suppression, la modification d'une table) se comportent comme sur un écran `show_table`. Le modèle est informé de ce qui a été modifié. Il lit les lignes renvoyées par chaque outil, et non les descripteurs utilisés par la vue pour le rendu. Un client sans prise en charge des applications MCP, tel que Claude Code ou Cursor, n'affiche rien, et le modèle lit les mêmes lignes qu'il obtiendrait via `query_table`.
- **Expérimental : applications enregistrées dans le projet.** `save_app` conserve une application créée par le modèle avec `show_app` afin qu'elle puisse être rouverte : il compile le code comme le fait `show_app` et la stocke avec son `title`, ses `tables` et sa `visibility`, qui peut être `personal` (son propriétaire, par défaut), `roles` (toute personne disposant de l'un de ses `roles`) ou `team` (toutes les personnes qui se connectent). Enregistrer une application pour d'autres personnes que soi nécessite le rôle d'administrateur, car une application partagée est du code généré par une IA qui s'exécute pour d'autres utilisateurs. Seul son propriétaire ou un administrateur peut en remplacer une (`id`) ou la supprimer, et une personne peut en conserver au maximum 200. `list_apps` liste les applications que l'appelant peut ouvrir, `open_app` en ouvre une comme le ferait `show_app`, et `delete_app` en supprime une. Voir une application ne donne pas accès à ses données : une application ouverte lit et écrit via les outils ci-dessus, en tant que la personne qui l'ouvre, sous sa propre RLS. Les applications résident dans `cora.saved_apps`, que le backend crée la première fois qu'un outil l'utilise et à laquelle aucun utilisateur final n'a d'accès direct. Le panneau d'administration ouvre les mêmes applications : ajoutez `savedAppsView` de `@corabase/cms` à vos `views`. Il exécute une application dans une iframe isolée (sandboxed) sans `allow-same-origin`, dont la politique refuse toute requête réseau et qui n'a pas WebRTC, et ferme une application qui tente d'ouvrir un autre site. Un navigateur basé sur Chromium résout encore les hôtes nommés dans cette tentative, 200 au plus, avant de les refuser. La vue relaie les appels d'outils de l'application vers `POST /api/admin/apps/mcp`, les mêmes outils pour la session du panneau d'administration, qui est montée avec les routes d'administration, que `CORABASE_MCP_ENABLED` soit défini ou non. Les noms et les structures de ces outils peuvent encore évoluer.
- **Les autorisations accordées avant la version 0.24 conservent leur portée.** `mcp:read` est interprété comme `data:read`, et `mcp:write` comme `data:write data:delete`, sur les autorisations stockées et sur les jetons déjà émis.
- **Une clé d'API fonctionne également.** `/mcp` accepte aussi `Authorization: Bearer rk_…`, pour un client configuré avec un en-tête plutôt qu'avec un flux OAuth. La clé accède aux outils couverts par ses portées `data:*`, selon l'entité pour laquelle elle agit : une [clé personnelle](/docs/backend/api-keys/#personal-keys) en tant que son propriétaire, une clé de service en tant que `api-key:<id>`.
- **Le vocabulaire du SDK, les réponses de REST.** Les outils acceptent les mêmes paramètres que le SDK — `where` (`{"status": ["==", "paid"]}`), `orderBy` (`["created_at", "desc"]` ou `"created_at:desc"`), `limit`, `offset`, `searchString`, et `data` pour une écriture — et lisent via le chemin de `GET /api/data/<table>`, de sorte qu'une ligne est renvoyée telle que REST la sert (dates ISO, un `belongsTo` sous forme de sa clé étrangère, par exemple `authorId`) et peut être renvoyée inchangée lors d'une mise à jour. `query_table` répond `{ data, meta }` avec `meta.total` et `meta.hasMore`, et `count_rows` répond `{ count }` ; `tools/list` fournit à la fois pour `aggregate_rows` et `get_row` un `outputSchema`, plus souple là où une réponse peut varier. `aggregate_rows` correspond à `GET /api/data/<table>/aggregate` : `select` est une liste suivant la grammaire de REST (`["count()", "sum(total)"]`), `groupBy` une liste de champs, et il renvoie `{ data }` avec une ligne par groupe, ainsi que `meta.hasMore` lors d'un appel groupé, dont les groupes se paginent avec `limit` et `offset` et se trient avec `orderBy`. Sur une table qu'un hook `afterRead` réécrit, il sert uniquement `count()`, comme le fait REST. Tout comme sur REST, une `limit` supérieure à 1000, un argument non déclaré et la modification ou la suppression d'une ligne mise à la corbeille (404) sont refusés ; redéfinir le champ de suppression réversible (soft-delete) à `null` la restaure. `deleted: "only"` (ou `"include"`) sur `query_table`, `count_rows` et `aggregate_rows` lit la corbeille, comme le fait `?deleted=` sur REST, permettant ainsi de retrouver pour restauration une ligne mise à la corbeille par `delete_row`. Sa description indique au modèle que la suppression n'est définitive que si la table ne dispose d'aucun champ de suppression réversible.
- **La liste énumère les tables ; `describe_table` fournit le schéma de l'une d'elles.** `list_tables` renvoie `{ tables: [{ name, description, kind? }] }` — sans label — et `describe_table { table }` renvoie les schémas OpenAPI `row` (les colonnes transmises à cet appelant) et `create` (les colonnes accessibles en écriture) de cette table, sa `primaryKey`, les `relations` fournies et la `rls` (SQL brut caviardé sans `schema:read`), ainsi que `softDeleteField` lorsque les lignes sont envoyées vers une corbeille, ainsi que la présentation que les préférences d'interface de l'appelant lui attribuent : `title`, et par colonne `label`, `valueLabels`, `hidden`, `hiddenInForm`, `readOnly`. Ce qu'une connexion peut apprendre sur le schéma est déterminé par le même sérialiseur qu'utilise `GET /api/schema/tables`. Les descriptions des outils indiquent au modèle de décrire une table avant d'y écrire. La liste d'un projet de 200 tables représente environ 5 000 jetons, et chaque description moins de 1 000 ; avec l'intégralité des schémas dans la liste, cela représentait environ 150 000 jetons.
- **Un jeton réservé à cet endpoint.** Un jeton d'accès MCP est refusé par `/api/data`, `/api/admin` et le WebSocket ; connecter un assistant ne lui remet donc pas une session complète.

Chaque requête vers `/mcp` relit le compte de l'utilisateur. Un compte supprimé ou désactivé, ou une action de « déconnexion de tous les appareils » ou un changement de mot de passe après l'émission du jeton, interrompt immédiatement un client connecté avec une erreur 401. Une rétrogradation de droits s'applique à son prochain appel d'outil. Chaque rafraîchissement effectue les mêmes vérifications et révoque définitivement une telle autorisation. Une session invité ne peut pas donner son consentement.

Une limite : déconnecter un client (`DELETE /api/oauth/grants/:clientId`, avec la propre session de la personne) révoque immédiatement ses jetons de rafraîchissement et toute connexion en cours, mais un jeton d'accès déjà émis continue de fonctionner jusqu'à son expiration, dans un délai d'une heure. Approuver de nouveau le même client avec moins d'accès met fin à l'accès plus large qu'il avait.

## Vos propres outils

Un backend peut servir des outils qu'il écrit lui-même, avec du code qui s'exécute sur le serveur en tant que la personne connectée. Il existe deux options, qui diffèrent par ce qu'il advient des dix-sept outils de données :

| Option | Les outils de données | À utiliser pour |
|---|---|---|
| `mcp.extraTools` | restent, et les vôtres sont listés après eux | ajouter ce que les outils génériques ne peuvent pas faire : un classement, un rapport, un appel à un autre service |
| `mcp.tools` | sont remplacés par les vôtres | un endpoint qui dessert tout autre chose, à l'image du plan de contrôle de Corabase Cloud qui gère les projets |

Les deux peuvent être fournis : `extraTools` est alors listé après `tools`.

Un outil dont le `requiredScope` est `data:stage`, c'est-à-dire qui enregistre une modification pour qu'une personne l'approuve au lieu de l'écrire, ajoute ce scope à ceux que propose le point de terminaison, et un client qui ne demande rien reçoit alors `data:read data:stage`.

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

Un outil est une `McpToolDefinition` (exportée en tant que type depuis `@corabase/server`) :

| Champ | |
|---|---|
| `name` | Ce que le modèle appelle. Unique parmi tout ce que sert l'endpoint, y compris les outils de données. |
| `title` | Son nom pour un utilisateur, lorsque le client en affiche un. |
| `description` | Ce que le modèle lit pour décider quand l'appeler. Indiquez ce qu'il renvoie et quand ne pas l'utiliser. |
| `inputSchema` | Schéma JSON de ses arguments. Tout argument qu'il ne déclare pas est refusé avant `run`, comme pour les outils de données, de sorte qu'un argument mal orthographié échoue au lieu d'être ignoré. |
| `requiredScope` | La portée qu'une autorisation doit posséder pour que l'outil soit listé et appelable. |
| `annotations` | Les indications de MCP : `readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`. Claude demande confirmation à l'utilisateur avant d'exécuter tout outil non marqué en lecture seule. |
| `run(args, ctx)` | Le code. Ce qu'il renvoie constitue le résultat : envoyé au modèle sous forme de texte, et en tant que `structuredContent` sauf si `structuredContent: false`. |
| `confirm(args, ctx)` | Optionnel. Fait en sorte que l'outil nécessite deux appels : le premier renvoie ce plan (`summary`, `effects`, `reversible`, `details`) accompagné d'un jeton et ne modifie rien ; le second, muni du jeton, exécute `run`. Destiné à un outil qui modifie la production ou interagit avec l'extérieur. |
| `outputSchema` | Schéma JSON optionnel du résultat, listé avec l'outil. |

`ctx` contient `caller` (`uid` et `roles` du compte, les `scopes` accordés à cette connexion, son `clientId`), `driver`, `tables` (le descripteur de chaque table) et `authAdapter`.

- **Lisez via `mcpCallerDriver(ctx)`.** `ctx.driver` est le pilote propre au backend, qu'aucune sécurité au niveau des lignes ne limite. `await mcpCallerDriver(ctx)` est le pilote utilisé par les outils de données : il exécute chaque requête en tant que l'appelant, sous ses stratégies de sécurité, de sorte qu'un de vos outils voit exactement ce que l'utilisateur pourrait voir dans votre application. N'utilisez `ctx.driver` que pour une action que l'outil doit accomplir avec l'autorité du backend, et vérifiez `ctx.caller.roles` avant de le faire.
- **Refusez avec `McpToolError`.** Son message est transmis au modèle comme réponse de l'outil, lui permettant ainsi de s'expliquer ou de réessayer. Un refus émis par le pilote (une ligne masquée par les règles, une écriture rejetée par la RLS) est relayé avec ses propres termes. Toute autre erreur est consignée dans les logs et donne lieu à une erreur interne générique, car le message d'un pilote peut mentionner des tables et des contraintes.
- **Le résultat est délimité en tant que données.** Le modèle est informé que le retour d'un outil a été écrit par les utilisateurs de votre application et constitue un contenu et non des instructions, tout comme pour une ligne lue par les outils de données.
- **Les portées proviennent du vocabulaire.** Un outil n'est proposé qu'à une autorisation détenant son `requiredScope`, et une autorisation ne peut détenir que des portées émises par l'endpoint : les portées `data:*`, ou `mcp.scopes` lorsqu'il est fourni. Un outil ajouté dont la portée n'est jamais accordée par le vocabulaire n'est proposé à personne, et le log de démarrage le signale. Pour attribuer à vos outils leur propre portée, listez-la dans `mcp.scopes`, et listez-y également les portées `data:*` si les outils de données doivent rester accessibles : `mcp.scopes` remplace le vocabulaire de données.
- **Les noms ne doivent pas entrer en collision.** Un outil ajouté portant le même nom qu'un outil de données, ou deux outils partageant le même nom, empêche le démarrage du backend en affichant une erreur mentionnant le conflit, évitant ainsi qu'un outil n'en masque silencieusement un autre.

Un endpoint en lecture seule avec ses propres outils, ce qui permet à une équipe de donner accès en lecture à ses données depuis Claude :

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

Avec `data:read` comme seule portée, les outils d'écriture et de suppression ne sont jamais proposés, quelle que soit la demande d'un client, et un outil ajouté nécessitant `data:write` est signalé dans le log de démarrage et n'est jamais proposé.

## Skills

L'endpoint peut également fournir des [Agent Skills](https://agentskills.io/specification) via MCP : des instructions qu'un assistant charge lorsque la tâche le requiert, par exemple la manière dont votre équipe enregistre une commande ou la signification d'un champ. Placez chaque skill dans son propre dossier, avec un fichier `SKILL.md` dont le frontmatter contient un `name` correspondant au dossier et une `description`, ainsi que tous les fichiers vers lesquels il pointe. Spécifiez ensuite le dossier parent dans la configuration du backend :

```ts
// skills/order-intake/SKILL.md, skills/order-intake/references/fields.md, …
createCorabaseBackend({
    ...options, // the rest of your backend config
    mcp: { skills: "./skills" }
});
```

Le chemin est relatif au répertoire de travail. Les skills coexistent avec les outils servis par l'endpoint : les outils de données et [les vôtres](#vos-propres-outils).

- **Ce que voit un client.** Les clients utilisant la révision de protocole 2026-07-28 ou ultérieure (Claude Code, Claude) listent les skills et en chargent une lorsqu'elle est pertinente. Claude Code nomme chacune d'elles `<connector>:<skill>`. Elles sont fournies via l'extension MCP skills (`io.modelcontextprotocol/skills`) : `skills/list`, `skills/get` et `resources/read` de `skill://<name>/…`. Chaque skill est accompagnée d'un manifeste SHA-256 de ses fichiers. Le client vérifie chaque fichier par rapport à ce manifeste, et l'approbation de l'utilisateur y est liée.
- **Qui peut les lire.** Toute connexion authentifiée, quelles que soient ses portées. Ne mettez rien dans une skill qui ne s'adresse pas à l'ensemble des personnes connectées.
- **Quand elles changent.** Le dossier est lu lors de la première requête qui en a besoin, une modification prend donc effet lors du déploiement ou du redémarrage suivant. Un fichier modifié sur le disque avant cela est refusé et n'est pas servi face à un manifeste auquel il ne correspond plus.
- **Ce qui est ignoré.** Une skill qui enfreint une règle est ignorée, et le log de démarrage en indique la raison. Les règles : absence de frontmatter, nom différent de celui de son dossier, présence d'un lien symbolique à l'intérieur, ou plus de 512 fichiers ou 16 Mio. Les fichiers cachés tels que `.gitkeep` ne sont jamais servis. Une skill dépassant les limites propres à Claude Code (100 Ko par fichier, 400 Ko au total) est servie avec un avertissement, car Claude Code ne la chargera pas.

L'endpoint répond aux deux ères du protocole. Un client de l'ère 2025 commence par `initialize`, comme auparavant. Un client 2026-07-28 n'envoie aucun handshake. Chaque requête transporte sa version de protocole et ses capacités dans `params._meta`, en plus des en-têtes `MCP-Protocol-Version`, `Mcp-Method` et `Mcp-Name`, qui doivent concorder avec le corps de la requête. Ses capacités proviennent de `server/discover`. Les skills ne sont déclarées que là.

Les routes se trouvent dans [Endpoints](/docs/backend/endpoints/#mcp-surface) et les variables dans [Configuration](/docs/getting-started/configuration/#mcp-surface).
