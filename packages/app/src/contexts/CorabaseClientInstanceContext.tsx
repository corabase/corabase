import React from "react";

/**
 * Context that exposes the full CorabaseClient instance.
 * Used by the JS Editor to give developer scripts access to `client.data`, `client.auth`, etc.
 */
export const CorabaseClientInstanceContext = React.createContext<any>(undefined);
