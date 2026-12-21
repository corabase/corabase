/**
 * @jest-environment jsdom
 */
import React from "react";
import type { AnySlotContribution } from "@corabase/cms";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { CorabaseAuthGate } from "@corabase/cms";
import { authControllerFor, InCorabase, userWith } from "./recipe_harness";
import { BrandedLoginView } from "../../recipes/custom-login";

// The slot hands the screen its props, typed: no cast between the recipe and the place.
const slots: AnySlotContribution[] = [{ slot: "auth.login", Component: BrandedLoginView }];

describe("recipe: custom login screen", () => {

    it("replaces the built-in login screen and signs in with email and password", async () => {
        const emailPasswordLogin = jest.fn(async () => undefined);
        render(<InCorabase auth={authControllerFor(null, { emailPasswordLogin })} slots={slots}>
            <CorabaseAuthGate><div>the admin</div></CorabaseAuthGate>
        </InCorabase>);

        expect(await screen.findByText("Acme back office")).toBeTruthy();
        await act(async () => {
            fireEvent.change(screen.getByLabelText("Email"), { target: { value: "ada@example.com" } });
            fireEvent.change(screen.getByLabelText("Password"), { target: { value: "hunter2" } });
        });
        fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

        await waitFor(() => expect(emailPasswordLogin).toHaveBeenCalledWith("ada@example.com", "hunter2"));
    });

    it("shows why sign-in failed", async () => {
        const emailPasswordLogin = jest.fn(async () => {
            throw new Error("Wrong email or password");
        });
        render(<InCorabase auth={authControllerFor(null, { emailPasswordLogin })} slots={slots}>
            <CorabaseAuthGate><div>the admin</div></CorabaseAuthGate>
        </InCorabase>);

        await act(async () => {
            fireEvent.change(await screen.findByLabelText("Email"), { target: { value: "ada@example.com" } });
            fireEvent.change(screen.getByLabelText("Password"), { target: { value: "nope" } });
        });
        fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

        expect((await screen.findByRole("alert")).textContent).toBe("Wrong email or password");
    });

    it("gives way to the admin once someone is signed in", async () => {
        render(<InCorabase user={userWith("ada")} slots={slots}>
            <CorabaseAuthGate><div>the admin</div></CorabaseAuthGate>
        </InCorabase>);
        expect(await screen.findByText("the admin")).toBeTruthy();
        expect(screen.queryByText("Acme back office")).toBeNull();
    });
});
