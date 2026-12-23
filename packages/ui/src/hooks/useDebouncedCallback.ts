import React from "react";

export function useDebouncedCallback<T>(value: T, callback: () => void, immediate: boolean, timeoutMs = 300) {

    const pendingUpdate = React.useRef(false);

    const callbackRef = React.useRef(callback);
    React.useEffect(() => {
        callbackRef.current = callback;
    }, [callback]);

    const performUpdate = React.useCallback(() => {
        callbackRef.current();
        pendingUpdate.current = false;
    }, []);

    const handlerRef = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

    // What is still waiting is done when the component goes, by then with
    // everything it had. The timer ran after it, on a table cell that had been
    // left and could have changed since.
    React.useEffect(() => () => {
        clearTimeout(handlerRef.current);
        if (pendingUpdate.current) performUpdate();
    }, [performUpdate]);

    React.useEffect(
        () => {
            if (immediate) {
                clearTimeout(handlerRef.current);
                if (pendingUpdate.current) {
                    performUpdate();
                }
                return;
            }

            pendingUpdate.current = true;
            clearTimeout(handlerRef.current);
            handlerRef.current = setTimeout(performUpdate, timeoutMs);
            return () => {
                if (immediate)
                    performUpdate();
            };
        },
        [immediate, value, performUpdate, timeoutMs]
    );
}
