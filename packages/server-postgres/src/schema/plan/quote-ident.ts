/**
 * An identifier as SQL: quoted, with a `"` inside it doubled. A column of a
 * database Corabase did not create may be called anything (`e.mail`,
 * `Größe (cm)`, `say "hi"`), and one declared over the wire can then not end
 * the quote either.
 */
export const quoteIdent = (name: string): string => `"${name.replace(/"/g, "\"\"")}"`;
