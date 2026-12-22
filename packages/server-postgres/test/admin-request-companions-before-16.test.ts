import { adminRequestCompanionsSafeForCli } from "../src/security/rls-enforcement";

/** A database that records no request roles, and answers for `cora_admin_request` as told. */
const database = (present: boolean) => async (text: string): Promise<Record<string, unknown>[]> => {
    if (/to_regrole\('cora_admin_request'\) IS NOT NULL AS present/.test(text)) return [{ present }];
    if (text.includes("AS others")) return [{ others: [], admins: true }];
    return [];
};

it("plans no companion TO a role the server does not have, as before PostgreSQL 16", async () => {
    expect(await adminRequestCompanionsSafeForCli(database(true))).toBe(true);
    expect(await adminRequestCompanionsSafeForCli(database(false))).toBe(false);
});
