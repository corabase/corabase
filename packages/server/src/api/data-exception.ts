/**
 * The sentence a `INVALID_FILTER_VALUE` answer carries.
 *
 * Built from Postgres's own wording rather than passed through, because the
 * driver hands the whole failed statement over as `error.message` and this one
 * goes to the caller in production too. What is quoted back is the type name
 * and the literal the caller themselves sent — never a table, a column list or
 * a statement.
 *
 * The three shapes are the ones a filter actually produces: an unparseable
 * literal (22P02, `?id=eq.abc`), a value outside an enum's labels (22P02 with
 * different wording), and a number past the column type's range (22003). A
 * fourth SQLSTATE in class 22 lands on the general sentence, which still says
 * the useful thing: it is the value that is wrong, not the server.
 */
export function describeDataException(dbError?: { message?: string; column?: string } | null): string {
    const message = dbError?.message ?? "";
    const column = dbError?.column ? ` for column "${dbError.column}"` : "";

    // `eq.null` compares against the four-character string — it has to, or a
    // text column could not be searched for it — so on any other type it lands
    // here. The caller almost always meant the null test, so say its spelling.
    const nullHint = (literal: string) => literal.toLowerCase() === "null"
        ? " To match rows where it is empty, filter with `isnull.null` (`[\"is-null\", null]` as a JSON tuple)."
        : "";

    const syntax = message.match(/invalid input syntax for type ([\w ]+): "(.*)"/);
    if (syntax) return `"${syntax[2]}" is not a valid ${syntax[1]}${column}.${nullHint(syntax[2])}`;

    const enumValue = message.match(/invalid input value for enum ([\w."]+): "(.*)"/);
    if (enumValue) return `"${enumValue[2]}" is not one of the values of ${enumValue[1]}${column}.${nullHint(enumValue[2])}`;

    const range = message.match(/value "(.*)" is out of range for type ([\w ]+)/);
    if (range) return `"${range[1]}" is out of range for ${range[2]}${column}.`;

    return `A value in this request could not be read as the type of the column it was compared against${column}.`;
}
