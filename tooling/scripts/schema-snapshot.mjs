/**
 * The parts of `record-schema-snapshot.mts` that depend on the release being
 * recorded rather than on a database, so they can be tested without one.
 *
 * Since 0.40 the framework's tables live in `cora`: a boot moves a pre-0.40
 * database there and leaves `rebase` holding compatibility views only. The
 * script dumped `--schema=rebase` and seeded `cora.users`, half of each side of
 * that move: against a 0.40+ database the dump had no `CREATE TABLE` and the
 * script refused, and had it found tables, the uuid test (which read
 * `CREATE TABLE rebase.users`) would have missed them and seeded a text id.
 * One schema name now feeds the dump, the uuid test and the seed.
 */

/** The schema a release's framework tables live in: `cora` from 0.40, `rebase` before. */
export function frameworkSchemaFor(version) {
    const [major, minor] = String(version).split(".").map(part => Number.parseInt(part, 10));
    if (!Number.isInteger(major) || !Number.isInteger(minor)) {
        throw new Error(`Cannot tell which schema ${JSON.stringify(version)} keeps its tables in: not a version.`);
    }
    return major > 0 || minor >= 40 ? "cora" : "rebase";
}

/** `pg_dump` arguments for the schema-only, owner-free dump of one schema. */
export function dumpArgs(schema, databaseUrl) {
    return [
        "--schema-only",
        `--schema=${schema}`,
        "--no-owner",
        "--no-privileges",
        "--no-tablespaces",
        "--no-comments",
        databaseUrl
    ];
}

/** Whether the dumped `<schema>.users` table keys its rows by a uuid. */
export function usersIdIsUuid(dump, schema) {
    return new RegExp(`CREATE TABLE ${schema}\\.users \\(\\s*\\n\\s*id uuid\\b`, "i").test(dump);
}

/**
 * The synthetic seed appended to a snapshot: one user and two live sessions on
 * one device tuple, in the schema the dump created.
 */
export function seedSql(schema, seedUid, stamp) {
    return `
-- ── Seed ─────────────────────────────────────────────────────────────────────
-- Synthetic, and required: see schema-snapshots/README.md. One user and two live
-- sessions on one device tuple, which is the shape every rotation migration has
-- to preserve.

INSERT INTO ${schema}.users (id, email, display_name, roles, email_verified)
VALUES ('${seedUid}', 'recorded@${stamp}.test', 'Recorded User', ARRAY['admin'], TRUE);

-- session_started_at is set explicitly, and to the same instant as created_at,
-- because the column already exists in every era this script can record from —
-- it is added by the very migration that the older snapshots exist to test.
-- Leaving it to its DEFAULT now() would seed a row whose session apparently
-- began two days after its token was created, and upgrade-e2e.test.ts would
-- read that as the migration having back-filled from NOW(). Setting it turns
-- that assertion into the one worth making about a modern era: an existing
-- session start survives the upgrade untouched.
INSERT INTO ${schema}.refresh_tokens (uid, token_hash, expires_at, user_agent, ip_address, created_at, session_started_at)
VALUES
    ('${seedUid}', '${stamp}-token-a', NOW() + INTERVAL '30 days',
     'Mozilla/5.0 (recorded)', '203.0.113.20', NOW() - INTERVAL '2 days', NOW() - INTERVAL '2 days'),
    ('${seedUid}', '${stamp}-token-b', NOW() + INTERVAL '30 days',
     'Mozilla/5.0 (recorded)', '203.0.113.21', NOW() - INTERVAL '6 hours', NOW() - INTERVAL '6 hours');
`;
}
