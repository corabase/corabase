import React, { useState } from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { AuthControllerContext } from "../../src/contexts/AuthControllerContext";
import { UserSettingsView } from "../../src/components/UserSettingsView";
import "@testing-library/jest-dom";
import type { User } from "@corabase/types";
import { fakeAuthController, fakeUser } from "../helpers/fakes";

/**
 * A password change signs the user out once.
 *
 * The server ends every session on a password change, so the Corabase auth
 * controller signs out as part of `changePassword`. The settings view then
 * signed out again two seconds later, on a timer it never cancelled — so
 * SIGNED_OUT and the app's `onSignOut` fired twice for one password change.
 */

jest.mock("../../src/hooks", () => {
    const original = jest.requireActual("../../src/hooks");
    return {
        ...original,
        useTranslation: () => ({ t: (key: string) => key })
    };
});

type Harness = { signOuts: number };

/**
 * A controller that behaves like `useCorabaseAuthController`: `changePassword`
 * resolves and has already signed the user out.
 */
function Host({ harness, unmountOnSignOut }: { harness: Harness; unmountOnSignOut: boolean }) {
    const [user, setUser] = useState<User | null>(fakeUser({ uid: "u1", email: "u1@corabase.dev" }));
    const signOut = async () => {
        harness.signOuts++;
        setUser(null);
    };
    const authController = {
        ...fakeAuthController({ user, getAuthToken: async () => "t", signOut }),
        changePassword: async () => {
            await signOut();
        }
    };
    return (
        <AuthControllerContext.Provider value={authController}>
            {(!unmountOnSignOut || user) && <UserSettingsView/>}
        </AuthControllerContext.Provider>
    );
}

async function changePassword() {
    fireEvent.mouseDown(screen.getByRole("tab", { name: "security" }));
    fireEvent.change(screen.getByLabelText("current_password"), { target: { value: "0ldPassword!" } });
    fireEvent.change(screen.getByLabelText("new_password"), { target: { value: "N3wPassword!" } });
    fireEvent.change(screen.getByLabelText("confirm_password"), { target: { value: "N3wPassword!" } });
    await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "change_password" }));
    });
}

describe("UserSettingsView password change", () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    it.each([
        ["stays mounted", false],
        ["is unmounted by the sign-out", true]
    ])("signs out once when the view %s", async (_label, unmountOnSignOut) => {
        const harness: Harness = { signOuts: 0 };
        render(<Host harness={harness} unmountOnSignOut={unmountOnSignOut}/>);

        await changePassword();
        await act(async () => {
            jest.advanceTimersByTime(5000);
        });

        expect(harness.signOuts).toBe(1);
    });
});

describe("UserSettingsView email change", () => {
    type ChangeEmail = (email: string, options?: { password?: string }) => Promise<{ pendingEmail: string; expiresAt: string }>;
    function EmailHost({ changeEmail, pendingEmail, providerId = "google", signOut = async () => undefined }: {
        changeEmail: ChangeEmail;
        pendingEmail?: string;
        providerId?: string;
        signOut?: () => Promise<void>;
    }) {
        const authController = {
            ...fakeAuthController({ user: fakeUser({ uid: "u1", email: "me@corp.com", displayName: "Me", providerId, pendingEmail: pendingEmail ?? null }), signOut }),
            changeEmail
        };
        return (
            <AuthControllerContext.Provider value={authController}>
                <UserSettingsView/>
            </AuthControllerContext.Provider>
        );
    }

    it("asks for the new address and says a link is on its way", async () => {
        const changeEmail = jest.fn(async (email: string) => ({ pendingEmail: email, expiresAt: "2026-10-03T10:00:00.000Z" }));
        render(<EmailHost changeEmail={changeEmail}/>);

        const field = screen.getByLabelText("email_address");
        expect((field as HTMLInputElement).value).toBe("me@corp.com");
        expect(screen.getByRole("button", { name: "email_change_button" })).toBeDisabled();
        fireEvent.change(field, { target: { value: "new@corp.com" } });
        await act(async () => {
            fireEvent.click(screen.getByRole("button", { name: "email_change_button" }));
        });

        expect(changeEmail).toHaveBeenCalledWith("new@corp.com", { password: undefined });
        expect(screen.getByText("email_change_pending")).toBeInTheDocument();
    });

    const submit = () => act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "email_change_button" }));
    });
    const refusal = (needs: string) => Object.assign(new Error("server words"), { code: "REAUTHENTICATION_REQUIRED", details: { needs } });

    it("asks someone who signed in with a password for it", async () => {
        const changeEmail = jest.fn<ReturnType<ChangeEmail>, Parameters<ChangeEmail>>(async (email) => ({ pendingEmail: email, expiresAt: "2026-10-03T10:00:00.000Z" }));
        render(<EmailHost changeEmail={changeEmail} providerId="password"/>);
        fireEvent.change(screen.getByLabelText("email_address"), { target: { value: "new@corp.com" } });
        expect(screen.getByRole("button", { name: "email_change_button" })).toBeDisabled();
        fireEvent.change(screen.getByLabelText("current_password"), { target: { value: "0ldPassword!" } });
        await submit();
        expect(changeEmail).toHaveBeenCalledWith("new@corp.com", { password: "0ldPassword!" });
        expect(screen.getByLabelText<HTMLInputElement>("current_password").value).toBe("");
    });

    it("asks for the password when the server says the account has one", async () => {
        const changeEmail = jest.fn<ReturnType<ChangeEmail>, Parameters<ChangeEmail>>(async () => { throw refusal("password"); });
        render(<EmailHost changeEmail={changeEmail}/>);
        expect(screen.queryByLabelText("current_password")).toBeNull();
        fireEvent.change(screen.getByLabelText("email_address"), { target: { value: "new@corp.com" } });
        await submit();
        expect(screen.getByText("email_change_needs_password")).toBeInTheDocument();
        fireEvent.change(screen.getByLabelText("current_password"), { target: { value: "wrong" } });
        changeEmail.mockRejectedValueOnce(Object.assign(new Error("server words"), { code: "INVALID_CREDENTIALS" }));
        await submit();
        expect(screen.getByText("auth_verify_email_wrong_password")).toBeInTheDocument();
        expect(screen.getByLabelText("current_password")).toBeInTheDocument();
    });

    it("offers to sign in again when the account has none and the sign-in is old", async () => {
        const signOut = jest.fn(async () => undefined);
        render(<EmailHost changeEmail={async () => { throw refusal("recent_sign_in"); }} signOut={signOut}/>);
        fireEvent.change(screen.getByLabelText("email_address"), { target: { value: "new@corp.com" } });
        await submit();
        expect(screen.getByText("email_change_needs_sign_in")).toBeInTheDocument();
        expect(screen.queryByLabelText("current_password")).toBeNull();
        await act(async () => {
            fireEvent.click(screen.getByRole("button", { name: "auth_mfa_sign_in_again" }));
        });
        expect(signOut).toHaveBeenCalledTimes(1);
    });

    it("says what a refusal means rather than the server's words", async () => {
        const changeEmail = jest.fn(async () => {
            throw Object.assign(new Error("Email already registered"), { code: "EMAIL_EXISTS" });
        });
        render(<EmailHost changeEmail={changeEmail}/>);

        fireEvent.change(screen.getByLabelText("email_address"), { target: { value: "taken@corp.com" } });
        await act(async () => {
            fireEvent.click(screen.getByRole("button", { name: "email_change_button" }));
        });

        expect(screen.getByText("email_change_taken")).toBeInTheDocument();
    });

    it("shows a change that is already waiting", () => {
        render(<EmailHost changeEmail={jest.fn(async () => ({ pendingEmail: "", expiresAt: "" }))} pendingEmail="waiting@corp.com"/>);
        expect(screen.getByText("email_change_pending")).toBeInTheDocument();
    });

    it("is not offered by a controller that cannot change an address", () => {
        const authController = fakeAuthController({ user: fakeUser({ uid: "u1", email: "me@corp.com" }) });
        render(
            <AuthControllerContext.Provider value={authController}>
                <UserSettingsView/>
            </AuthControllerContext.Provider>
        );
        expect(screen.queryByRole("button", { name: "email_change_button" })).toBeNull();
    });
});

/**
 * The sessions tab speaks the user's language: its line under each device
 * and its revoke button's accessible name were English literals.
 */
describe("UserSettingsView sessions", () => {
    it("labels a session and its revoke button through translations", async () => {
        const authController = {
            ...fakeAuthController({ user: fakeUser({ uid: "u1", email: "me@corp.com" }) }),
            fetchSessions: async () => [
                { id: "s1", userAgent: "Firefox", ipAddress: null, createdAt: "2026-10-01T10:00:00.000Z", isCurrentSession: true }
            ],
            revokeSession: async () => undefined
        };
        render(
            <AuthControllerContext.Provider value={authController}>
                <UserSettingsView/>
            </AuthControllerContext.Provider>
        );
        await act(async () => {
            fireEvent.mouseDown(screen.getByRole("tab", { name: "sessions" }));
        });

        expect(screen.getByText("session_details")).toBeInTheDocument();
        expect(screen.queryByText(/IP:|Unknown|Created:/)).toBeNull();
        expect(screen.getByRole("button", { name: "revoke_session" })).toBeInTheDocument();
    });
});

/**
 * Revoking two sessions one after the other, the second clicked while the
 * first is still in flight. Each revoke removed its row from the list as it
 * stood when it was clicked, so the second to finish put back the row the
 * first had removed — a session already ended, listed as active.
 */
describe("UserSettingsView session revoke", () => {
    function SessionsHost({ revokeSession }: { revokeSession: (id: string) => Promise<void> }) {
        const authController = {
            ...fakeAuthController({ user: fakeUser({ uid: "u1", email: "me@corp.com" }) }),
            fetchSessions: async () => [
                { id: "s1", userAgent: "Laptop", createdAt: "2026-01-03T00:00:00Z" },
                { id: "s2", userAgent: "Phone", createdAt: "2026-01-02T00:00:00Z" },
                { id: "s3", userAgent: "Tablet", createdAt: "2026-01-01T00:00:00Z" }
            ],
            revokeSession
        };
        return (
            <AuthControllerContext.Provider value={authController}>
                <UserSettingsView/>
            </AuthControllerContext.Provider>
        );
    }

    it("keeps a session revoked while another revoke is in flight", async () => {
        const pending = new Map<string, () => void>();
        const revokeSession = (id: string) => new Promise<void>(resolve => { pending.set(id, resolve); });
        render(<SessionsHost revokeSession={revokeSession}/>);

        await act(async () => {
            fireEvent.mouseDown(screen.getByRole("tab", { name: "sessions" }));
        });
        expect(await screen.findByText("Phone")).toBeInTheDocument();

        const revokeButtons = () => screen.getAllByRole("button", { name: "revoke_session" });
        // Laptop's and Phone's rows, newest first.
        fireEvent.click(revokeButtons()[0]);
        fireEvent.click(revokeButtons()[0]);
        expect(pending.size).toBe(2);

        await act(async () => { pending.get("s1")!(); });
        await act(async () => { pending.get("s2")!(); });

        expect(screen.queryByText("Laptop")).not.toBeInTheDocument();
        expect(screen.queryByText("Phone")).not.toBeInTheDocument();
        expect(screen.getByText("Tablet")).toBeInTheDocument();
    });
});

/**
 * The photo field is empty for anyone without a photo. Sent as it stood, it
 * was refused as an invalid URL, so such a user could not save their name.
 */
describe("UserSettingsView profile", () => {
    async function save(photoURL: string | null, edit?: string) {
        const updateProfile = jest.fn(async () => undefined);
        const authController = {
            ...fakeAuthController({ user: fakeUser({ uid: "u1", email: "me@corp.com", displayName: "Me", photoURL }) }),
            updateProfile
        };
        render(
            <AuthControllerContext.Provider value={authController}>
                <UserSettingsView/>
            </AuthControllerContext.Provider>
        );
        fireEvent.change(screen.getByLabelText("display_name"), { target: { value: "Ann" } });
        if (edit !== undefined) fireEvent.change(screen.getByLabelText("photo_url"), { target: { value: edit } });
        await act(async () => {
            fireEvent.click(screen.getByRole("button", { name: "save_profile" }));
        });
        return updateProfile;
    }

    it("saves a name without sending a photo the user does not have", async () => {
        expect(await save(null)).toHaveBeenCalledWith("Ann", undefined);
    });

    it("sends the photo a user has", async () => {
        expect(await save("https://corp.com/me.png")).toHaveBeenCalledWith("Ann", "https://corp.com/me.png");
    });

    it("sends an empty photo when the user removes theirs", async () => {
        expect(await save("https://corp.com/me.png", "")).toHaveBeenCalledWith("Ann", "");
    });

    it("says that a photo's address is none, in the user's language", async () => {
        expect(await save(null, "me.png")).not.toHaveBeenCalled();
        expect(screen.getByText("validation_url")).toBeInTheDocument();
    });

    it("says that it saved, until the next change", async () => {
        await save(null);
        expect(screen.getByText("saved_correctly")).toBeInTheDocument();
        fireEvent.change(screen.getByLabelText("display_name"), { target: { value: "Anna" } });
        expect(screen.queryByText("saved_correctly")).toBeNull();
    });

    it("keeps what was typed when another tab is looked at, or the session is renewed", async () => {
        const host = (displayName: string) => {
            const authController = {
                ...fakeAuthController({ user: fakeUser({ uid: "u1", email: "me@corp.com", displayName }) }),
                fetchSessions: async () => []
            };
            return (
                <AuthControllerContext.Provider value={authController}>
                    <UserSettingsView/>
                </AuthControllerContext.Provider>
            );
        };
        const { rerender } = render(host("Me"));
        fireEvent.change(screen.getByLabelText("display_name"), { target: { value: "Ann" } });
        await act(async () => { fireEvent.mouseDown(screen.getByRole("tab", { name: "sessions" })); });
        await act(async () => { fireEvent.mouseDown(screen.getByRole("tab", { name: "profile" })); });
        expect(screen.getByLabelText<HTMLInputElement>("display_name").value).toBe("Ann");
        // A user object of its own, with nothing changed in it.
        rerender(host("Me"));
        expect(screen.getByLabelText<HTMLInputElement>("display_name").value).toBe("Ann");
        rerender(host("Anna"));
        expect(screen.getByLabelText<HTMLInputElement>("display_name").value).toBe("Anna");
    });
});

/** It ends this session too, and did so on the click. */
describe("UserSettingsView revoke all sessions", () => {
    it("asks first, and says that this device is signed out too", async () => {
        const revokeAllSessions = jest.fn(async () => undefined);
        const authController = {
            ...fakeAuthController({ user: fakeUser({ uid: "u1", email: "me@corp.com" }) }),
            fetchSessions: async () => [{ id: "s1", userAgent: "Laptop", createdAt: "2026-01-03T00:00:00Z" }],
            revokeAllSessions
        };
        render(
            <AuthControllerContext.Provider value={authController}>
                <UserSettingsView/>
            </AuthControllerContext.Provider>
        );
        await act(async () => { fireEvent.mouseDown(screen.getByRole("tab", { name: "sessions" })); });
        fireEvent.click(await screen.findByRole("button", { name: "revoke_all_sessions" }));
        expect(revokeAllSessions).not.toHaveBeenCalled();
        const dialog = screen.getByRole("dialog");
        expect(within(dialog).getByText("revoke_all_sessions_body")).toBeInTheDocument();
        await act(async () => { fireEvent.click(within(dialog).getByRole("button", { name: "revoke_all_sessions" })); });
        expect(revokeAllSessions).toHaveBeenCalledTimes(1);
    });
});
