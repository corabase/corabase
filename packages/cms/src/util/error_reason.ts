/**
 * What an error says to the person. Outside production the server sends a
 * database's own sentence beside a general message ("Internal Server Error"),
 * and that sentence is the one that says why a row was refused.
 */
export function errorReason(error: Error): string {
    const details = "details" in error ? error.details : undefined;
    const reason = typeof details === "object" && details !== null && "dbMessage" in details ? details.dbMessage : undefined;
    if (typeof reason !== "string" || !reason || error.message.includes(reason)) return error.message;
    return error.message ? `${error.message}: ${reason}` : reason;
}
