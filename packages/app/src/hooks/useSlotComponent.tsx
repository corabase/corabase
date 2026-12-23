import React, { useContext, useMemo } from "react";
import type { AnySlotContribution, GivenSlotProps, PartSlotName, SlotRegistry } from "@corabase/cms-types";
import { CustomizationControllerContext } from "../contexts/CustomizationControllerContext";
import { useCollectionScope } from "../contexts/CollectionScopeContext";
import { renderContribution } from "./slot_old_names";

const NO_CONTRIBUTIONS: readonly AnySlotContribution[] = [];

/**
 * The component a part slot resolves to: the built-in part, with every
 * contribution to the slot applied over it.
 *
 * A part slot ({@link PartSlotName}) holds one built-in part — the form, the
 * app bar, the sign-in screen. Each contribution to it stands in for what is
 * below it and is handed that as `OriginalComponent`: rendering it keeps it,
 * leaving it out replaces it. They apply in this order, innermost first:
 *
 * 1. the built-in part (`Default`);
 * 2. the app's contributions (`<Corabase slots>` and plugins), by `order`;
 * 3. the contributions of the collection the subtree is scoped to (its
 *    `slots`), by `order` — so a collection's wrapper wraps the app's
 *    replacement when there is one, and a collection's replacement replaces
 *    both.
 *
 * Render your own part through it to let it be replaced the same way.
 * Outside `<Corabase>` there are no app contributions, so the built-in part
 * renders: a table or a form mounted on its own still works.
 *
 * @param slot - The part slot (e.g. `"row.form"`)
 * @param Default - The built-in part
 * @returns The component to render in the part's place, with the part's props
 *
 * @example
 * ```tsx
 * import { useSlotComponent } from "@corabase/app";
 *
 * function LoginGate(props: LoginViewProps) {
 *     const Login = useSlotComponent("auth.login", LoginView);
 *     return <Login {...props}/>;
 * }
 * ```
 *
 * @group Hooks
 */
export function useSlotComponent<K extends PartSlotName>(
    slot: K,
    Default: React.ComponentType<SlotRegistry[K]>
): React.ComponentType<GivenSlotProps<K>> {
    const resolvedSlots = useContext(CustomizationControllerContext)?.resolvedSlots ?? NO_CONTRIBUTIONS;
    const collectionSlots = useCollectionScope()?.slots ?? NO_CONTRIBUTIONS;

    return useMemo(() => {
        const contributions = [...contributionsTo(slot, resolvedSlots), ...contributionsTo(slot, collectionSlots)];
        return contributions.reduce<React.ComponentType<GivenSlotProps<K>>>(
            (Base, contribution) => applyContribution(slot, contribution, Base),
            // It is typed by the slot's props, which hold a name a prop had
            // before; the part itself reads the one it has now.
            Default as React.ComponentType<GivenSlotProps<K>>
        );
    }, [resolvedSlots, collectionSlots, slot, Default]);
}

/** The contributions to `slot`, in `order` (stable, so equal orders keep the list's). */
function contributionsTo(slot: PartSlotName, contributions: readonly AnySlotContribution[]): AnySlotContribution[] {
    return contributions
        .filter(contribution => contribution.slot === slot)
        .sort((a, b) => (a.order ?? 50) - (b.order ?? 50));
}

/** One contribution applied over the component below it, which it is handed as `OriginalComponent`. */
function applyContribution<K extends PartSlotName>(
    slot: K,
    contribution: AnySlotContribution,
    Base: React.ComponentType<GivenSlotProps<K>>
): React.ComponentType<GivenSlotProps<K>> {
    // `filter` cannot narrow a discriminated union through a callback, so
    // `contribution.Component` is still "some slot's component" here, and for
    // a generic `K` the checker cannot relate the part's props to JSX's own
    // attributes either. The filter in `contributionsTo` is what makes this one
    // deliberate cast safe, the same one `useSlot` makes; `SlotContribution`
    // checks each component against its own slot's props, `OriginalComponent`
    // included, where it is declared.
    const Contributed = contribution.Component as React.ComponentType<Record<string, unknown>>;
    const extra = contribution.props;
    const Applied = (props: GivenSlotProps<K>) => renderContribution(slot, Contributed, { ...props, ...extra, OriginalComponent: Base });
    Applied.displayName = `Slot(${slot})`;
    return Applied;
}
