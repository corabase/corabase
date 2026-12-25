/**
 * @jest-environment jsdom
 */
import React from "react";
import { describe, expect, it, jest } from "@jest/globals";
import { render, screen } from "@testing-library/react";

/**
 * A refused save adds its reason under the form, and no second set of buttons.
 *
 * The record's bar has Save, "create and close" and the record's actions. The
 * line that said why the save was refused brought them all once more.
 */

jest.mock("../../src/hooks/useAdminContext", () => {
    const context = { sidePanelController: {} };
    return { useAdminContext: () => context };
});
jest.mock("../../src/hooks/useChildViewSource", () => ({ useChildViewSource: () => undefined }));
jest.mock("@corabase/app", () => {
    const overrides: Record<string, unknown> = {
        usePermissions: () => ({ canCreate: () => true, canDelete: () => true }),
        useCustomizationController: () => ({ rowActions: [] }),
        useTranslation: () => ({ t: (key: string) => key })
    };
    return new Proxy({}, {
        get: (_t, key: string | symbol) =>
            (typeof key === "string" && key in overrides)
                ? overrides[key]
                : (jest.requireActual("@corabase/app") as Record<string | symbol, unknown>)[key]
    });
});

import { EditFormActions } from "../../src/components/EditFormActions";
import { fakeCollection, fakeFormContext, fakeFormex } from "../helpers/fakes";

function show(savingError: Error | undefined, showDefaultActions: boolean) {
    const values: Record<string, unknown> = { title: "a" };
    render(<EditFormActions
        collection={fakeCollection("posts")}
        path="posts"
        savingError={savingError}
        formex={fakeFormex(values)}
        disabled={false}
        status="new"
        openRowMode="dialog"
        showDefaultActions={showDefaultActions}
        pluginActions={[]}
        navigateBack={() => undefined}
        formContext={fakeFormContext(values)}/>);
}

describe("the bar under the form", () => {
    it("has only the reason when the record's bar has the buttons", () => {
        show(new Error("email: Not an email address"), false);
        expect(screen.getByText("email: Not an email address")).toBeTruthy();
        expect(screen.queryAllByRole("button")).toEqual([]);
    });

    it("has the buttons when nothing else does", () => {
        show(undefined, true);
        expect(screen.getByRole("button", { name: "create_and_close" })).toBeTruthy();
        expect(screen.getByRole("button", { name: "create" })).toBeTruthy();
    });
});
