/**
 * Updating one field of an account leaves its `metadata` alone.
 *
 * `updateUser` wrote `metadata` whether or not it was given any, so saving a
 * profile, signing in through a provider and an administrator's rename each
 * emptied it — what the app kept there, and which roles the platform hosting
 * the backend had granted.
 */
import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import { PGlite } from "@electric-sql/pglite";
import { pgliteNodePg } from "./helpers/spg-b-pglite-node-pg";
import { ensureAuthTablesExist } from "../src/auth/ensure-tables";
import { PostgresAuthRepository } from "../src/auth/services";
import { createAuthSchema } from "../src/schema/auth-schema";
import { asCorabasePgTable } from "../src/types";

describe("PostgresAuthRepository.updateUser", () => {
    let pglite: PGlite;
    let repo: PostgresAuthRepository;

    beforeAll(async () => {
        pglite = new PGlite();
        await pglite.waitReady;
        const db = pgliteNodePg(pglite);
        await ensureAuthTablesExist(db);
        const schema = createAuthSchema("cora");
        repo = new PostgresAuthRepository(db, {
            users: asCorabasePgTable(schema.users),
            refreshTokens: asCorabasePgTable(schema.refreshTokens),
            passwordResetTokens: asCorabasePgTable(schema.passwordResetTokens),
            userIdentities: asCorabasePgTable(schema.userIdentities),
            magicLinkTokens: asCorabasePgTable(schema.magicLinkTokens)
        });
    }, 60_000);

    afterAll(async () => {
        await pglite.close();
    });

    it("keeps the metadata it was not given", async () => {
        const { id } = await repo.createUser({ email: "kept@corp.test", metadata: { plan: "pro" } });
        expect((await repo.updateUser(id, { displayName: "Ada", email: "ada@corp.test" }))?.metadata).toEqual({ plan: "pro" });
        expect(await repo.getUserById(id)).toMatchObject({ displayName: "Ada", email: "ada@corp.test", metadata: { plan: "pro" } });
    });

    it("replaces it with what it was given, an empty one included", async () => {
        const { id } = await repo.createUser({ email: "replaced@corp.test", metadata: { plan: "pro", seats: 3 } });
        expect((await repo.updateUser(id, { metadata: { plan: "free" } }))?.metadata).toEqual({ plan: "free" });
        expect((await repo.updateUser(id, { metadata: {} }))?.metadata).toEqual({});
    });

    it("gives a new account an empty one", async () => {
        expect((await repo.createUser({ email: "new@corp.test" })).metadata).toEqual({});
    });
});
