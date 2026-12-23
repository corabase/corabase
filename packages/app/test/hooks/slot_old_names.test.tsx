/**
 * @jest-environment jsdom
 */
import React from "react";
import path from "node:path";
import ts from "typescript";
import { render } from "@testing-library/react";
import { resetDeprecationWarningsForTests } from "@corabase/common";
import type { AnySlotContribution, CustomizationController, GivenSlotProps, SlotComponentProps } from "@corabase/cms-types";
import { useSlot } from "../../src/hooks/useSlot";
import { useSlotComponent } from "../../src/hooks/useSlotComponent";
import { renderContribution, SLOT_OLD_NAMES } from "../../src/hooks/slot_old_names";
import { CustomizationControllerContext } from "../../src/contexts/CustomizationControllerContext";

/**
 * A slot's contribution written against the names its props had before still
 * gets them, and is told once what to write instead.
 */
let warn: jest.SpyInstance;
beforeEach(() => {
    resetDeprecationWarningsForTests();
    warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

const says = (slot: string, old: string, now: string) =>
    [`[Corabase] Deprecated: \`${old}\` of \`${slot}\` is deprecated; use \`${now}\` instead.`];

function within(slots: AnySlotContribution[], children: React.ReactNode): string {
    const customization: CustomizationController = { plugins: [], resolvedSlots: slots, rowViews: [], collectionViews: [], rowActions: [], propertyConfigs: {} };
    return render(<CustomizationControllerContext.Provider value={customization}>{children}</CustomizationControllerContext.Provider>).container.innerHTML;
}

describe("a slot's props under the names they had before", () => {
    it.each(Object.entries(SLOT_OLD_NAMES))("reach a contribution to %s", (slot, renamed) => {
        for (const [old, now] of Object.entries(renamed)) {
            const seen: unknown[] = [];
            const Contribution = (props: Record<string, unknown>) => {
                seen.push(props[old], props[now]);
                return null;
            };
            render(renderContribution(slot, Contribution, { [now]: "value" }));
            render(renderContribution(slot, Contribution, { [now]: "value" }));
            expect(seen).toEqual(["value", "value", "value", "value"]);
            expect(warn.mock.calls.filter(([message]) => String(message).includes(`\`${old}\``))).toEqual([says(slot, old, now)]);
        }
    });

    it("reach what useSlot draws, and one that unpacks only the new name hears nothing", () => {
        const props: GivenSlotProps<"collection.widgets"> = { path: "posts", collection: { slug: "posts", name: "Posts", properties: {} }, parentCollectionSlugs: [], parentRowIds: ["7"] };
        const Old = ({ parentEntityIds }: SlotComponentProps<"collection.widgets">) => <i>{parentEntityIds.join()}</i>;
        const New = ({ parentRowIds, ...rest }: SlotComponentProps<"collection.widgets">) => <b>{parentRowIds.join()}{Object.keys(rest).length}</b>;
        const Widgets = () => <>{useSlot("collection.widgets", props)}</>;
        expect(within([{ slot: "collection.widgets", Component: New }], <Widgets/>)).toBe("<b>74</b>");
        expect(warn).not.toHaveBeenCalled();
        expect(within([{ slot: "collection.widgets", Component: Old }], <Widgets/>)).toBe("<i>7</i>");
        expect(warn.mock.calls).toEqual([says("collection.widgets", "parentEntityIds", "parentRowIds")]);
    });

    it("pass through a wrapper to the part below it without a word", () => {
        const Part = ({ adminRow: row }: Pick<SlotComponentProps<"collection.card">, "adminRow">) => <i>{String(row?.id)}</i>;
        const Wrapper = ({ OriginalComponent, ...props }: SlotComponentProps<"collection.card">) => <b><OriginalComponent {...props}/></b>;
        const Cards = () => {
            const Card = useSlotComponent("collection.card", Part);
            return <Card collection={{ slug: "posts", name: "Posts", properties: {} }} adminRow={{ id: "1", path: "posts", values: {} }}/>;
        };
        expect(within([{ slot: "collection.card", Component: Wrapper }], <Cards/>)).toBe("<b><i>1</i></b>");
        expect(warn).not.toHaveBeenCalled();
    });

    /**
     * `SLOT_OLD_NAMES` is written by hand; the props are typed elsewhere. What
     * the types say a contribution may read, it has to be handed.
     */
    it("are all in the table: each member of a slot's props that is deprecated for a new name", () => {
        const root = path.resolve(__dirname, "../../../..");
        const config = ts.readConfigFile(path.join(root, "tsconfig.typecheck.json"), ts.sys.readFile);
        const { options } = ts.parseJsonConfigFileContent({ ...config.config, include: [], files: ["packages/cms/src/index.ts"] }, ts.sys, root);
        const program = ts.createProgram([path.join(root, "packages/cms/src/index.ts")], options);
        const checker = program.getTypeChecker();
        const source = program.getSourceFile(path.join(root, "packages/cms-types/src/types/slots.tsx"));
        const symbol = source && checker.getSymbolAtLocation(source);
        const typeNamed = (name: string) => {
            const found = symbol && checker.getExportsOfModule(symbol).find(entry => entry.name === name);
            if (!found) throw new Error(`no ${name}`);
            return checker.getDeclaredTypeOfSymbol(found);
        };
        const declared: Record<string, Record<string, string>> = {};
        for (const registry of ["SlotRegistry", "PartSlotRegistry"]) {
            for (const slot of typeNamed(registry).getProperties()) {
                const props = checker.getTypeOfSymbol(slot);
                for (const member of checker.getPropertiesOfType(props)) {
                    const tag = member.declarations?.map(declaration => ts.getJSDocDeprecatedTag(declaration)).find(Boolean);
                    const now = tag && /^Use `(\w+)` instead\b/.exec(ts.getTextOfJSDocComment(tag.comment) ?? "")?.[1];
                    if (now) declared[slot.name] = { ...declared[slot.name], [member.name]: now };
                }
            }
        }
        expect(declared).toEqual(SLOT_OLD_NAMES);
    }, 120_000);
});
