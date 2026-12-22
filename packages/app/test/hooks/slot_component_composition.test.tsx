/**
 * @jest-environment jsdom
 */
/**
 * A part slot's contributions compose: each stands in for what is below it,
 * handed it as `OriginalComponent`, the app's applied to the built-in part and
 * a collection's to the result.
 *
 * A collection that wrapped one part used to be handed the built-in part even
 * when the app replaced the same part — so wrapping one collection's empty
 * state threw the app's own away for that collection. A wrapper now wraps
 * whatever is below it, and a replacement replaces all of it.
 */
import React from "react";
import { render } from "@testing-library/react";
import type { AdminCollection, AnyCollectionSlotContribution, AnySlotContribution, CustomizationController, FilterFieldBindingProps, SlotComponentProps } from "@corabase/cms-types";
import { useSlotComponent } from "../../src/hooks/useSlotComponent";
import { CustomizationControllerContext } from "../../src/contexts/CustomizationControllerContext";
import { CollectionScopeProvider } from "../../src/contexts/CollectionScopeContext";

const Default = () => <span>default</span>;
const Replacement = (label: string) => function Replacement() {
    return <span>{label}</span>;
};
const Wrapping = (label: string) =>
    function Wrapping({ OriginalComponent, ...props }: SlotComponentProps<"collection.filter-field">) {
        return <span>{label}(<OriginalComponent {...props}/>)</span>;
    };

const filterProps: FilterFieldBindingProps = {
    propertyKey: "status",
    property: { type: "string" },
    isArray: false,
    operators: ["=="],
    setValue: () => undefined
};

function Probe() {
    const Resolved = useSlotComponent("collection.filter-field", Default);
    return <Resolved {...filterProps}/>;
}

function customization(slots: AnySlotContribution[]): CustomizationController {
    return { plugins: [], resolvedSlots: slots, rowViews: [], collectionViews: [], rowActions: [], propertyConfigs: {} };
}

function collectionWith(slots: AnyCollectionSlotContribution[]): AdminCollection {
    return { slug: "posts", name: "Posts", properties: {}, slots };
}

function renderWith(app: AnySlotContribution[], collection: AnyCollectionSlotContribution[]): string {
    const { container } = render(
        <CustomizationControllerContext.Provider value={customization(app)}>
            <CollectionScopeProvider collection={collectionWith(collection)}>
                <Probe/>
            </CollectionScopeProvider>
        </CustomizationControllerContext.Provider>
    );
    return container.textContent ?? "";
}

const at = (Component: React.ComponentType<SlotComponentProps<"collection.filter-field">>, order?: number): AnyCollectionSlotContribution =>
    ({ slot: "collection.filter-field", Component, order });

describe("the contributions to one part slot", () => {
    it("a collection wrapper wraps the app's replacement", () => {
        expect(renderWith([at(Replacement("app"))], [at(Wrapping("collection"))])).toBe("collection(app)");
    });

    it("a collection wrapper wraps the app's wrapper, which wraps the built-in part", () => {
        expect(renderWith([at(Wrapping("app"))], [at(Wrapping("collection"))])).toBe("collection(app(default))");
    });

    it("a collection replacement replaces everything below it", () => {
        expect(renderWith([at(Wrapping("app"))], [at(Replacement("collection"))])).toBe("collection");
    });

    it("either scope alone, and neither", () => {
        expect(renderWith([at(Wrapping("app"))], [])).toBe("app(default)");
        expect(renderWith([], [at(Wrapping("collection"))])).toBe("collection(default)");
        expect(renderWith([], [])).toBe("default");
    });

    it("within one scope, in order: lower first, so the highest is outermost", () => {
        expect(renderWith([at(Wrapping("outer"), 60), at(Wrapping("inner"), 10)], [])).toBe("outer(inner(default))");
    });

    it("hands the part's props through, and a contribution's own `props` over them", () => {
        function ShowKey({ propertyKey }: SlotComponentProps<"collection.filter-field">) {
            return <span>{propertyKey}</span>;
        }
        expect(renderWith([at(ShowKey)], [])).toBe("status");
        expect(renderWith([{ slot: "collection.filter-field", Component: ShowKey, props: { propertyKey: "title" } }], [])).toBe("title");
    });

    it("a contribution to another slot is not applied", () => {
        const Elsewhere: AnySlotContribution = { slot: "row.side-panel", Component: Replacement("elsewhere") };
        expect(renderWith([Elsewhere], [])).toBe("default");
    });
});
