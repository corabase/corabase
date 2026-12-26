import React, { useId } from "react";
import { flushSync } from "react-dom";
import { cls, iconSize, Tab, XIcon } from "@corabase/ui";

/**
 * A tab of an editor's strip, with the button that closes it.
 *
 * The button lies over the end of the tab, beside it and not in it: a tab is a
 * button, and a button holds no other. The strip keeps one tab stop for its
 * tabs, and the open one's close button is the next.
 */
export function ClosableTab({ value, active, icon, name, closeLabel, onClose }: {
    value: string,
    active: boolean,
    icon: React.ReactNode,
    name: string,
    closeLabel: string,
    /** Left out for the tab that cannot be closed: the last one. */
    onClose?: () => void
}) {
    const id = useId();

    const close = (event: React.MouseEvent<HTMLButtonElement>) => {
        // The button goes away with its tab, and the focus with it.
        const strip = event.currentTarget.closest("[role=tablist]");
        flushSync(() => onClose?.());
        strip?.querySelector<HTMLElement>("[role=tab][aria-selected=true]")?.focus();
    };

    return (
        <div role="presentation" className="group relative flex flex-shrink-0">
            <Tab value={value} className="peer flex items-center justify-between max-w-[200px]">
                {icon}
                <span id={`${id}-name`} className="truncate">{name}</span>
                {/* The room the close button takes. */}
                {onClose && <span aria-hidden className="ml-1 p-0.5 inline-flex flex-shrink-0"><span style={{ width: iconSize.smallest, height: iconSize.smallest }}/></span>}
            </Tab>
            {onClose && (
                <button
                    id={`${id}-close`}
                    type="button"
                    tabIndex={active ? 0 : -1}
                    aria-label={closeLabel}
                    aria-labelledby={`${id}-close ${id}-name`}
                    title={closeLabel}
                    onClick={close}
                    className={cls(
                        // The tab's padding and border in from its end.
                        "absolute right-[15px] top-[calc(50%+1px)] -translate-y-1/2 p-0.5 rounded inline-flex items-center",
                        active ? "text-text-primary dark:text-text-primary-dark" : "text-text-secondary dark:text-text-secondary-dark",
                        "hover:text-red-500 transition-opacity cursor-pointer",
                        "opacity-0 group-hover:opacity-100 focus-visible:opacity-100 peer-focus-visible:opacity-100 [@media(hover:none)]:opacity-100"
                    )}
                >
                    <XIcon size={iconSize.smallest}/>
                </button>
            )}
        </div>
    );
}
