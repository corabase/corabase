/**
 * A refresh in flight can write its token after "sign out everywhere" has
 * deleted the ones it could see. The refresh token was refused for beginning
 * before the revocation mark; the access tokens of the session were judged by
 * the second they were minted in, and one from the second of the sign-out lived
 * out its hour. The session's own start says which side of the mark it is on.
 */
import { randomUUID } from "crypto";
import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import { PGlite } from "@electric-sql/pglite";
import { ensureAuthTablesExist } from "../src/auth/ensure-tables";
import { PostgresAuthRepository } from "../src/auth/services";
import { pgliteNodePg } from "./helpers/spg-b-pglite-node-pg";

describe("PostgresAuthRepository.getAccountAccessState", () => {
    let pglite: PGlite;
    let repo: PostgresAuthRepository;

    beforeAll(async () => {
        pglite = new PGlite();
        const db = pgliteNodePg(pglite);
        await ensureAuthTablesExist(db);
        repo = new PostgresAuthRepository(db);
    }, 60_000);
    afterAll(() => pglite.close());

    async function sessionStartedAt(uid: string, startedAt: Date): Promise<string> {
        const id = randomUUID();
        await repo.createRefreshToken(uid, randomUUID(), new Date(Date.now() + 60_000), "ua", "192.0.2.1", { id, startedAt, aal: "aal1", method: "password" });
        return id;
    }

    it("has a session that began before the revocation mark for ended, whatever rows it has left", async () => {
        const { id: uid } = await repo.createUser({ email: "a@corp.test" });
        const mark = new Date();
        const before = await sessionStartedAt(uid, new Date(mark.getTime() - 1));
        expect((await repo.getAccountAccessState(uid, before))?.sessionActive).toBe(true);

        await repo.setTokensValidAfter(uid, mark);

        expect((await repo.getAccountAccessState(uid, before))?.sessionActive).toBe(false);
        expect((await repo.getAccountAccessState(uid, await sessionStartedAt(uid, mark)))?.sessionActive).toBe(true);
    });
});
