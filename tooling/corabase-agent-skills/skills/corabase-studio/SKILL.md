---
name: corabase-studio
description: Guide for using and customizing the Corabase Studio developer tools layer. Use this skill when the user needs help with Studio dev tools (SQL/JS/RLS/Storage/Cron/Schema Visualizer/Branches/API Explorer/Logs), admin modes (cms/studio), Studio home page customization, bridge hooks, or Studio configuration. Studio is NOT the CMS — the CMS lives in @corabase/cms.
---

# Corabase Studio

Corabase Studio (`@corabase/studio`) is the developer tools layer for Corabase. It provides 15 built-in tools — Tables, SQL Console, JS Console, RLS Editor, Storage browser, Cron Jobs manager, Schema Visualizer, Branches manager, Backups, Database, API Explorer, Webhooks, Logs Explorer, Roles, and API Keys — accessible via the "Studio" mode toggle in the sidebar or standalone via `<CorabaseStudioApp />`.

## Overview

- **15 built-in dev tools** — all lazy-loaded and code-split so they don't impact initial bundle size
- **StudioHomePage** — customizable landing page with tool cards grouped by section
- **Studio Bridge** — hooks that connect Studio tools to CMS data (collections, navigation, side panels)

## Admin Modes (Bi-State)

> **IMPORTANT FOR AGENTS:** The Studio uses a **bi-state** mode system: `"cms"` | `"studio"`. It is NOT `"developer"` / `"editor"`, and there is no `"settings"` mode — the union carried one briefly, nothing set it and nothing read it, and it is gone. These two are the only valid values.

The admin mode is controlled by `AdminModeController` and persisted in `localStorage` under the key `corabase-admin-mode`. Default mode is `"cms"`. A browser that used the panel before 0.17.0 still holds `"content"`; it is migrated on read.

### Mode Values

| Mode | Description | Navigation Shows |
|------|-------------|------------------|
| `"cms"` | Clean CMS experience for editing data. Default mode. | Collections + admin entries (Users/Roles) |
| `"studio"` | Developer tools and schema management. | Dev tool views + admin entries (Users/Roles) |

### Mode Controller API

```typescript
import { useAdminModeController } from "@corabase/app";

interface AdminModeController {
    mode: "cms" | "studio";
    setMode: (mode: "cms" | "studio") => void;
}

// Usage in a component
function MyComponent() {
    const adminModeController = useAdminModeController();

    // Check current mode
    if (adminModeController.mode === "studio") {
        // Show developer UI
    }

    // Switch modes
    adminModeController.setMode("cms");
}
```

### Drawer Mode Switch

When `<CorabaseStudio>` is registered, the drawer automatically renders a segmented **CMS / Studio** toggle. Clicking "CMS" sets mode to `"cms"` and navigates to the base path. Clicking "Studio" sets mode to `"studio"` and navigates to `/s`.

## Effective Role Simulation

> **IMPORTANT FOR AGENTS:** The hook is called `useEffectiveRoleController()`, NOT `useEffectiveRole()`.

In Studio mode, developers can select an "effective role" to preview the application as a specific role would see it. The role is persisted in `localStorage` under `rebase-effective-role`.

```typescript
import { useEffectiveRoleController } from "@corabase/app";

interface EffectiveRoleController {
    effectiveRole: string | null;
    setEffectiveRole: (role: string | null) => void;
}

// Usage
function RoleSimulator() {
    const { effectiveRole, setEffectiveRole } = useEffectiveRoleController();

    // Set a role to simulate
    setEffectiveRole("editor");

    // Clear simulation (back to actual role)
    setEffectiveRole(null);
}
```

## Studio Dev Tools

The Studio ships 15 built-in dev tools, all **lazy-loaded** (code-split) so they don't impact the initial bundle. Heavy dependencies (Monaco, `@xyflow/react`, `dagre`, `pgsql-ast-parser`) are only loaded when a tool is visited.

### Tool Reference

| Tool Key | Component | Name | Group | Icon | Description |
|----------|-----------|------|-------|------|-------------|
| `"tables"` | `TableEditorView` | Tables | Database | `Table` | Per table: Data (owner reads with paging, filters, FK links, CSV import/export, "Read as" an API user), Structure (columns, indexes, constraints, triggers), Policies, Relations, Stats, Settings, and View SQL; the list switches to a Diagram of the whole schema. Deep links: `/tables?table=schema.name&tableTab=policies`, `/tables?tablesView=diagram` |
| `"sql"` | `SQLEditor` | SQL Console | Database | `terminal` | Execute raw SQL queries against the database |
| `"js"` | `JSEditor` | JS Console | Compute | `code` | Run JavaScript with the Corabase SDK in a live sandbox |
| `"rls"` | `RLSEditor` | RLS Policies | Database | `ShieldCheck` | Configure Row Level Security for fine-grained data access |
| `"storage"` | `StorageView` | Storage | Storage | `HardDrive` | Browse, upload, and manage files and declarative storage policies |
| `"cron"` | `CronJobsView` | Cron Jobs | Compute | `Clock` | Monitor and manage scheduled background tasks |
| `"schema-visualizer"` | `SchemaDiagramView` | Schema Visualizer | Database | `Network` | ERD of the declared tables plus, where `/api/admin/db` is served, the catalog's other tables and foreign keys. With `"tables"` registered it is hidden from navigation (the diagram is a mode of the Tables view); its route still works |
| `"branches"` | `BranchesView` | Branches | Database | `GitBranch` | Create and manage isolated database copies for development |
| `"backups"` | `BackupsView` | Backups | Database | `Database` | Browse and download database backups |
| `"api"` | `ApiExplorer` | API Explorer | API | `BookOpen` | Interactive API documentation with live request testing |
| `"webhooks"` | `WebhooksView` | Webhooks | API | `Webhook` | Configure and test database webhooks triggered on row changes |
| `"logs"` | `LogsExplorer` | Logs Explorer | Database | `Activity` | Real-time system, query, and authentication logs |
| `"roles"` | `RolesView` | Roles | Access Control | `Shield` | The roles users hold and the scopes each grants: the declared ones, read-only, and the ones made at runtime, which it creates, edits and deletes. Accounts are the users collection, not a Studio tool. `"users"`, its old name, still works with a console warning, and `/users` redirects to `/roles` |
| `"api-keys"` | `ApiKeysView` | API Keys | Access Control | `KeyRound` | Create and manage scoped service API keys |

> **IMPORTANT FOR AGENTS:** There is no `"schema"` tool. The Studio's visual collection editor was removed: a table's schema is `defineTable` in `backend/schema/`, and its admin layout is `customizeTable` in `frontend/src/cms/` plus `ui-config.json`. Edit those files; do not look for an editor to drive. A database-first project with no `backend/schema` uses the **Tables** tool, which runs the DDL against the database itself.

### Enabling/Disabling Tools

By default, **all 15 tools** are enabled. Use the `tools` prop on `<CorabaseStudio>` to selectively enable a subset:

```tsx
// Enable all tools (default behavior — both are equivalent)
<CorabaseStudio />
<CorabaseStudio tools={undefined} />

// Enable only specific tools
<CorabaseStudio tools={["sql", "rls", "storage"]} />

// Enable everything except branches
<CorabaseStudio tools={["tables", "sql", "js", "rls", "storage", "cron", "schema-visualizer", "backups", "database", "api", "webhooks", "logs", "roles", "api-keys"]} />
```

The `tools` prop accepts an array of tool key strings:

```typescript
type ToolKey = "tables" | "sql" | "js" | "rls" | "storage" | "cron"
    | "schema-visualizer" | "branches" | "backups" | "database" | "api" | "webhooks" | "logs" | "roles" | "api-keys"
    | "users"; // old name of "roles": still accepted, warns once

// Default when tools is undefined:
const DEFAULT_TOOLS: ToolKey[] = [
    "tables", "sql", "js", "rls", "storage", "cron", "schema-visualizer",
    "branches", "backups", "database", "api", "webhooks", "logs", "roles", "api-keys"
];
```

### Individual tools are not importable

`@corabase/studio` exports **only** `CorabaseStudio`, `CorabaseStudioApp` (the
Studio on its own, with no `<CorabaseCMS>`), `StudioHomePage` and the
Studio Bridge re-exports (below). The
tools (SQLEditor, JSEditor, RLSEditor,
StorageView, …) are lazy-loaded inside `CorabaseStudio.tsx` and deliberately not
re-exported, so that importing the Studio does not pull every tool into the
bundle.

> **WARNING FOR AGENTS:** Do NOT write a deep import such as
> `@corabase/studio/components/SQLEditor/SQLEditor`. It resolves inside this
> repository and fails for every installed consumer: the package's `exports`
> map contains `"."` and `"./package.json"` only, and the published `dist/` is a
> single bundle with no per-component file behind such a path. Mount
> `<CorabaseStudio>` and let it load the tool.

## Frontend Composition

The Studio is mounted using the declarative composition API. Under the `<Corabase>` provider, `<CorabaseAuth>`, `<CorabaseCMS>` and `<CorabaseStudio>` are purely declarative — they **render nothing** and only register configuration into the registry (`CorabaseRegistryController`, read with `useCorabaseRegistry()`). `<CorabaseShell>` then reads the registry and builds the actual UI.

```tsx
import { useCorabaseAuthController, CorabaseAuth } from "@corabase/app";
import { Corabase } from "@corabase/app";
import { CorabaseCMS, CorabaseShell } from "@corabase/cms";
import { useDataEnhancementPlugin } from "@corabase/plugin-ai";
import { CorabaseStudio } from "@corabase/studio";
import React from "react";
import { createCorabaseClient } from "@corabase/client";
import { tableCustomizations } from "./cms";

// `cora dev` injects VITE_API_URL with the port it bound (derived from the
// project path, not a fixed 3001); a deployed build serves the API same-origin.
const API_URL = import.meta.env.VITE_API_URL;

// Module scope: inside a component, StrictMode builds a second client in development.
const corabaseClient = createCorabaseClient({ baseUrl: API_URL });

export function App() {
    const authController = useCorabaseAuthController({ client: corabaseClient });
    const dataEnhancementPlugin = useDataEnhancementPlugin();

    return (
        <Corabase client={corabaseClient} authController={authController} plugins={[dataEnhancementPlugin]}>
            <CorabaseAuth/>
            <CorabaseCMS tableCustomizations={tableCustomizations} collectionEditor={true}/>
            <CorabaseStudio tools={undefined} />
            <CorabaseShell title="My App"/>
        </Corabase>
    );
}
```

### Props are optional

Every `CorabaseStudioConfig` prop is optional, so `<CorabaseStudio/>` alone type-checks
and registers every built-in tool; `tools={undefined}` is
the same thing spelled out.

### Key Components

| Component | Package | Purpose | Renders UI? |
|-----------|---------|---------|-------------|
| `<Corabase>` | `@corabase/app` | Root provider (client, auth, user management, plugins) | Yes (providers) |
| `<CorabaseAuth>` | `@corabase/app` | The sign-in gate (its screen is the `auth.login` slot) | No — registers into registry |
| `<CorabaseCMS>` | `@corabase/cms` | CMS config (collections, views, editor) | No — registers into registry |
| `<CorabaseStudio>` | `@corabase/studio` | Studio config (tools, your own tools) | No — registers into registry |
| `<CorabaseShell>` | `@corabase/cms` | App shell (drawer, navigation, routes, layout) | Yes — the actual UI |

## Replacing built-in parts: part slots

Every part the admin draws on its own sits in a **part slot**: you put your
component there with the same `{ slot, Component }` entry every slot takes,
in `<Corabase slots>`. Your component is handed the part's props, typed by the
slot's name (`SlotComponentProps<"auth.login">` from `@corabase/cms`), and
`OriginalComponent`, the part it stands in for: render it to wrap the part,
leave it out to replace it.

```tsx
import { Corabase } from "@corabase/app";
import type { AnySlotContribution, SlotComponentProps } from "@corabase/cms";
import { MyAppBar } from "./MyAppBar";

// Wraps the built-in login screen with a banner above it.
function BrandedLogin({ OriginalComponent, ...props }: SlotComponentProps<"auth.login">) {
    return (
        <div className="custom-login-wrapper">
            <div className="branding">Welcome to My Enterprise App</div>
            <OriginalComponent {...props} />
        </div>
    );
}

const slots: AnySlotContribution[] = [
    // Replaces the app bar: MyAppBar never renders OriginalComponent.
    { slot: "shell.app-bar", Component: MyAppBar },
    { slot: "auth.login", Component: BrandedLogin }
];

<Corabase client={corabaseClient} slots={slots}>
    {/* your app */}
    …
</Corabase>
```

**Replacing with a copy of the built-in.** To start from the original rather
than from nothing, copy the default component's source and put the copy in the
slot: every part except `collection.view`, `row.detail`, `studio.home` and the
home page's drag-and-drop compiles with `@corabase/cms` / `@corabase/app`
imports only. Which component and file each slot maps to, and what to do for
the four, is in the `corabase-customize-admin` skill ("Copying a built-in
part").

**The app's and a table's compose.** A part drawn inside a collection also
takes components from the table's `slots` in its `customizeTable`, applied on
top of the app's: a table component that renders `OriginalComponent` wraps
whatever the app made of the part (the app's component when there is one, the
built-in otherwise); one that leaves it out replaces both.

### The part slots

#### Drawn once for the app
These take components from `<Corabase slots>` and plugins.

- `"shell.app-bar"` — The header bar at the top of the page.
- `"shell.drawer"` — The collapsible main sidebar drawer.
- `"navigation.item"` — Sidebar navigation link.
- `"navigation.group"` — Sidebar navigation group header.
- `"home.page"` — The landing page of the CMS (content mode).
- `"home.collection-card"` — Individual collection link card on the home page.
- `"studio.home"` — The landing page of Studio.
- `"auth.login"` — The login screen.

#### Drawn inside a collection
These take components from `<Corabase slots>` (every collection) and from a
table's own `slots` (that collection only, on top).

- `"collection.view"` — The container view for the collection.
- `"collection.table"` — The default tabular data view.
- `"collection.card"` — Individual card wrapper.
- `"collection.empty-state"` — View shown when a collection is empty, or nothing matches.
- `"collection.action-bar"` — Toolbar actions header.
- `"collection.filter-field"` — The per-property filter input.
- `"row.form"` — The row's form.
- `"form.action-bar"` — Form action button bar.
- `"row.detail"` — Read-only detail view.
- `"row.side-panel"` — Side panel wrapper.
- `"row.preview"` — Reference / relation preview chip.
- `"row.missing-reference"` — Placeholder when a relation references a deleted/non-existent row.

> **IMPORTANT FOR AGENTS:** before 1.0 these were the `components` override
> map (`"Shell.AppBar"`, `"Entity.Form"`, `wrap: true`, …) and the element props
> `appBar`, `drawer`, `homePage` and `loginView`. None of them exists in 1.0;
> `cora upgrade` rewrites a project's uses into slots and lists what it could
> not.

## CorabaseCMS Configuration

`<CorabaseCMS>` accepts the full `CorabaseCMSConfig`:

```typescript
interface CorabaseCMSConfig {
    tableCustomizations?: readonly TableCustomization[]; // the customizations from frontend/src/cms, one per table
    externalCollections?: readonly AdminCollection[];    // Firestore collections and other non-Corabase sources
    tables?: readonly TableDescriptor[];                 // embedding and tests: render these instead of the served tables
    uiConfig?: { tables?: { [slug: string]: object } };
    views?: AppView[] | AppViewsBuilder;
    rowViews?: RowCustomView[];
    collectionViews?: CollectionCustomView[];  // view modes, opted into by customizeTable's customViews
    rowActions?: RowAction[];
    navigationGroupMappings?: NavigationGroupMapping[];
    collectionEditor?: boolean | CollectionEditorOptions;
    basePath?: string;                        // URL prefix when not mounted via a router basename
}
```

`plugins` is a prop of `<Corabase>`, not of `<CorabaseCMS>`.

### Collection Editor Options

```typescript
interface CollectionEditorOptions {
    /** Auth token for schema-editor API calls. Falls back to authController.getAuthToken. */
    getAuthToken?: () => Promise<string | null>;
    /** Mark the editor as read-only (disable mutations). */
    readOnly?: boolean;
    /** Suggested base paths shown when creating new collections. */
    pathSuggestions?: string[];
}
```

What a save does: schema facts become `TablePatch` edits written into
`backend/schema/<table>.ts`; presentation becomes UI preferences
(`frontend/src/cms/ui-config.json` in development, `cora.ui_preferences` on a
deployment). The composition order in the panel is: the table as served →
`tableCustomizations` → `uiConfig` (the JSON file) → workspace preferences →
the user's own. `cora build` ships `ui-config.json` in the bundle
(`entry.uiConfig`), so MCP views and `describe_table` show the same labels,
order and hidden columns. Keep `uiConfig={uiConfig}` on `<CorabaseCMS>`
(`cora verify` warns `cms-ui-config-not-mounted` otherwise).

- **Import an existing table**: a table the database has and `backend/schema`
  does not declare can be adopted from the editor
  (`GET /api/admin/schema-editor/unmapped-tables`). The file is written from
  the database's own description; adoption plans no DDL and never lowers the
  table's RLS posture (RLS off or no policies → `rls: "admin-only"`). A table
  without a primary key cannot be adopted.
- **Firestore collections** are editable in development: a save rewrites the
  `defineFirestoreCollection({...})` call in `frontend/src/cms` in place;
  read-only in production. Deleting one is a code change (file +
  `externalCollections` entry).
- **A file changed on disk** since the editor read it answers 409
  `SCHEMA_EDIT_STALE_FILE` and writes nothing: reload and redo the edit.
  `replaceRule` and `removeRule` take an `expected` rule and answer the same when
  another one is at that index now. A live edit changes the default database
  only; for a table on another one, save to source and restart.
- A change to a table's rules is enforced in the same live apply, or reported
  `policies: "deferred" | "failed"` ("Rules saved to source; they take effect
  on the next deploy.").

### Navigation Group Mappings

Control how collections and views are grouped in the sidebar and home page:

```typescript
interface NavigationGroupMapping {
    name: string;           // Group header display name
    entries: string[];      // Collection slugs or view paths
    icon?: string;          // Lucide icon name for the group header
    collapsedByDefault?: boolean | {
        drawer?: boolean;   // Collapse in sidebar
        home?: boolean;     // Collapse on home page
    };
}

// Usage
<CorabaseCMS
    tableCustomizations={tableCustomizations}
    navigationGroupMappings={[
        { name: "Content", entries: ["posts", "pages", "media"] },
        { name: "Commerce", entries: ["products", "orders"], collapsedByDefault: { drawer: true } },
    ]}
/>
```

## CorabaseStudio Configuration

`<CorabaseStudio>` accepts the full `CorabaseStudioConfig`:

```typescript
interface CorabaseStudioConfig {
    tools?: ("tables" | "sql" | "js" | "rls" | "storage" | "cron"
        | "schema-visualizer" | "branches" | "backups" | "database" | "api" | "webhooks" | "logs" | "roles" | "users" | "api-keys")[];
    devViews?: AppView[];  // Your own Studio tools, added beside the built-in ones
}
```

## StudioHomePage Customization

The `StudioHomePage` component is the default landing page for Studio mode. It renders tool cards organized by section. It can be customized through props:

```typescript
interface StudioHomePageProps {
    additionalActions?: React.ReactNode;       // Toolbar actions at the top
    additionalChildrenStart?: React.ReactNode;  // Content before tool sections
    additionalChildrenEnd?: React.ReactNode;    // Content after tool sections
    sections?: HomePageSection[];               // Extra sections after tools
    hiddenGroups?: string[];                    // Tool section labels to hide (e.g. "Compute")
}

interface HomePageSection {
    key: string;             // Unique key
    title: string;           // Section header text
    children: React.ReactNode; // Arbitrary content
}
```

### Built-in Home Page Sections

The default `StudioHomePage` builds its sections from the Studio views actually
registered (each view's `group`), so a card exists only when its route does. With
every tool enabled:

| Section | Tools |
|---------|-------|
| Database | Tables, SQL Console, RLS Policies, Schema Visualizer, Branches, Backups, Logs Explorer |
| Compute | JS Console, Cron Jobs |
| Storage | Storage |
| API | API Explorer, Webhooks |
| Access Control | Roles, API Keys |

Sections follow that order; a `devViews` group not in it is appended after, and
a view with no `group` lands in "Tools".

### Custom Home Page Examples

Studio's landing page is the `studio.home` part slot. A component there is
handed `OriginalComponent`, the built-in `StudioHomePage`:

**Add extra sections:**
```tsx
function StudioHomeWithAnalytics() {
    return (
        <StudioHomePage
            sections={[
                {
                    key: "analytics",
                    title: "Analytics",
                    children: <AnalyticsDashboard />,
                },
            ]}
        />
    );
}

<Corabase client={corabaseClient} slots={[{ slot: "studio.home", Component: StudioHomeWithAnalytics }]}>…</Corabase>
```

**Add action buttons:**
```tsx
function StudioHomeWithExport() {
    return <StudioHomePage additionalActions={<Button onClick={exportAll}>Export All Data</Button>}/>;
}
```

**Completely replace the home page:** put `MyCustomStudioHome` in the slot
instead: `{ slot: "studio.home", Component: MyCustomStudioHome }`.

## Custom Login View

The login screen is the `auth.login` part slot. Put your own screen there to
replace the default login UI; it is handed `authController` (and the shell's
`logo` and `logoDark`), and `OriginalComponent`, the built-in `LoginView`:

```tsx
<Corabase client={corabaseClient} authController={authController} slots={[{ slot: "auth.login", Component: MyCustomLoginPage }]}>
    <CorabaseAuth />
    <CorabaseCMS tableCustomizations={tableCustomizations} />
    <CorabaseStudio />
    <CorabaseShell title="My App" />
</Corabase>
```

`<CorabaseAuthGate>` (inside `<CorabaseShell>`) draws it until a user is signed in.

## Custom Views

Custom React views are described with the `AppView` interface:

```typescript
interface AppView {
    slug: string;                    // URL path segment
    name: string;                    // Display name
    description?: string;            // Optional description (Markdown)
    icon?: string | React.ReactNode; // Lucide icon name or custom element
    hideFromNavigation?: boolean;    // Hide from sidebar (still accessible by URL)
    group?: string;                  // Navigation group name
    pinToBottom?: boolean;           // Sink this view's group to the bottom of the drawer
    view: React.ReactNode | React.ComponentType; // Element, or a component rendered on visit
    nestedRoutes?: boolean;          // Enable nested routing (slug/*)
    roles?: string[];                // Only show to users with at least one matching role
}
```

A view passed to `<CorabaseStudio devViews={[…]}>` is a Studio tool, shown in Studio mode. Custom top-level views for the CMS (content mode) are added through the `views` prop on `<CorabaseCMS>`. They can also be contributed by plugins via `plugin.views`.

```tsx
// Static array
<CorabaseCMS
    tableCustomizations={tableCustomizations}
    views={[
        { slug: "dashboard", name: "Dashboard", icon: "LayoutDashboard", view: <Dashboard /> },
        { slug: "audit-log", name: "Audit Log", icon: "ScrollText", view: <AuditLog />, roles: ["admin"] },
    ]}
/>

// Builder function (role-aware, async-capable)
<CorabaseCMS
    tableCustomizations={tableCustomizations}
    views={({ user, authController, data }) => [
        { slug: "dashboard", name: "Dashboard", icon: "LayoutDashboard", view: <Dashboard /> },
        ...(user?.roles?.includes("analyst")
            ? [{ slug: "reports", name: "Reports", icon: "FileText", view: <Reports /> }]
            : []),
    ]}
/>
```

> **IMPORTANT FOR AGENTS:** The `roles` field on `AppView` provides declarative role filtering — the view is excluded entirely (not just hidden from nav) if the user lacks a matching role. Use `roles` for simple access control and the builder function for dynamic/async cases. Both approaches compose.

## CollectionPanel Component

`CollectionPanel` is a high-level wrapper for embedding collection views inside custom pages (dashboards, home pages, entity detail views):

```typescript
import { CollectionPanel } from "@corabase/cms";

type CollectionPanelProps = {
    collection: AdminCollection | string;   // Its name ("tasks") or the collection as a value
    path?: string;                          // A subcollection's full path, where the rows live
    title?: string | false;                 // Title above the collection (false = hide)
    viewMode?: ViewMode;                    // Force view mode (table, card, etc.)
    where?: FilterValues<string>;           // Which rows it holds, as useRows' where
    orderBy?: string | [string, "asc" | "desc"]; // "field:desc" or ["field", "desc"]
    toolbar?: "full" | "compact" | "none" | React.ReactElement;
    renderRowActions?: (row: Record<string, unknown>, id: string) => React.ReactNode; // Your JSX on every row
    limit?: number;                         // Max entities to display
    updateUrl?: boolean;                    // Sync filter/sort with URL (default: false)
    openRowMode?: "side_panel" | "full_screen" | "split" | "dialog";
    className?: string;                     // Container CSS class
    collectionOverrides?: Partial<AdminCollection>; // Additional overrides
};
```

### Usage Examples

```tsx
import { CollectionPanel } from "@corabase/cms";

function MyDashboard() {
    return (
        <div>
            {/* Simple usage */}
            <CollectionPanel collection="tasks" title="Pending Tasks" />

            {/* With overrides */}
            <CollectionPanel
                collection="clients"
                viewMode="table"
                limit={10}
                orderBy="createdAt:desc"
                collectionOverrides={{
                    defaultFilter: { status: ["!=", "completed"] }
                }}
            />

            {/* Hide title, custom open mode */}
            <CollectionPanel
                collection="orders"
                title={false}
                openRowMode="dialog"
            />
        </div>
    );
}
```

> **IMPORTANT FOR AGENTS:** `CollectionPanel` defaults `updateUrl` to `false` so embedded panels don't hijack the browser URL. If you need URL sync, explicitly set `updateUrl={true}`.

## Studio Bridge Hooks

The Studio Bridge provides CMS capabilities to Studio components. When CMS is present, real implementations are injected. When CMS is absent, noop defaults ensure Studio works standalone.

### Bridge Interface

```typescript
interface StudioBridge {
    collectionRegistry: CollectionRegistryController;
    schemaEditing: StudioSchemaEditing;   // { available, updateCollection(id, patch) }
    sidePanelController: SidePanelController;
    urlController: UrlController;
    navigationState: NavigationStateController;
    breadcrumbs: BreadcrumbsController;
    capabilities: StudioCapabilities;     // { codebase: boolean }
}
```

### Bridge Hook Reference

| Hook | Return Type | Description |
|------|-------------|-------------|
| `useStudioCollectionRegistry()` | `CollectionRegistryController` | Access registered collections from Studio |
| `useStudioSidePanelController()` | `SidePanelController` | Open/close entity side panels from Studio |
| `useStudioUrlController()` | `UrlController` | Build URLs and navigate from Studio |
| `useStudioNavigationState()` | `NavigationStateController` | Access navigation state from Studio |
| `useStudioBreadcrumbs()` | `BreadcrumbsController` | Set breadcrumbs from Studio tools |

All bridge hooks are exported from `@corabase/studio` (re-exported from `@corabase/app`):

```typescript
import {
    useStudioCollectionRegistry,
    useStudioSidePanelController,
    useStudioUrlController,
    useStudioNavigationState,
    useStudioBreadcrumbs
} from "@corabase/studio";
```

### BreadcrumbsController

```typescript
interface BreadcrumbEntry {
    title: string;
    url: string;
    id?: string;
}

interface BreadcrumbsController {
    breadcrumbs: BreadcrumbEntry[];
    set: (props: { breadcrumbs: BreadcrumbEntry[] }) => void;
}
```

### StudioBridgeProvider (Advanced)

For custom wiring, use `StudioBridgeProvider` to inject CMS capabilities:

```tsx
import { StudioBridgeProvider } from "@corabase/studio";

<StudioBridgeProvider value={{
    collectionRegistry: useCollectionRegistryController(),
    sidePanelController: useSidePanel(),
    urlController: useUrlController(),
    navigationState: useNavigationStateController(),
    breadcrumbs: useBreadcrumbsController(),
}}>
    <CorabaseStudio />
</StudioBridgeProvider>
```

## Core Hooks Reference

These hooks are exported from `@corabase/app` and available inside any `<Corabase>` provider tree:

### Primary Hooks

| Hook | Return Type | Description |
|------|-------------|-------------|
| `useCorabaseContext()` | `CorabaseContext` | Full Corabase context with all controllers |
| `useAuthController()` | `AuthController` | Access current user and auth state |
| `useAdminModeController()` | `AdminModeController` | Read/set admin mode (`cms` / `studio`) |
| `useEffectiveRoleController()` | `EffectiveRoleController` | Simulate a role for previewing |
| `useModeController()` | `ModeController` | Read/set color theme (`light` / `dark`) |
| `useSnackbarController()` | `SnackbarController` | Show toast notifications |
| `useStorageSource()` | `StorageSource` | Access file storage |
| `useRows()` / `useRow()` / `useRowWrites()` | rows / row / writes | Rows as the server sends them, live; writes run hooks and row-level security |
| `useDialogsController()` | `DialogsController` | Programmatic dialog management |
| `useCustomizationController()` | `CustomizationController` | Access plugins, slots, property configs |
| `usePermissions()` | `{ canCreate, canEdit, canDelete, canRead }` | Role-aware permission checks |

### UI & Layout Hooks

| Hook | Return Type | Description |
|------|-------------|-------------|
| `useLargeLayout()` | `boolean` | `true` when viewport ≥ 1025px (lg breakpoint) |
| `useClipboard(options?)` | `useClipboardReturnType` | Copy/cut to clipboard with `ref` or text |
| `useSlot(name, props)` | `ReactNode \| null` | Render plugin slot contributions |
| `useTranslation()` | `{ t }` | Access `t()` for i18n translations |
| `useCollapsedGroups(groups, namespace, defaults)` | `{ isGroupCollapsed, toggleGroupCollapsed }` | Manage collapsible navigation groups |

### Navigation & Data Hooks (from `@corabase/cms`)

| Hook | Package | Description |
|------|---------|-------------|
| `useSidePanel()` | `@corabase/cms` | Open/close entity side panels |
| `useNavigationStateController()` | `@corabase/cms` | Read navigation state (views, top-level entries, loading, refresh) |
| `useUrlController()` | `@corabase/cms` | Build URLs and navigate |
| `useBreadcrumbsController()` | `@corabase/cms` | Set breadcrumbs |
| `useCorabaseRegistry()` | `@corabase/app` | Access the full registry (CMS + Studio + Auth configs) |
| `useCorabaseClient()` | `@corabase/app` | Access the `CorabaseClient` instance |

### ModeController (Color Theme)

```typescript
interface ModeController {
    mode: "light" | "dark";
    setMode: (mode: "light" | "dark" | "system") => void;
}

// Usage
const { mode, setMode } = useModeController();
setMode("dark");     // Force dark mode
setMode("system");   // Follow OS preference
```

When the host app owns the theme, hand Corabase its controller with
`<Corabase modeController={…}>` (0.25+): Corabase then reads `mode`, calls
`setMode`, and never touches `<html>`, `prefers-color-scheme` or localStorage.

### useClipboard

```typescript
interface UseClipboardProps {
    onSuccess?: (text: string) => void;
    onError?: (error: string) => void;
    disableClipboardAPI?: boolean;
    copiedDuration?: number;  // ms before isCoppied resets to false
}

const { copy, cut, isCoppied, clipboard, clearClipboard, ref, isSupported } = useClipboard({
    copiedDuration: 2000
});

// Copy text directly
copy("Hello world");

// Copy from a ref
<input ref={ref} />
<button onClick={() => copy()}>Copy</button>
```

### usePermissions

```typescript
const { canCreate, canEdit, canDelete, canRead } = usePermissions();

// Check if current user can create in a collection
if (canCreate(myCollection, "products")) { ... }

// Check if current user can edit a specific row (as useRows / context.data return it)
if (canEdit(myCollection, "products", row)) { ... }
```

### useCorabaseContext

Returns the full context object combining all controllers:

```typescript
const context = useCorabaseContext();

// Access any controller
context.authController        // Auth state
context.data                  // Flat rows (CorabaseSdkData), the same the row hooks read; writes run browserCallbacks
context.storageSource         // File storage
context.snackbarController    // Toast notifications
context.effectiveRoleController // Role simulation
context.databaseAdmin         // Database admin capabilities
context.client                // CorabaseClient instance
```

## CorabaseShell Configuration

`<CorabaseShell>` composes all CMS layers with sensible defaults:

```typescript
interface CorabaseShellProps {
    title?: string;              // App title (default: "Corabase")
    // The top bar and the drawer are the `shell.app-bar` and `shell.drawer`
    // slots; the top bar renders only when a component fills its slot.
    autoOpenDrawer?: boolean;    // Expand the drawer on hover (default: true)
    defaultDrawerOpen?: boolean; // Start with the drawer expanded (default: false)
    logo?: string;               // Logo path for the drawer and top bar
    children?: React.ReactNode;  // Additional route content
}
```

Internally it composes:
```
<CorabaseAuthGate>
  <CorabaseNavigation>
    <CorabaseRouteDefs layout={<CorabaseLayout>}>
      {children}
    </CorabaseRouteDefs>
  </CorabaseNavigation>
</CorabaseAuthGate>
```

## Editing tables and their policies

There is no visual collection editor. A table's columns, relations and rules
are `defineTable` in `backend/schema/` (see `corabase-tables`); how it looks in
the admin is `customizeTable` in `frontend/src/cms/` and the shared
`frontend/src/cms/ui-config.json`. The Studio's RLS editor still saves a
table's policies into `backend/schema/` in development, through plan → confirm
→ apply; `<CorabaseCMS collectionEditor={{ readOnly, getAuthToken }}>` still tunes
that. The backend side is on when it knows where the tables live: `schemaDir`
(`backend/schema`) outside production, which is what `cora dev` provides.

## Where the panel's collections come from

There is no collections import in the frontend. `<CorabaseCMS>` reads the
tables the backend serves from `GET /api/schema/tables` and derives a
collection for each, then layers the `tableCustomizations` over them
(`customizeTable` results from `frontend/src/cms/`) and adds any
`externalCollections` (Firestore, via `defineFirestoreCollection`). See
`corabase-tables`.

## Running the Studio

```bash
# From the project root
pnpm run dev
```

This starts both frontend and backend. The Studio is at the frontend URL `cora dev` prints — a port derived from the project's path, in 5173–5372, not a fixed 5173.

## Key Packages

| Package | Description |
|---------|-------------|
| `@corabase/app` | Core framework, hooks, types, `<Corabase>` provider |
| `@corabase/studio` | Studio admin panel (`<CorabaseStudio>`, `StudioHomePage`, bridge hooks) |
| `@corabase/cms` | CMS frontend (`<CorabaseCMS>`, `<CorabaseShell>`, `CollectionPanel`, collection editor) |
| `@corabase/ui` | Component library (Tailwind v4 + Radix) |
| `@corabase/types` | Shared TypeScript types |
| `@corabase/plugin-ai` | AI-powered autofill |
| `@corabase/inference` | Auto-infer schema from data |

## References

- **Documentation:** [corabase.dev/docs](https://corabase.dev/docs)
- **GitHub:** [github.com/corabase/corabase](https://github.com/corabase/corabase)
- **Icons:** [corabase.dev/docs/ui/icons](https://corabase.dev/docs/ui/icons) (Lucide-based)
