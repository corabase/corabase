import React from "react";

/**
 * The controls of a field that has several — a list, a map, a record picker, a
 * drop zone — as one group, named by the property and read with its error. A
 * field with one control names and describes that control instead.
 *
 * It draws nothing: `contents` leaves its children where they were.
 */
export function FieldGroup({ name, describedBy, children }: {
    name: string,
    /** The id of the error, while there is one. */
    describedBy?: string,
    children: React.ReactNode
}) {
    return <div role="group" aria-label={name} aria-describedby={describedBy} className="contents">
        {children}
    </div>;
}
