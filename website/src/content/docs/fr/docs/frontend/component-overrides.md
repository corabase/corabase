---
sourceHash: c09751b598f728a2
title: Remplacer les éléments intégrés
sidebar_label: Remplacer les éléments intégrés
description: Placez votre propre composant dans un slot d'élément pour remplacer ou envelopper un élément intégré de l'administration, pour toute l'application ou pour une seule table.
---

## Vue d'ensemble

<span class="since-badge" data-since="0.43">Depuis 0.43</span>

Chaque élément que l'administration affiche d'elle-même — la barre d'application, le volet
de navigation, la page d'accueil, l'écran de connexion, la table d'une collection, le
formulaire d'une ligne — occupe un **slot d'élément**. Vous y placez un composant comme
dans n'importe quel [slot](/docs/frontend/slots/) : une entrée `{ slot, Component }` dans
une liste `slots`. Le nom du slot type ce que reçoit votre composant.

Un composant placé dans un slot d'élément tient lieu de l'élément. Il reçoit les props de
l'élément et, sous le nom `OriginalComponent`, ce dont il tient lieu :

- **Omettez `OriginalComponent`** et votre composant remplace l'élément.
- **Affichez `OriginalComponent`** et votre composant l'enveloppe : l'élément intégré,
  avec votre propre disposition ou logique autour.

Pour modifier uniquement l'apparence de l'interface d'administration — couleurs, polices,
arrondis, logo — vous n'avez pas besoin d'un composant : consultez [Theming & Branding](/docs/frontend/theming).

Un slot d'élément accepte des composants de toute l'application (`<Corabase slots>`, ou les
`slots` d'un plugin) et, pour les éléments affichés au sein d'une collection, d'une seule
table (`slots` dans son `customizeTable`).

---

## Pour toute l'application

<span class="since-badge" data-since="0.43">Depuis 0.43</span>

Transmettez les entrées au provider racine `<Corabase>`, à côté de vos autres slots.

```tsx
import { Corabase } from "@corabase/app";
import type { AnySlotContribution, SlotComponentProps } from "@corabase/cms";
import { MyAppBar } from "./components/MyAppBar";

// Wraps the login screen: the built-in form, with a header above it.
function BrandedLogin({ OriginalComponent, ...props }: SlotComponentProps<"auth.login">) {
    return (
        <div className="login-branding-container">
            <header className="branding-header">My Custom Brand</header>
            <OriginalComponent {...props} />
        </div>
    );
}

const slots: AnySlotContribution[] = [
    // Replaces the app bar: `MyAppBar` never renders `OriginalComponent`.
    { slot: "shell.app-bar", Component: MyAppBar },
    { slot: "auth.login", Component: BrandedLogin }
];

function App() {
    return (
        <Corabase client={corabaseClient} slots={slots}>
            {/* your app */}
            …
        </Corabase>
    );
}
```

---

## Pour une seule table

<span class="since-badge" data-since="0.43">Depuis 0.43</span>

Pour modifier un élément d'une seule table, placez l'entrée dans `slots` de son
`customizeTable` : l'état vide (empty state), les cartes ou le formulaire d'une table en
particulier. Chaque `Component` est le composant lui-même, importé par valeur : le fichier
s'exécute uniquement dans le navigateur.

```tsx
// frontend/src/cms/products.tsx
import { customizeTable } from "@corabase/cms";
import type { products } from "../../../backend/schema/products";
import { ProductCustomForm } from "../components/ProductCustomForm";
import { ProductsEmptyState } from "../components/ProductsEmptyState";

export const productsCms = customizeTable<typeof products>("products", {
    slots: [
        // Replaces the product form.
        { slot: "row.form", Component: ProductCustomForm },
        // Wraps the empty state: it renders `OriginalComponent`.
        { slot: "collection.empty-state", Component: ProductsEmptyState }
    ]
});
```

L'état vide reçoit la collection, une indication précisant si c'est
une recherche ou un filtre qui l'a vidée, et `OriginalComponent` :

```tsx
// frontend/src/components/ProductsEmptyState.tsx
import type { SlotComponentProps } from "@corabase/cms";

export function ProductsEmptyState({ OriginalComponent, ...props }: SlotComponentProps<"collection.empty-state">) {
    return (
        <div className="empty-state-wrapper">
            <OriginalComponent {...props} />
            {!props.isFiltered && <a href="/docs/import">Import your first products</a>}
        </div>
    );
}
```

Un chemin sous forme de chaîne de caractères ou un thunk différé `() => import(…)` dans `Component` lèvera
une erreur lors du chargement du module, en précisant quoi écrire à la place.

### Lorsque l'application et une table remplissent toutes deux un slot d'élément

Les entrées se composent. Celles de l'application (`<Corabase slots>` et celles des plugins,
par `order`) sont d'abord appliquées à l'élément intégré, puis celles de la table par-dessus
le résultat :

| Application | Table | Ce qui s'affiche au sein de cette table |
|---|---|---|
| n'importe lequel | aucun | ce qui s'affiche partout ailleurs : le composant de l'application, ou l'élément intégré |
| aucun | affiche `OriginalComponent` | le composant de la table autour de l'élément intégré |
| n'importe lequel | affiche `OriginalComponent` | le composant de la table autour de celui de l'application, qu'il reçoit en tant que `OriginalComponent` |
| n'importe lequel | l'omet | le composant de la table seul ; il remplace les deux |

Ainsi, une table peut ajouter des éléments autour d'un élément que votre application
personnalise déjà sans perdre cette personnalisation. Pour abandonner la version de
l'application pour une table, omettez `OriginalComponent`.

---

## Les slots d'éléments

### Affichés une seule fois pour l'application

<span class="since-badge" data-since="0.43">Depuis 0.43</span>

Ceux-ci se placent dans `<Corabase slots>` ou dans les `slots` d'un plugin.

| Slot | L'élément |
|---|---|
| `shell.app-bar` | La barre d'en-tête en haut de la page |
| `shell.drawer` | Le volet de navigation latéral principal rétractable |
| `navigation.item` | Un lien dans la barre latérale |
| `navigation.group` | Un en-tête rétractable de groupe de navigation dans la barre latérale |
| `home.page` | La page d'accueil en mode contenu |
| `home.collection-card` | La carte d'une collection sur la page d'accueil |
| `studio.home` | La page d'accueil de Studio |
| `auth.login` | L'écran affiché lorsqu'une connexion est requise |

### Affichés au sein d'une collection

<span class="since-badge" data-since="0.43">Depuis 0.43</span>

Ceux-ci se placent dans `<Corabase slots>` (toutes les tables) ou dans les propres `slots` d'une table.

| Slot | L'élément |
|---|---|
| `collection.view` | La page complète de la collection |
| `collection.table` | La vue de type feuille de calcul |
| `collection.card` | Une carte de la vue cartes |
| `collection.empty-state` | Ce qu'affiche une collection lorsqu'elle n'a aucune ligne |
| `collection.action-bar` | Les boutons de la barre d'outils au-dessus du tableau ou des cartes |
| `collection.filter-field` | Le champ de filtre d'une colonne |
| `row.form` | Le formulaire d'une ligne, pour la créer ou la modifier |
| `form.action-bar` | La barre d'enregistrement et d'annulation du formulaire |
| `row.detail` | La vue en lecture seule d'une ligne |
| `row.side-panel` | Le volet latéral contenant le formulaire ou la vue détaillée d'une ligne |
| `row.preview` | La puce d'aperçu d'une référence |
| `row.missing-reference` | Ce qu'affiche une référence vers une ligne manquante |

Votre composant reçoit ce qui était transmis à l'élément intégré, typé par le slot :
`SlotComponentProps<"row.form">` de `@corabase/cms` correspond aux props et à
`OriginalComponent`, et `SlotRegistry["row.form"]` aux props seules. La plupart sont
également exportés sous leur propre nom — `CollectionEmptyStateProps`,
`FilterFieldBindingProps`, `RowFormBindingProps`, `RowFormActionsProps`,
`CollectionTableBindingProps`, `DetailViewBindingProps`,
`DrawerNavigationItemProps`, `DrawerNavigationGroupProps`, `DrawerProps`,
`NavigationCardBindingProps`, `MissingReferenceProps` (`@corabase/cms`) et
`LoginViewProps` (`@corabase/app`).

### Ce qu'un composant `collection.view` doit respecter

`collection.view` correspond à ce que rend un `CollectionPanel`, les props du panneau parviennent donc
à votre composant sous la forme de `CollectionViewBindingProps` (`@corabase/cms`), combinées à celles
de la collection. Un composant de remplacement qui les ignorerait casserait chaque page qui intègre
la collection. Respectez au minimum les éléments suivants :

| Prop | Ce qu'attend l'appelant |
|---|---|
| `collectionOverrides` | Ce que l'appelant modifie dans la collection (un filtre fixe, un tri, le mode d'affichage), appliqué sur la collection enregistrée |
| `fields` | Uniquement ces propriétés, dans cet ordre : les colonnes, et ce à partir de quoi les lignes de liste et les cartes sont renseignées |
| `highlightedIds` | Les identifiants des lignes rendues comme sélectionnées ; `[]` pour aucune |
| `onRowClick` | Appelé avec la ligne cliquée, telle qu'envoyée par le serveur, et son identifiant, au lieu de l'ouvrir. Le propre `onRowClick` du panneau |

Le panneau transmet également `viewMode` (le mode dans lequel ouvrir), `toolbar` (la barre d'outils
à afficher, `null` pour aucune) et `title` (`false` pour n'afficher aucun titre), lorsque son
appelant les a définis. L'élément intégré les gère tous ; un composant qui affiche
`OriginalComponent` plutôt que de remplacer l'élément peut simplement les transmettre directement.

Pour partir de l'élément intégré plutôt que de zéro, copiez son code source dans
votre projet et placez la copie dans le slot : chaque élément à l'exception de `collection.view`,
`row.detail`, `studio.home` et du glisser-déposer de la page d'accueil compile avec les imports de paquets.
Consultez [Copier un élément intégré](/docs/frontend/customizing#copying-a-built-in-part).

## Voir aussi

- [Slots](/docs/frontend/slots/) — chaque slot, ceux qui ajoutent du contenu à un élément comme ceux-ci
- [Theming & Branding](/docs/frontend/theming/) — restyler l'administration avec des tokens plutôt qu'avec des composants
- [Étendre Corabase](/docs/frontend/extending/) — les points d'extension qui ne nécessitent aucun composant propre
- [Champs personnalisés](/docs/frontend/custom-fields/) — remplacer l'éditeur d'une seule propriété plutôt qu'un élément
