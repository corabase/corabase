/**
 * @jest-environment jsdom
 */
import { en } from "../../app/src/locales/en";
import React from "react";
import { render } from "@testing-library/react";
import type { CorabaseStudioConfig } from "@corabase/app";

let activeRegistration: CorabaseStudioConfig | null = null;
let registerCalls = 0;
let unregisterCalls = 0;

const dispatch = {
    registerStudio: (config: CorabaseStudioConfig) => {
        activeRegistration = config;
        registerCalls += 1;
    },
    unregisterStudio: () => {
        activeRegistration = null;
        unregisterCalls += 1;
    }
};

const translation = {
    t: (key: string) => en[key as keyof typeof en] ?? key,
    i18n: { language: "en" }
};

const mockAuth: {
    user?: { uid: string; email: string; roles: string[] } | null;
    heldScopes?: string[];
} = {};

jest.mock("@corabase/app", () => ({
    useAuthController: () => mockAuth,
    useTranslation: () => translation,
    useNavigationGroupLabel: () => (group: string) => group,
    useCorabaseRegistryDispatch: () => dispatch,
    useCorabaseEmbedHost: () => undefined
}));

jest.mock("../src/components/StudioHomePage", () => ({
    StudioHomePage: () => null
}));

import { CorabaseStudio, isStudioRolePermitted } from "../src/components/CorabaseStudio";

describe("<CorabaseStudio allowedRoles>", () => {
    beforeEach(() => {
        activeRegistration = null;
        registerCalls = 0;
        unregisterCalls = 0;
        mockAuth.user = null;
        mockAuth.heldScopes = undefined;
    });

    test("withholds Studio registration for client staff roles and registers it for allowed developer roles", () => {
        mockAuth.user = { uid: "u-ops", email: "ops@client.com", roles: ["admin", "ops"] };
        const { rerender } = render(<CorabaseStudio tools={["sql"]} allowedRoles={["developer"]} />);

        expect(activeRegistration).toBeNull();
        expect(registerCalls).toBe(0);
        expect(unregisterCalls).toBe(1);

        // Switching to an agency developer session registers Studio without remounting on inline allowedRoles arrays
        mockAuth.user = { uid: "u-dev", email: "dev@agency.io", roles: ["admin", "developer"] };
        rerender(<CorabaseStudio tools={["sql"]} allowedRoles={["developer"]} />);

        expect(activeRegistration).not.toBeNull();
        expect((activeRegistration?.devViews ?? []).map(v => v.slug)).toEqual(["sql"]);
        const callsAfterRegister = registerCalls;

        // Re-rendering with a fresh inline allowedRoles array does not tear down active Studio views
        rerender(<CorabaseStudio tools={["sql"]} allowedRoles={["developer"]} />);
        expect(registerCalls).toBe(callsAfterRegister);

        // Signing out or switching back to a client role unregisters Studio immediately
        mockAuth.user = { uid: "u-ops", email: "ops@client.com", roles: ["ops"] };
        rerender(<CorabaseStudio tools={["sql"]} allowedRoles={["developer"]} />);
        expect(activeRegistration).toBeNull();
    });

    test("isStudioRolePermitted handles omitted, empty, and multi-role allow-lists", () => {
        expect(isStudioRolePermitted(undefined, undefined)).toBe(true);
        expect(isStudioRolePermitted(undefined, ["ops"])).toBe(true);
        expect(isStudioRolePermitted([], ["admin", "developer"])).toBe(false);
        expect(isStudioRolePermitted(["developer", "agency_lead"], ["ops", "agency_lead"])).toBe(true);
        expect(isStudioRolePermitted(["developer"], ["admin"])).toBe(false);
    });
});
