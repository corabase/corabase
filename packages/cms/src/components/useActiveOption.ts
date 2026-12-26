import { useState, type KeyboardEvent } from "react";

/**
 * Which option of a picker Enter takes, for a list whose rows are searched for
 * on the server. `cmdk` chooses one when the text changes, among the rows of
 * the search before it; once the rows found took their place none was chosen,
 * or one further down that both searches had.
 *
 * It is the first row found, or the one the arrows reached among them. Until
 * they are here the list still shows the rows of `listedFor`, the search before
 * this one, and Enter takes none: a name typed fast, and Enter, would pick a
 * record that is not that one.
 */
export function useActiveOption(listed: readonly string[], typed: string, listedFor: string): {
    value: string;
    onValueChange: (value: string) => void;
    onKeyDown: (event: KeyboardEvent) => void;
} {
    const [reached, setReached] = useState({ value: "", listedFor });
    // As `cmdk` keeps them.
    const values = listed.map(value => value.trim());
    const isKept = reached.listedFor === listedFor && values.includes(reached.value);
    return {
        value: isKept ? reached.value : values[0] ?? "",
        onValueChange: value => setReached({ value, listedFor }),
        // `cmdk` leaves alone a key that is handled.
        onKeyDown: event => {
            if (event.key === "Enter" && typed !== listedFor) event.preventDefault();
        }
    };
}
