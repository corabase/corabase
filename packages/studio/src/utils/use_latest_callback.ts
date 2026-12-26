import { useCallback, useRef } from "react";

/**
 * `callback` under one identity for the component's life; a call runs the last
 * render's.
 *
 * For a view that holds much and stays open for long. `useCallback` keeps the
 * function of an older render, and with it all that render could see; two of
 * them that change at different moments keep each other's renders in a chain
 * without end. This one keeps the last render only.
 *
 * Not for a function that must act on what was on screen when it was made.
 */
export function useLatestCallback<Args extends unknown[], Result>(
    callback: (...args: Args) => Result
): (...args: Args) => Result {
    const latest = useRef(callback);
    latest.current = callback;
    return useCallback((...args: Args) => latest.current(...args), []);
}
