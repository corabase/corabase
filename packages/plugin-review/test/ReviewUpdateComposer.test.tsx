import React from "react";
import { describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react";
import { ReviewUpdateComposer, type ReviewUpdateComposerProps } from "../src/components/ReviewUpdateComposer";

describe("ReviewUpdateComposer", () => {
    const show = (props: Partial<ReviewUpdateComposerProps> = {}) => {
        const onSubmit = jest.fn<ReviewUpdateComposerProps["onSubmit"]>();
        render(<ReviewUpdateComposer onSubmit={onSubmit} {...props}/>);
        return onSubmit;
    };

    it("posts the chosen verdict with the trimmed note, then clears the note", () => {
        const onSubmit = show();
        fireEvent.click(screen.getByRole("button", { name: "Needs changes" }));
        const note = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Review note" });
        fireEvent.change(note, { target: { value: "  Total is off  " } });
        fireEvent.click(screen.getByRole("button", { name: "Post update" }));

        expect(onSubmit).toHaveBeenCalledWith({ status: "needs_changes", note: "Total is off" });
        expect(note.value).toBe("");
    });

    it("marks the verdict that is on, and caps the note", () => {
        show({ initialStatus: "blocked", maxLength: 40 });
        expect(screen.getByRole("group", { name: "Verdict" })).toBeTruthy();
        expect(screen.getByRole("button", { name: "Blocked" }).getAttribute("aria-pressed")).toBe("true");
        expect(screen.getByRole("button", { name: "Approved" }).getAttribute("aria-pressed")).toBe("false");
        expect(screen.getByRole<HTMLTextAreaElement>("textbox").maxLength).toBe(40);
        expect(screen.getByText("0/40")).toBeTruthy();
    });

    it("posts nothing while a post is under way", () => {
        const onSubmit = show({ submitting: true });
        const form = screen.getByRole("textbox").closest("form");
        if (!form) throw new Error("the composer is a form");
        fireEvent.submit(form);
        expect(onSubmit).not.toHaveBeenCalled();
    });
});
