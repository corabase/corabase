/**
 * Why `input` cannot be this project's `DATABASE_URL`, or null when it can.
 *
 * The runtime refuses anything that is not a URL, and only a Postgres one can
 * work, so the commands that read one refuse the same, before anything is
 * started or written on it.
 * The value itself is never repeated back: it may hold a password.
 */
export function databaseUrlProblem(input: string): string | null {
    const expected = "(expected postgresql://user:password@host:5432/database)";
    let parsed: URL;
    try {
        parsed = new URL(input.trim());
    } catch {
        // The usual one: a generated password pasted as it is.
        const password = /^postgres(ql)?:\/\//i.test(input.trim())
            ? "; in the password, write @ # / : as %40 %23 %2F %3A"
            : "";
        return `not a PostgreSQL connection string ${expected}${password}`;
    }
    if (parsed.protocol !== "postgresql:" && parsed.protocol !== "postgres:") {
        return `not a PostgreSQL connection string: it starts with ${parsed.protocol}// ${expected}`;
    }
    return null;
}

const NAMED_BY: Record<string, string> = {
    "flag": "--database-url",
    "environment": "DATABASE_URL in the environment",
    "env-file": "DATABASE_URL in .env",
    "branch": "DATABASE_URL in .env"
};

/** The sentence for a database the project names in a value that is no Postgres URL, or null. */
export function databaseUrlRefusal(url: string, source: string): string | null {
    const problem = databaseUrlProblem(url);
    return problem && `${NAMED_BY[source] ?? "DATABASE_URL"} is ${problem}.`;
}
