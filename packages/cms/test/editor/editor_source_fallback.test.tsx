/**
 * @jest-environment jsdom
 */
import React, { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen } from "@testing-library/react";

/**
 * A text the visual editor cannot hold in full is edited as Markdown.
 *
 * The visual editor writes back what it parsed. Opened on a text it holds only
 * part of, an edit of one word deleted the rest from the row, and nothing on
 * screen said so.
 */

class ResizeObserverStub {
    observe() {}
    unobserve() {}
    disconnect() {}
}

Object.assign(global, { ResizeObserver: ResizeObserverStub });

jest.mock("@corabase/app", () => {
    const overrides: Record<string, unknown> = {
        useTranslation: () => jest.requireActual<typeof import("../helpers/english")>("../helpers/english").english,
        useAuthController: () => ({ user: { uid: "u1" } }),
        useStorageSource: () => ({}),
        useStorageSources: () => ({ sources: {} })
    };
    return new Proxy({}, {
        get: (_t, key: string | symbol) =>
            (typeof key === "string" && key in overrides)
                ? overrides[key]
                : (jest.requireActual("@corabase/app") as Record<string | symbol, unknown>)[key]
    });
});

import { RichTextEditor } from "../../src/editor";
import { MarkdownEditorFieldBinding } from "../../src/form/field_bindings/MarkdownEditorFieldBinding";
import { useCreateFormex, type FormexController } from "@corabase/forms";
import { fakeFormContext } from "../helpers/fakes";

/** Nothing uses its link definition, so no document holds it. */
const partly = "Intro\n\nText\n\n[note]: https://x.co/note";
const whole = "Intro\n\nText [note]\n\n[note]: https://x.co/note";

const settle = () => act(async () => { await jest.advanceTimersByTimeAsync(1000); });
const source = () => screen.queryByRole("textbox", { name: "Markdown" }) as HTMLTextAreaElement | null;
const type = async (value: string) => {
    await act(async () => { fireEvent.change(source()!, { target: { value } }); });
    await settle();
};

beforeEach(() => {
    jest.useFakeTimers();
    // React's own complaint about node views unmounting with the editor.
    jest.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
});

describe("the markdown editor on a text it cannot hold in full", () => {

    function open(content: string, props: { disabled?: boolean } = {}) {
        const written: string[] = [];
        const editor = (text: string, version: number) => <RichTextEditor content={text}
            version={version}
            onMarkdownContentChange={(markdown) => written.push(markdown)}
            handleImageUpload={async () => ""}
            {...props}/>;
        const { rerender } = render(editor(content, 0));
        return { written, show: (text: string) => rerender(editor(text, 1)) };
    }

    it("opens its source, whole, and says why", async () => {
        open(partly);
        await settle();
        expect(source()?.value).toBe(partly);
        expect(screen.getByText("The visual editor cannot show all of this text, so it is edited as Markdown.")).toBeTruthy();
    });

    it("writes the source with the edit, and nothing else changed", async () => {
        const { written } = open(partly);
        await settle();
        await type(partly.replace("Intro", "Intro!"));
        expect(written.at(-1)).toBe(partly.replace("Intro", "Intro!"));
    });

    it("goes to the visual editor once it can hold the text, and not before", async () => {
        open(partly);
        await settle();
        await act(async () => { fireEvent.click(screen.getByText("Visual")); });
        expect(source()?.value).toBe(partly);

        await type(whole);
        await act(async () => { fireEvent.click(screen.getByText("Visual")); });
        expect(source()).toBeNull();
        expect(screen.queryByText("markdown_source_only")).toBeNull();
    });

    it("does not go to the visual editor with a source typed there that it cannot hold", async () => {
        const { written } = open(whole);
        await settle();
        expect(source()).toBeNull();
        await act(async () => { fireEvent.click(screen.getByText("Markdown")); });
        await type(partly);
        await act(async () => { fireEvent.click(screen.getByText("Visual")); });
        await settle();
        expect(source()?.value).toBe(partly);
        expect(written.at(-1)).toBe(partly);
    });

    it("decides again when the text is replaced", async () => {
        const { show } = open(whole);
        await settle();
        show(partly);
        await settle();
        expect(source()?.value).toBe(partly);
    });

    it("cannot be typed in when the field is read-only", async () => {
        open(partly, { disabled: true });
        await settle();
        expect(source()?.readOnly).toBe(true);
    });
});

describe("the markdown field on a text the visual editor cannot hold in full", () => {
    let formValue: string | null;

    function Host() {
        const [value, setValue] = useState<string | null>(partly);
        formValue = value;
        return <MarkdownEditorFieldBinding
            property={{ type: "string", admin: { markdown: true } }}
            propertyKey="body"
            value={value}
            setValue={(next: string | null) => setValue(next)}
            setFieldValue={() => undefined}
            context={fakeFormContext({}, { id: "1", path: "posts" })}
            includeDescription={false}
            showError={false}
            isSubmitting={false}
            disabled={false}
            minimalistView={true}
            hideLabel={true}
            partOfArray={false}
            autoFocus={false}
            underlyingValueHasChanged={false}/>;
    }

    // The field takes a text equal to what the visual editor makes of the
    // stored one for "no edit". Here that is a different text: the stored one
    // without what was lost.
    it("holds the text with the lost part deleted by hand", async () => {
        render(<Host/>);
        await settle();
        expect(formValue).toBe(partly);
        await type("Intro\n\nText");
        expect(formValue).toBe("Intro\n\nText");
    });
});

describe("the markdown field while its form saves by itself", () => {
    let form: FormexController<Record<string, unknown>>;

    function Host({ body }: { body: string }) {
        const [initialValues] = useState<Record<string, unknown>>({ body });
        const formex = useCreateFormex({ initialValues });
        form = formex;
        const value = formex.values.body;
        return <MarkdownEditorFieldBinding
            property={{ type: "string", admin: { markdown: true } }}
            propertyKey="body"
            value={typeof value === "string" ? value : null}
            setValue={(next: string | null) => formex.setFieldValue("body", next)}
            setFieldValue={() => undefined}
            context={{ ...fakeFormContext({}, { id: "1", path: "posts" }), formex }}
            includeDescription={false}
            showError={false}
            isSubmitting={false}
            disabled={false}
            minimalistView={true}
            hideLabel={true}
            partOfArray={false}
            autoFocus={false}
            underlyingValueHasChanged={false}/>;
    }

    /** What an autosave does once the server has answered: the form's values are the saved ones. */
    const autosaved = async () => {
        await act(async () => { form.resetForm({ values: form.values, touched: form.touched }); });
        await settle();
    };

    it("stays in the source being typed when the visual editor could hold it by now", async () => {
        render(<Host body={partly}/>);
        await settle();
        await type(whole);
        await autosaved();
        expect(source()?.value).toBe(whole);
    });

    it("keeps what was typed while the save was on its way", async () => {
        render(<Host body={partly}/>);
        await settle();
        await type(`${partly}\n\nOne`);
        await act(async () => { fireEvent.change(source()!, { target: { value: `${partly}\n\nOne two` } }); });
        await autosaved();
        expect(source()?.value).toBe(`${partly}\n\nOne two`);
        expect(form.values.body).toBe(`${partly}\n\nOne two`);
    });

    it("goes back to the stored text on Discard", async () => {
        render(<Host body={partly}/>);
        await settle();
        await type(whole);
        await act(async () => { form.resetForm({ undoable: true }); });
        await settle();
        expect(source()?.value).toBe(partly);
        await act(async () => { form.undo(); });
        await settle();
        expect(form.values.body).toBe(whole);
        // The visual editor can hold this one.
        expect(source()).toBeNull();
    });
});
