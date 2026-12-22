/**
 * `updatePassword(id, hash, replacing)` writes only over the hash it was
 * judged from, and says whether it did: what keeps a sign-in that upgrades an
 * imported hash, or a password change, from undoing a reset that landed while
 * it was hashing.
 */
import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import { PGlite } from "@electric-sql/pglite";
import { ensureAuthTablesExist } from "../src/auth/ensure-tables";
import { PostgresAuthRepository } from "../src/auth/services";
import { createAuthSchema } from "../src/schema/auth-schema";
import { pgliteNodePg } from "./helpers/spg-b-pglite-node-pg";

describe("PostgresAuthRepository.updatePassword", () => {
    let pglite: PGlite;
    let repo: PostgresAuthRepository;

    beforeAll(async () => {
        pglite = new PGlite();
        const db = pgliteNodePg(pglite);
        await ensureAuthTablesExist(db);
        repo = new PostgresAuthRepository(db, createAuthSchema("cora"));
    }, 60_000);
    afterAll(() => pglite.close());

    it("leaves a hash that is not the one named", async () => {
        const { id } = await repo.createUser({ email: "a@corp.test", passwordHash: "first" });
        const stored = async () => (await repo.getUserById(id))?.passwordHash;

        expect(await repo.updatePassword(id, "second", "first")).toBe(true);
        expect(await repo.updatePassword(id, "third", "first")).toBe(false);
        expect(await stored()).toBe("second");

        expect(await repo.updatePassword(id, null)).toBe(true);
        expect(await repo.updatePassword(id, "fourth", "second")).toBe(false);
        expect(await stored()).toBeNull();
    });

    it("lets one of two at once write", async () => {
        const { id } = await repo.createUser({ email: "b@corp.test", passwordHash: "first" });
        const written = await Promise.all(["x", "y"].map(hash => repo.updatePassword(id, hash, "first")));
        expect(written.filter(Boolean)).toHaveLength(1);
    });
});
