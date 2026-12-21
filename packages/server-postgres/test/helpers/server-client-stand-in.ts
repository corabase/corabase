/**
 * A complete `CorabaseServerClient` for a test that reads one or two of its
 * members — `client.storage` in a hook's context, `corabase.sql` from inside a
 * backend's scope.
 *
 * The server builds its in-process client from `createCorabaseClient` and adds
 * the server-only members; this does the same, with every member the test did
 * not supply refusing when called, so a test that reaches past what it set up
 * fails naming what it reached. No request leaves the process: the transport's
 * `fetch` refuses too.
 */
import { createCorabaseClient } from "@corabase/client";
import { buildSdkData } from "@corabase/common";
import type { CorabaseServerClient, EmailService, PushService, StorageSource } from "@corabase/types";
import { unreadDriver } from "./spg-a-driver";

/** A member the test did not supply: calling it fails, naming it. */
function refusing(member: string): () => never {
    return () => {
        throw new Error(`this test's server client has no ${member}`);
    };
}

/** A storage source whose every operation refuses — an identity a test can compare against. */
export function refusingStorageSource(): StorageSource {
    return {
        putObject: refusing("storage.putObject"),
        getSignedUrl: refusing("storage.getSignedUrl"),
        getObject: refusing("storage.getObject"),
        deleteObject: refusing("storage.deleteObject"),
        listObjects: refusing("storage.listObjects")
    };
}

/** A `CorabaseServerClient` with `parts` in place of the refusing defaults. */
export function serverClientStandIn(parts: Partial<CorabaseServerClient> = {}): CorabaseServerClient {
    // `simulate` answers with a browser client (it carries `data`, not `dataAsAdmin`), which a server client has none of.
    const { simulate: _simulate, ...http } = createCorabaseClient({
        baseUrl: "http://server-client-stand-in.invalid",
        realtime: false,
        fetch: async () => {
            throw new Error("this test's server client sends no requests");
        }
    });
    const email: EmailService = {
        send: refusing("email.send"),
        isConfigured: () => false
    };
    const push: PushService = {
        isConfigured: () => false,
        publicKey: () => null,
        sendToUser: refusing("push.sendToUser"),
        sendToSubscriptions: refusing("push.sendToSubscriptions"),
        subscriptionsOf: refusing("push.subscriptionsOf")
    };
    return {
        ...http,
        dataAsAdmin: buildSdkData(unreadDriver()),
        email,
        push,
        sql: refusing("sql"),
        sqlAsAdmin: refusing("sqlAsAdmin"),
        bucket: refusing("bucket"),
        ...parts
    };
}
