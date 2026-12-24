import React, { useEffect } from "react";
import { BooleanSwitch } from "../../BooleanSwitch";

export function VirtualTableSwitch(props: {
    /** Names the control for a screen reader: a column header is no name for it. */
    name?: string;
    error?: Error;
    internalValue?: boolean;
    focused: boolean;
    disabled: boolean;
    updateValue: (newValue: (boolean | null)) => void;
}) {
    const { name, internalValue, updateValue, focused, disabled } = props;
    const ref = React.useRef<HTMLButtonElement>(null);

    useEffect(() => {
        if (ref.current && focused) {
            ref.current.focus({ preventScroll: true });
        }
    }, [focused, ref]);

    return (
        <BooleanSwitch
            ref={ref}
            aria-label={name}
            size={"small"}
            value={Boolean(internalValue)}
            disabled={disabled}
            onValueChange={updateValue}
        />
    );
}
