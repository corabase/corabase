/**
 * @jest-environment jsdom
 */
import React from "react";
import { describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react";
import { CorabaseI18nProvider } from "../src/i18n/CorabaseI18nProvider";
import { UnsavedChangesDialog } from "../src/components/UnsavedChangesDialog";

/**
 * Leaving a record with unsaved changes. "You have unsaved changes in this
 * entity", Cancel, Ok: nothing said which of the two kept the edits.
 */
const draw = (props: { title?: string } = {}) => {
    const handleOk = jest.fn(), handleCancel = jest.fn();
    render(<CorabaseI18nProvider locale="en">
        <UnsavedChangesDialog open handleOk={handleOk} handleCancel={handleCancel} {...props}/>
    </CorabaseI18nProvider>);
    return { handleOk, handleCancel };
};

describe("the unsaved changes dialog", () => {

    it("names what each button does", () => {
        const { handleOk, handleCancel } = draw();
        fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
        expect(handleCancel).toHaveBeenCalledTimes(1);
        expect(handleOk).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole("button", { name: "Leave without saving" }));
        expect(handleOk).toHaveBeenCalledTimes(1);
    });

    it("has a name for a screen reader, given a title or not", () => {
        draw();
        expect(screen.getByRole("dialog", { name: "There are unsaved changes" })).toBeTruthy();
    });

    it("is named by its title where it has one", () => {
        draw({ title: "Leave this page?" });
        expect(screen.getByRole("dialog", { name: "Leave this page?" })).toBeTruthy();
    });
});
