import React from "react";

/**
 * The search a collection view opens with, and the path its rows live at: the
 * MCP view's, whose table opens on the rows a tool searched for. The person
 * sees it in the search field, and can change or clear it.
 *
 * Through context, with the path, so a relation's table drawn in a record
 * opened from the view does not search for it too.
 */
export const InitialSearchContext = React.createContext<{ path: string; searchString: string } | null>(null);
