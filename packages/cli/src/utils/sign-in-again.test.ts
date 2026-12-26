import { describe, expect, it } from "vitest";

import { failureOf, type ProjectTarget } from "./project-target";

const target: ProjectTarget = {
    kind: "server", baseUrl: "http://localhost:3001", label: "http://localhost:3001", credential: "session",
    request: async () => new Response(),
    bearer: async () => undefined
};
const refused = (code: string) => failureOf(403, { error: { code, message: "Enter your current password, or sign out and sign in again, to create an API key." } }, target, "Failed to create the key");

describe("a server that asks a person to sign in again first", () => {
    it.each(["REAUTHENTICATION_REQUIRED", "AAL2_REQUIRED"])("names the command that does it (%s)", (code) => {
        expect(refused(code).hint).toBe("Run `cora auth login` to sign in again, then this command within 10 minutes.");
    });

    it("says nothing of the sort for another refusal", () => {
        expect(refused("SCOPE_EXCEEDS_CREATOR").hint).toBeUndefined();
    });
});
