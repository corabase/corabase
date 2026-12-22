/**
 * After a refused submit, filling in a field takes its error away.
 *
 * Errors were replaced only by the next submit, so "Required" stayed under a
 * field that had just been filled in.
 */
import { act, renderHook } from "@testing-library/react";
import { setIn, useCreateFormex } from "@corabase/forms";

type Doc = { name: string; price: number | null; address: { city: string }; tags: string[] };

const initialValues: Doc = { name: "", price: null, address: { city: "" }, tags: [] };
// As `zodToFormErrors` builds them: nested like the values.
const required = setIn({ name: "Required", price: "Required", tags: "Too few" }, "address.city", "Required") as Record<string, string>;

async function refused(validation = jest.fn(() => required)) {
    const hook = renderHook(() => useCreateFormex<Doc>({ initialValues, validation }));
    await act(() => hook.result.current.handleSubmit());
    expect(hook.result.current.errors).toEqual(required);
    return { ...hook, validation };
}

describe("editing a field that has an error", () => {
    it("clears that field's error and no other, without validating again", async () => {
        const { result, validation } = await refused();
        act(() => result.current.setFieldValue("name", "Mug"));
        expect(result.current.errors).toEqual({ price: "Required", address: { city: "Required" }, tags: "Too few" });
        expect(validation).toHaveBeenCalledTimes(1);
    });

    it("clears the error of a value the edit is part of, or replaces", async () => {
        const { result } = await refused();
        act(() => result.current.setFieldValue("tags.0", "new"));
        act(() => result.current.setFieldValue("address", { city: "Rome" }));
        expect(result.current.errors).toEqual({ name: "Required", price: "Required" });
    });

    it("leaves no empty container behind a cleared nested error", async () => {
        const { result } = await refused();
        act(() => result.current.setFieldValue("address.city", "Rome"));
        expect(result.current.errors).toEqual({ name: "Required", price: "Required", tags: "Too few" });
    });

    it("judges the field again on the next submit", async () => {
        const { result } = await refused();
        act(() => result.current.setFieldValue("name", "M"));
        await act(() => result.current.handleSubmit());
        expect(result.current.errors).toEqual(required);
    });
});
