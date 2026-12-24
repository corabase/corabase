/**
 * The question before something is deleted or switched off.
 *
 * Both of its buttons asked for the focus and the last one got it, so Enter —
 * still held from the button that opened it, or pressed by habit — confirmed.
 * And the button said "Ok" whatever it did.
 */
import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { ConfirmationDialog } from "../src/components/ConfirmationDialog";
import { CorabaseI18nProvider } from "../src/i18n/CorabaseI18nProvider";

const show = (props: Partial<React.ComponentProps<typeof ConfirmationDialog>> = {}) => {
    const onAccept = jest.fn();
    const onCancel = jest.fn();
    render(
        <CorabaseI18nProvider>
            <ConfirmationDialog open title="Drop this policy?" body="It is removed." onAccept={onAccept} onCancel={onCancel} {...props}/>
        </CorabaseI18nProvider>
    );
    return { onAccept, onCancel };
};

describe("ConfirmationDialog", () => {
    it("opens with the focus on Cancel", () => {
        show();
        expect(document.activeElement).toBe(screen.getByRole("button", { name: "Cancel" }));
    });

    it("names what accepting does, when the caller says it", () => {
        const { onAccept, onCancel } = show({ acceptLabel: "Drop policy" });
        expect(screen.queryByRole("button", { name: "Ok" })).toBeNull();
        fireEvent.click(screen.getByRole("button", { name: "Drop policy" }));
        expect(onAccept).toHaveBeenCalledTimes(1);
        expect(onCancel).not.toHaveBeenCalled();
    });

    it("says Ok otherwise", () => {
        show();
        expect(screen.getByRole("button", { name: "Ok" })).toBeTruthy();
    });
});
