/**
 * What a project must be told of on the way to 1.0 because no compiler says
 * it: a call that now asks for a password, and an answer that can hold no user.
 */
import { describe, expect, it } from "vitest";
import * as tsm from "ts-morph";
import { findChangedCalls } from "./changed-calls";

/** `line name section` of each call listed in one file. */
const listed = (...lines: string[]): string[] => [...findChangedCalls(new Map([["a.tsx", lines.join("\n")]]), tsm)]
    .flatMap(([, found]) => found.map(({ line, message }) => `${line} ${/^`(\w+)/.exec(message)?.[1]} ${/section (\d+)/.exec(message)?.[1]}`));

describe("a call that now asks for the current password", () => {
    it("is listed where none is given", () => {
        expect(listed(
            "await client.auth.changeEmail(email);",
            "await client.auth!.mfa.enroll();",
            "await client.auth.mfa.enroll({ friendlyName: \"Phone\" });",
            "await client.auth.linkProvider(\"google\", { idToken });",
            "await client.personalKeys?.createKey({ name: \"CI\", scopes });",
            "const { changeEmail: change } = useAuthController(); await change(email);",
            "useAuthController().changeEmail(email, {});",
            "auth.approveDeviceLogin(code);"
        )).toEqual(["1 changeEmail 201", "2 enroll 202", "3 enroll 202", "4 linkProvider 202", "5 createKey 203", "6 changeEmail 201", "7 changeEmail 201", "8 approveDeviceLogin 203"]);
    });

    it("is not listed where one is given, may be, or the function is another", () => {
        expect(listed(
            "await client.auth.changeEmail(email, { password });",
            "await client.auth.changeEmail(email, options);",
            "await client.auth.changeEmail(...args);",
            "await client.auth.mfa.enroll({ friendlyName: \"Phone\", ...proof });",
            "await client.auth.linkProvider(\"github\", { code }, { linkProof });",
            "await client.apiKeys.createKey({ name: \"CI\", scopes });",
            "await courses.enroll(student);",
            "const auth = { changeEmail: (to: string) => to }; auth.changeEmail(\"x\");",
            "function changeEmail(to: string) { return to; } changeEmail(\"x\");"
        )).toEqual([]);
    });
});

describe("linkAnonymous()", () => {
    it("is listed where its answer is read, and not where it is dropped or checked", () => {
        expect(listed("const { user } = await client.auth.linkAnonymous(email, password);", "show(user.uid);")).toEqual(["1 linkAnonymous 204"]);
        expect(listed("await client.auth.linkAnonymous(email, password);")).toEqual([]);
        expect(listed("const linked = await client.auth.linkAnonymous(email, password);", "if (!linked.confirmationRequired) show(linked.user.uid);")).toEqual([]);
    });
});
