/**
 * An identifier as SQL: quoted, with a `"` inside it doubled. A column of a
 * database Corabase did not create may be called anything (`e.mail`,
 * `Größe (cm)`, `say "hi"`), and one declared over the wire can then not end
 * the quote either.
 */
export const quoteIdent = (name: string): string => {
    // The generated `DO $cora_…$` blocks name columns in their bodies, and a
    // dollar-quoted body has no escape: the tag inside it is its end.
    if (name.includes("$cora_")) throw new Error(`Refusing to build SQL with a name that contains "$cora_": ${JSON.stringify(name)}`);
    return `"${name.replace(/"/g, "\"\"")}"`;
};

/** Text inside the quoted message of a `RAISE`, where `'` ends it and `%` asks for a parameter. */
export const raiseText = (text: string): string => text.replace(/'/g, "''").replace(/%/g, "%%");

/** Text in a `--` comment, which a line break would end. */
export const commentText = (text: string): string => text.replace(/[\r\n]+/g, " ");
