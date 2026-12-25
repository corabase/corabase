import { afterEach, expect, it } from "@jest/globals";
import type { FindParams } from "@corabase/types";
import { fakeServer, manager, restoreNavigator, type Row } from "./support/offline-fake-server";
import type { LiveResult } from "../src/offline";

afterEach(restoreNavigator);

/**
 * A row created and deleted at once, in a list with more pages. The server's
 * update about the create arrives after the delete was answered and brings the
 * row back; the one about the delete has a full page without it. By the list's
 * order the row belongs on that page, so it is not merely on a later one.
 */
it("a deleted row that an overtaken update brought back leaves the list with the next one", async () => {
    const page: FindParams = { limit: 2, orderBy: ["n", "asc"] };
    const server = fakeServer();
    for (const n of [1, 3, 4]) server.rows.set(`p${n}`, { id: `p${n}`, n });
    const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    const find = server.client.find;
    server.client.find = async (params) => {
        const answer = await find(params);
        await wait(20);
        return answer;
    };
    const { offline, posts } = manager(server);
    const seen: LiveResult<Row>[] = [];
    posts.observe!(page, (result) => { seen.push(result); }, () => undefined);
    await wait(50);
    const says = (total: number, ...ns: number[]) => server.listeners[0]({
        data: ns.map((n) => ({ id: `p${n}`, n })), meta: { total, limit: 2, offset: 0, hasMore: true }
    });

    await posts.create({ n: 2 }, "p2");
    await posts.delete("p2");
    says(4, 1, 2);
    // Before the read that this one makes doubtful is answered.
    await wait(10);
    says(3, 1, 3);
    await wait(1_200);
    expect(seen.at(-1)!.data.map((row) => row.id)).toEqual(["p1", "p3"]);
    expect(seen.at(-1)!.meta.total).toBe(3);

    // An update that agrees asks for nothing.
    const reads = server.calls.length;
    says(3, 1, 3);
    await wait(50);
    expect(server.calls.length).toBe(reads);
    offline.dispose();
});
