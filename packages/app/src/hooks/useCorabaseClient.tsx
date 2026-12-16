import { useContext } from "react";
import { CorabaseClientInstanceContext } from "../contexts/CorabaseClientInstanceContext";

/**
 * Hook to retrieve the full CorabaseClient instance from context.
 * Returns `undefined` if no client was provided to `<Corabase>`.
 */
export function useCorabaseClient<T = any>(): T | undefined {
    return useContext(CorabaseClientInstanceContext) as T | undefined;
}
