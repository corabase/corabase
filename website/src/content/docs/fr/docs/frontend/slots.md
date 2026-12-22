---
sourceHash: 2636345e59ab90d3
title: Slots
sidebar_label: Slots
description: Référence de tous les slots de Corabase — les emplacements nommés où se place votre propre composant, à côté d'un élément intégré ou à sa place.
---

## Vue d'ensemble

Les slots sont les emplacements nommés où vous placez votre propre composant React : une seule façon de faire, une entrée `{ slot, Component }`, pour tous les emplacements. Le nom de chaque slot type les props que reçoit votre composant. Corabase en compte 46 : 26 qui ajoutent du contenu à un élément — la page d'accueil, la navigation, les vues de collection, les formulaires de ligne, la barre d'application et bien plus encore — et 20 [slots d'éléments](#slots-déléments) qui contiennent chacun un élément intégré, que votre composant remplace ou enveloppe.

Chaque slot du tableau ci-dessous est rendu. Si vous enregistrez un composant pour l'un d'eux et que rien ne s'affiche, le problème provient de votre composant ou de ses props, et non du slot — `UNRENDERED_SLOTS` dans `@corabase/cms-types` est vide, et un test déduit cette liste en analysant les sites de rendu, un slot ne peut donc pas être déclaré ici sans être rendu.

## Utilisation

### Via la prop `<Corabase>`

```tsx no-verify
<Corabase
    client={client}
    slots={[
        {
            slot: "navigation.footer",
            Component: MyNavigationFooter,
            order: 10
        },
        {
            slot: "collection.actions",
            Component: BulkExportButton
        }
    ]}
>
```

### Via `customizeTable`, pour une seule table

<span class="since-badge" data-since="0.43">Depuis 0.43</span>

Un slot affiché au sein d'une collection (`collection.*`, `row.*`, `form.*`, `field.*`, `kanban.*`) accepte aussi des composants depuis les `slots` d'une table, par-dessus ceux de l'application :

```tsx
export const ordersCms = customizeTable<typeof orders>("orders", {
    slots: [{ slot: "collection.toolbar", Component: OrdersTotals }]
});
```

### Via un plugin

```typescript
const myPlugin: CorabasePlugin = {
    key: "my-plugin",
    slots: [
        {
            slot: "home.cards",
            Component: AnalyticsCard,
            order: 20
        }
    ]
};
```

:::note
`order` contrôle l'ordre de rendu — les valeurs les plus faibles sont rendues en premier. La valeur par défaut est `50`.
:::

## Slots disponibles

#### Page d'accueil

| Slot | Type de props | Description |
|------|-----------|-------------|
| `home.actions` | `PluginGenericProps` | Actions dans l'en-tête de la page d'accueil |
| `home.cards` | `PluginHomePageAdditionalCardsProps` | Cartes supplémentaires sur la page d'accueil |
| `home.children.start` | `PluginGenericProps` | Contenu au début de la page d'accueil |
| `home.children.end` | `PluginGenericProps` | Contenu à la fin de la page d'accueil |
| `home.card.widget` | `HomeCardWidgetSlotProps` | Widget compact à l'intérieur d'une carte de collection de la page d'accueil |
| `home.collection.actions` | `PluginHomePageActionsProps` | Actions sur les cartes de collection de la page d'accueil |

#### Navigation

| Slot | Type de props | Description |
|------|-----------|-------------|
| `navigation.header` | `NavigationSlotProps` | Sous le logo dans le panneau latéral (drawer) |
| `navigation.footer` | `NavigationSlotProps` | Au-dessus du bouton de réduction tout en bas du panneau latéral |

#### Vue de collection

| Slot | Type de props | Description |
|------|-----------|-------------|
| `collection.actions` | `CollectionActionsProps` | Actions de la barre d'outils côté fin (après `Actions` de collection) |
| `collection.actions.start` | `CollectionActionsProps` | Actions de la barre d'outils côté début (aux côtés des filtres) |
| `collection.header.action` | `CollectionHeaderActionProps` | Boutons d'action dans l'en-tête de colonne |
| `collection.add-column` | `CollectionAddColumnProps` | Zone « Ajouter une colonne » dans l'en-tête du tableau |
| `collection.error` | `CollectionErrorProps` | Affichage de l'état d'erreur pour une collection |
| `collection.toolbar` | `CollectionToolbarProps` | Widgets supplémentaires dans la ligne de la barre d'outils de collection |
| `collection.widgets` | `CollectionWidgetsSlotProps` | Widgets situés au-dessus du tableau de la collection |

Lorsqu'un slot de collection reçoit le `tableController` ou le `selectionController` de la vue, ceux-ci manipulent les lignes telles que le serveur les transmet : `tableController.rows` (avec leurs identifiants aux mêmes positions dans `tableController.ids`, `loading`, `error` et les filtres, recherche et tri de la barre d'outils), ainsi qu'une sélection par identifiant — `selection` correspond à `{ type: "rows", ids, rows }` ou `{ type: "query", query, excludedIds, count }`, et `isSelected(id)` permet de vérifier l'état d'une ligne spécifique.

#### Entité / Formulaire

| Slot | Type de props | Description |
|------|-----------|-------------|
| `form.actions` | `PluginFormActionProps` | Actions dans la barre d'actions du formulaire d'entité. Reçoit l'`id` de l'enregistrement (absent tant qu'il est nouveau), `path`, `status`, `collection` et `formContext` |
| `form.actions.top` | `PluginFormActionProps` | Actions au-dessus de la barre d'actions du formulaire |
| `form.before` | `PluginFormActionProps` | Contenu avant le titre du formulaire / la liste des champs |
| `form.after` | `PluginFormActionProps` | Contenu après la liste des champs du formulaire |
| `row.actions` | `RowActionsSlotProps` | Actions par ligne dans les tableaux de collection, à côté des outils de ligne intégrés. Reçoit la ligne telle que le serveur la transmet (`row`), son `id`, `path`, `collection`, le `selectionController` du tableau et `context` |
| `field.before` | `RowFieldSlotProps` | Interface utilisateur injectée avant un champ de formulaire individuel. Reçoit `propertyKey` et `property` du champ, ainsi que `path` et `id` de l'enregistrement (absent tant qu'il est nouveau) |
| `field.after` | `RowFieldSlotProps` | Interface utilisateur injectée après un champ de formulaire individuel |

#### Global / Shell

| Slot | Type de props | Description |
|------|-----------|-------------|
| `global.search` | `GlobalSearchProps` | Recherche multi-collections, dans la barre d'application à côté du fil d'Ariane |
| `shell.toolbar` | `ShellToolbarProps` | Actions de premier niveau, à l'extrémité de la barre d'application |

:::note
Pour un widget sur la page d'accueil, utilisez `home.children.start`, `home.children.end`, `home.cards` ou `home.card.widget` — ce sont les quatre positions de la page d'accueil. Il n'existe pas de `dashboard.widget` : il ne prenait que le contexte et ne désignait donc aucune position sur une page qui en comptait déjà quatre.

Pour une interface de filtre à côté d'un tableau, utilisez `collection.toolbar` ou `collection.widgets`. Il n'existe pas de `collection.filter-panel` : l'interface d'administration n'a pas de barre latérale de filtres dans laquelle il pourrait être rendu.
:::

#### Kanban

| Slot | Type de props | Description |
|------|-----------|-------------|
| `kanban.setup` | `KanbanSetupProps` | Interface utilisateur de configuration du tableau Kanban |
| `kanban.add-column` | `KanbanAddColumnProps` | « Ajouter une colonne » dans la vue Kanban |

## Slots d'éléments

<span class="since-badge" data-since="0.43">Depuis 0.43</span>

Un slot d'élément contient un élément intégré. Chaque contribution reçoit les props de l'élément et, sous le nom `OriginalComponent`, ce dont elle tient lieu : affichez-le pour conserver l'élément à l'intérieur du vôtre, omettez-le pour remplacer l'élément. Les contributions s'enchaînent selon leur `order`, celles de l'application d'abord et celles d'une table par-dessus. Ce que chacune reçoit correspond à `SlotComponentProps<"row.form">`, ci-dessous. Voir [Remplacer les éléments intégrés](/docs/frontend/component-overrides).

| Slot | L'élément |
|------|----------|
| `shell.app-bar` | La barre d'en-tête en haut de la page |
| `shell.drawer` | Le panneau latéral de navigation |
| `navigation.item` | Un lien dans le panneau latéral |
| `navigation.group` | Un en-tête de groupe dans le panneau latéral |
| `home.page` | La page d'accueil en mode contenu |
| `home.collection-card` | La carte d'une collection sur la page d'accueil |
| `studio.home` | La page d'accueil de Studio |
| `auth.login` | L'écran de connexion |
| `collection.view` | La page complète de la collection |
| `collection.table` | La vue de type feuille de calcul |
| `collection.card` | Une carte de la vue cartes |
| `collection.empty-state` | Ce qu'affiche une collection lorsqu'elle n'a aucune ligne, ou qu'aucune ne correspond |
| `collection.action-bar` | Les boutons de la barre d'outils |
| `collection.filter-field` | Le champ de filtre d'une colonne |
| `row.form` | Le formulaire d'une ligne |
| `form.action-bar` | La barre d'enregistrement et d'annulation du formulaire |
| `row.detail` | La vue en lecture seule d'une ligne |
| `row.side-panel` | Le panneau latéral dans lequel s'ouvre une ligne |
| `row.preview` | La puce d'aperçu d'une référence |
| `row.missing-reference` | Ce qu'affiche une référence vers une ligne manquante |

## Référence des props des slots

Ce qu'un slot transmet à votre composant correspond à `SlotComponentProps<"name">`, exporté depuis `@corabase/cms` : les props du slot, ainsi que `OriginalComponent` pour un slot d'élément. Les types de props sont également exportés sous leur propre nom :

```typescript
import type { CollectionActionsProps, NavigationSlotProps, SlotComponentProps } from "@corabase/cms";

function Toolbar(props: SlotComponentProps<"collection.actions">) { return null; }
```

Chaque type de props donne accès au contexte pertinent pour l'emplacement du slot — métadonnées de collection, données d'entité, état de la navigation, et bien plus encore. Reportez-vous aux définitions de types individuelles pour connaître l'ensemble des détails de chaque propriété.

## Voir aussi

- [Remplacer les éléments intégrés](/docs/frontend/component-overrides/) — les slots d'éléments, en détail
- [Étendre Corabase](/docs/frontend/extending/) — les autres fonctionnalités d'extension
- [Plugins](/docs/plugins/) — distribuer le contenu d'un slot sous forme de plugin
