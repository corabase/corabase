/**
 * @jest-environment jsdom
 */
import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import type { NumberProperty } from "@corabase/cms-types";
import { fakeFieldProps } from "../helpers/fakes";
import { InCorabase } from "../recipes/recipe_harness";
import { lessonsCms } from "../../../../project/frontend/src/cms/lessons";

const property: NumberProperty = { type: "number", name: "Length" };
const exported: unknown = lessonsCms;
const custom = exported as { table: string; fields: { minutes: { Field: React.ComponentType<any>; Preview: React.ComponentType<any> } } };
const { Field, Preview } = custom.fields.minutes;

function open(initial: number | null, rest: Record<string, unknown> = {}) {
    const saved: unknown[] = [];
    function Host() {
        const [value, setValue] = React.useState<number | null>(initial);
        return <Field {...fakeFieldProps(property, { propertyKey: "minutes", value, setValue: (v: any) => { saved.push(v); setValue(v); }, ...rest } as never)}/>;
    }
    render(<InCorabase><Host/></InCorabase>);
    const input = screen.getByLabelText("Length") as HTMLInputElement;
    const type = (text: string) => { fireEvent.focus(input); fireEvent.change(input, { target: { value: text } }); fireEvent.blur(input); };
    return { input, type, last: () => saved.at(-1) };
}

describe("duration field", () => {
    it("customizes the lessons table", () => expect(custom.table).toBe("lessons"));
    it("shows stored minutes as h:mm", () => {
        expect(open(95).input.value).toBe("1:35");
    });
    it("stores h:mm as minutes, and an empty field as null", () => {
        const field = open(null);
        expect(field.input.value).toBe("");
        field.type("2:05");
        expect(field.last()).toBe(125);
        field.type("");
        expect(field.last()).toBe(null);
    });
    it("goes back to the stored value when what was typed is not a duration", () => {
        const field = open(60);
        for (const bad of ["abc", "1:75"]) {
            field.type(bad);
            expect(field.input.value).toBe("1:00");
            expect([undefined, 60]).toContain(field.last());
        }
    });
    it("is not editable when disabled, and draws its error", () => {
        expect(open(60, { disabled: true, showError: true, error: "Too long" }).input.disabled).toBe(true);
        expect(screen.getByText("Too long")).toBeTruthy();
    });
    it("previews the value, or a dash", () => {
        render(<InCorabase><Preview value={5} property={property} propertyKey="minutes" size="medium"/><Preview value={null} property={property} propertyKey="minutes" size="medium"/></InCorabase>);
        expect(screen.getByText("0:05")).toBeTruthy();
        expect(screen.getByText("—")).toBeTruthy();
    });
});
