import React, { useLayoutEffect, useRef } from "react";
import { useCorabaseRegistryDispatch } from "../hooks";

/**
 * Declarative component to configure authentication in Corabase.
 * Renders nothing — purely registers config into the CorabaseRegistry.
 *
 * This is a framework-level component that lives in core since
 * authentication is cross-cutting (admin, Studio, any app area).
 *
 * The sign-in screen itself is the `auth.login` slot: put your own component
 * there with `<Corabase slots>`.
 * @group Core
 */
export function CorabaseAuth() {
    const dispatch = useCorabaseRegistryDispatch();
    const registeredRef = useRef(false);

    useLayoutEffect(() => {
        dispatch.registerAuth({});
        registeredRef.current = true;
        return () => {
            registeredRef.current = false;
            dispatch.unregisterAuth();
        };
    }, [dispatch]);

    return null;
}
