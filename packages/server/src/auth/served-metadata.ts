import { restrictedKeys } from "@corabase/common";
import type { TableDescriptor } from "@corabase/types";
import { camelCase } from "@corabase/utils";
import type { UserData } from "./interfaces";

/**
 * An account's `metadata` as an answer of the auth routes carries it.
 *
 * The repository puts every column the users table adds in there, for hooks and
 * the server's own code, which read all of them. An answer is read by the
 * account's holder, so what the table's rules withhold from their `roles`
 * (`.private()`, `.access({ read })`) comes out, as it does of `/api/data`.
 */
export function servedMetadata(
    user: { metadata?: UserData["metadata"] | null },
    roles: string[],
    table: TableDescriptor | undefined
): Record<string, unknown> {
    const metadata = user.metadata ?? {};
    if (!table) return metadata;
    // The repository spells a column's key its own way (`creditScore` is `creditscore`).
    const refused = new Set([...restrictedKeys(table, { roles }, "read").refused].map(camelCase));
    const columns = new Set(table.columns.flatMap(({ key, column }) => [camelCase(key), camelCase(column)]));
    // With `metadata` itself withheld, only the columns beside it are left.
    return Object.fromEntries(Object.entries(metadata).filter(([key]) =>
        !refused.has(camelCase(key)) && (!refused.has("metadata") || columns.has(camelCase(key)))));
}
