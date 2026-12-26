/**
 * @jest-environment jsdom
 */
import React from "react";
import { expect, it, jest } from "@jest/globals";
import { fireEvent, render, screen } from "@testing-library/react";

jest.mock("@corabase/app", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

import { RenameGroupDialog } from "../../src/components/HomePage/RenameGroupDialog";

/**
 * With a Japanese or Chinese keyboard Enter picks the characters first. It
 * renamed the group to the half-typed word and closed the dialog.
 */
it.each([{ isComposing: true }, { keyCode: 229 }])("the Enter of an input method does not rename the group: %j", (mark) => {
    const onRename = jest.fn();
    render(<RenameGroupDialog open initialName="Orders" existingGroupNames={[]} onClose={() => undefined} onRename={onRename}/>);
    const field = screen.getByRole("textbox");
    fireEvent.change(field, { target: { value: "ちゅうもん" } });
    fireEvent.keyDown(field, { key: "Enter", ...mark });
    expect(onRename).not.toHaveBeenCalled();
    fireEvent.change(field, { target: { value: "注文" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(onRename).toHaveBeenCalledWith("注文");
});
