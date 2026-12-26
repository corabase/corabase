import { useState } from "react";

/**
 * Which option of a picker Enter takes, for a list whose rows are searched for
 * on the server. `cmdk` chooses one when the text changes, among the rows of
 * the search before it; once the rows found took their place none was chosen,
 * and Enter did nothing.
 *
 * The one the arrows reached is kept for as long as it is listed. Otherwise it
 * is the first.
 */
export function useActiveOption(listed: readonly string[]): { value: string, onValueChange: (value: string) => void } {
    const [reached, setReached] = useState("");
    // As `cmdk` keeps them.
    const values = listed.map(value => value.trim());
    return { value: values.includes(reached) ? reached : values[0] ?? "", onValueChange: setReached };
}
