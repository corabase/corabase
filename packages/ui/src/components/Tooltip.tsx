"use client";
import React from "react";
import { flushSync } from "react-dom";
import { Slot } from "@radix-ui/react-slot";
import * as TooltipPrimitive from "@radix-ui/react-tooltip";

import { cls } from "../util";
import { useInjectStyles } from "../hooks";
import { usePortalContainer } from "../hooks/PortalContainerContext";
import { IconButton } from "./IconButton";

/**
 * A Radix tooltip only describes its trigger (`aria-describedby`, and only
 * while open); it never names it. Wrapped around an icon-only button with no
 * name of its own, the title was the one word that said what the button does,
 * and a screen reader announced "button". So a string title names an
 * icon-only button (no text, no `aria-label`/`aria-labelledby`) it wraps.
 */
function nameFromTitle(children: React.ReactNode, title: React.ReactNode): React.ReactNode {
    if (typeof title !== "string" || !React.isValidElement<Record<string, unknown>>(children)) return children;
    const type = children.type;
    if (type !== IconButton && type !== "button" && type !== "a") return children;
    const props = children.props;
    if (props["aria-label"] || props["aria-labelledby"]) return children;
    const hasText = React.Children.toArray(props.children as React.ReactNode)
        .some((child) => typeof child === "string" || typeof child === "number");
    if (hasText) return children;
    return React.cloneElement(children, { "aria-label": title });
}

/** Whether a {@link TooltipProvider} is above: a tooltip under one does not mount its own. */
const SharedTooltipProvider = React.createContext(false);

export type TooltipProviderProps = {
    children: React.ReactNode,
    /**
     * How long, in ms, the pointer rests on a trigger before its tooltip opens.
     * A `Tooltip`'s own `delayDuration` wins over it.
     */
    delayDuration?: number,
    /**
     * How long, in ms, after one tooltip closes the next one opens without the
     * delay — so moving along a row of icons does not wait on each.
     */
    skipDelayDuration?: number
};

/**
 * One provider for every `Tooltip` below it. `<Corabase>` mounts one around the
 * whole admin; mount one yourself around a screen that renders kit tooltips
 * outside it. A `Tooltip` with no provider above still works: it brings its
 * own, as before.
 *
 * Without one, every tooltip mounted a provider of its own — hundreds on a
 * page of table rows — and the skip-delay between neighbouring tooltips never
 * applied, since each provider timed only its own tooltip.
 */
export type TooltipFamiliarity = "high" | "normal" | "low";

const FAMILIARITY_DELAY_MS: Record<TooltipFamiliarity, number> = {
    high: 950,
    normal: 650,
    low: 350
};

export function TooltipProvider({
    children,
    delayDuration = 650,
    skipDelayDuration = 400
}: TooltipProviderProps) {
    return (
        <TooltipPrimitive.Provider delayDuration={delayDuration} skipDelayDuration={skipDelayDuration}>
            <SharedTooltipProvider.Provider value={true}>
                {children}
            </SharedTooltipProvider.Provider>
        </TooltipPrimitive.Provider>
    );
}

type TriggerProps = React.HTMLAttributes<HTMLElement> & { "data-state"?: string };

/**
 * Stands in for Radix's trigger: draws nothing, makes `element` — which is on
 * the page already — the one the tooltip belongs to, and hands up the props
 * Radix has for it.
 */
const BorrowedTrigger = React.forwardRef<HTMLElement, TriggerProps & {
    element: HTMLElement,
    onProps: (props: TriggerProps | undefined) => void
}>(function BorrowedTrigger({ element, onProps, ...props }, ref) {
    React.useLayoutEffect(() => {
        if (typeof ref === "function") ref(element);
        else if (ref) ref.current = element;
        return () => {
            if (typeof ref === "function") ref(null);
            else if (ref) ref.current = null;
        };
    }, [ref, element]);
    React.useLayoutEffect(() => onProps(props));
    React.useLayoutEffect(() => () => onProps(undefined), [onProps]);
    return null;
});

/**
 * The wrapped element's side of a tooltip. Most tooltips on a page are never
 * opened, so at rest there is only this: Radix's parts are mounted beside the
 * element, which stays as it is, on the first event that can open them, and
 * are then given that event and every later one.
 *
 * @param wanted The tooltip is to be open with no event having asked for it.
 */
function useTooltipTrigger(wanted: boolean) {
    const elementRef = React.useRef<HTMLElement | null>(null);
    /** The element Radix's parts are mounted for, once they are. */
    const [mountedFor, setMountedFor] = React.useState<HTMLElement | null>(null);
    const mountedForRef = React.useRef<HTMLElement | null>(null);
    const [shown, setShown] = React.useState<{ describedBy?: string, state?: string }>({});

    const mount = React.useCallback((element: HTMLElement | null) => {
        if (!element) return;
        mountedForRef.current = element;
        setMountedFor(element);
    }, []);

    const wantedRef = React.useRef(false);

    const ref = React.useCallback((element: HTMLElement | null) => {
        elementRef.current = element;
        if (element) {
            // Another element took its place, or the one to open beside came.
            if (mountedForRef.current ? mountedForRef.current !== element : wantedRef.current) mount(element);
        } else if (mountedForRef.current) {
            // Gone, and not only handed to another ref in the same commit: a
            // tooltip left open would stand beside nothing, in the corner.
            void Promise.resolve().then(() => {
                if (elementRef.current || !mountedForRef.current) return;
                mountedForRef.current = null;
                setMountedFor(null);
            });
        }
    }, [mount]);

    React.useLayoutEffect(() => {
        wantedRef.current = wanted;
        if (wanted && !mountedForRef.current) mount(elementRef.current);
    }, [wanted, mount]);

    const radix = React.useRef<TriggerProps | undefined>(undefined);
    /** What happened between the focus that mounts the parts and their mounting. */
    const missed = React.useRef<(() => void)[]>([]);

    const onProps = React.useCallback((props: TriggerProps | undefined) => {
        radix.current = props;
        const describedBy = props?.["aria-describedby"];
        const state = props?.["data-state"];
        setShown((before) => before.describedBy === describedBy && before.state === state ? before : { describedBy, state });
        if (props) missed.current.splice(0).forEach((replay) => replay());
    }, []);

    /** A press that has not ended. */
    const pressed = React.useRef(false);

    const handlers = React.useMemo(() => {
        const give = (to: (props: TriggerProps) => void, opens = false) => {
            if (radix.current) to(radix.current);
            // A tooltip that never opened has nothing to close.
            else if (opens || missed.current.length > 0) missed.current.push(() => {
                if (radix.current) to(radix.current);
            });
        };
        return {
            onPointerMove: (event: React.PointerEvent<HTMLElement>) => {
                if (event.pointerType === "touch") return;
                // At once, so that Radix has this very event: a pointer that
                // crosses a table is gone by the next render, and a tooltip
                // opened by then would not see it leave, and stay open.
                if (!radix.current) flushSync(() => mount(event.currentTarget));
                radix.current?.onPointerMove?.(event);
            },
            onPointerLeave: (event: React.PointerEvent<HTMLElement>) => give((props) => props.onPointerLeave?.(event)),
            onPointerDown: (event: React.PointerEvent<HTMLElement>) => {
                pressed.current = true;
                document.addEventListener("pointerup", () => {
                    pressed.current = false;
                }, { once: true });
                give((props) => props.onPointerDown?.(event));
            },
            onFocus: (event: React.FocusEvent<HTMLElement>) => {
                // The focus a press gives opens nothing. Radix knows of the
                // presses it was given; this one may have come before its
                // parts did.
                if (pressed.current) return;
                // Nor does the focus a panel gives back when a finger or the
                // mouse closed it: on a phone the tooltip stayed, as nothing
                // there leaves the element. The browser knows the difference.
                const target = event.target;
                if (target === document.activeElement && !target.matches(":focus-visible")) return;
                // Not at once: an element can be focused as React commits it.
                give((props) => props.onFocus?.(event), true);
                if (!radix.current) mount(event.currentTarget);
            },
            onBlur: (event: React.FocusEvent<HTMLElement>) => give((props) => props.onBlur?.(event)),
            onClick: (event: React.MouseEvent<HTMLElement>) => give((props) => props.onClick?.(event))
        };
    }, [mount]);

    return {
        mountedFor,
        onProps,
        triggerProps: {
            "aria-describedby": shown.describedBy,
            "data-state": shown.state ?? "closed",
            ...handlers,
            ref
        }
    };
}

export type TooltipProps = {
    open?: boolean,
    defaultOpen?: boolean,
    onOpenChange?: (open: boolean) => void,
    side?: "top" | "bottom" | "left" | "right",
    align?: "start" | "center" | "end",
    sideOffset?: number,
    title?: string | React.ReactNode,
    /**
     * Explicit hover delay in ms. Overrides `familiarity` and the ancestor
     * `TooltipProvider`'s `delayDuration`.
     */
    delayDuration?: number;
    /**
     * Tunes the hover delay by how familiar the trigger is to a daily user:
     * - `"high"` (950 ms) — persistent sidebar/rail items the user already knows
     * - `"normal"` (650 ms) — standard toolbar controls
     * - `"low"` (350 ms) — contextual or unfamiliar Studio/table icons
     */
    familiarity?: TooltipFamiliarity;
    /**
     * Optional keyboard shortcut hint rendered as quiet keycaps beside `title`
     * (e.g. `"⌘K"` or `["⌘", "K"]`).
     */
    shortcut?: string | string[];
    asChild?: boolean;
    tooltipClassName?: string,
    tooltipStyle?: React.CSSProperties;
    children: React.ReactNode,
    className?: string,
    container?: HTMLElement,
    style?: React.CSSProperties;
};

export const Tooltip = ({
                            open,
                            defaultOpen,
                            side = "bottom",
                            delayDuration,
                            familiarity,
                            shortcut,
                            sideOffset,
                            align,
                            onOpenChange,
                            title,
                            tooltipClassName,
                            tooltipStyle,
                            children,
                            asChild = false,
                            container,
                            className,
                            style
                        }: TooltipProps) => {

    useInjectStyles("Tooltip", styles);

    const sharedProvider = React.useContext(SharedTooltipProvider);

    // Get the portal container from context
    const contextContainer = usePortalContainer();

    // Prioritize manual prop, fallback to context container
    const finalContainer = (container ?? contextContainer ?? undefined) as HTMLElement | undefined;

    const [openAtFirst] = React.useState(defaultOpen);
    const { mountedFor, onProps, triggerProps } = useTooltipTrigger(Boolean(title) && Boolean(open ?? openAtFirst));

    if (!title)
        return <>{children}</>;

    children = nameFromTitle(children, title);

    const resolvedDelay = delayDuration !== undefined
        ? delayDuration
        : (familiarity !== undefined ? FAMILIARITY_DELAY_MS[familiarity] : undefined);

    const shortcutKeys = shortcut === undefined
        ? []
        : (Array.isArray(shortcut) ? shortcut : [shortcut]);

    const trigger = <Slot {...triggerProps}>
        {asChild
            ? children
            : <div style={style} className={className}>
                {children}
            </div>}
    </Slot>;

    // Always the first of the two, so that the element is the same one when
    // the parts are mounted beside it.
    if (!mountedFor) return <>{trigger}{null}</>;

    const root = (
        <TooltipPrimitive.Root
            {...(open !== undefined ? { open, onOpenChange } : {})}
            defaultOpen={openAtFirst}
            delayDuration={resolvedDelay}>
            <TooltipPrimitive.Trigger asChild={true}>
                <BorrowedTrigger element={mountedFor} onProps={onProps}/>
            </TooltipPrimitive.Trigger>
            <TooltipPrimitive.Portal container={finalContainer}>
                <TooltipPrimitive.Content
                    className={cls("TooltipContent",
                        "max-w-lg leading-relaxed",
                        "z-50 rounded-md px-3 py-2 text-xs leading-none bg-surface-800/95 dark:bg-surface-raised-hover font-medium text-white shadow-2xl select-none",
                        shortcutKeys.length > 0 ? "inline-flex items-center gap-2" : "",
                        tooltipClassName)}
                    style={tooltipStyle}
                    sideOffset={sideOffset === undefined ? 4 : sideOffset}
                    align={align}
                    side={side}>
                    <span>{title}</span>
                    {shortcutKeys.length > 0 && (
                        <span className="inline-flex items-center gap-0.5" aria-hidden="true">
                            {shortcutKeys.map((key, idx) => (
                                <kbd
                                    key={`${key}-${idx}`}
                                    className="rounded px-1 py-0.5 text-[10px] leading-none font-mono bg-white/15 text-white/90"
                                >
                                    {key}
                                </kbd>
                            ))}
                        </span>
                    )}
                </TooltipPrimitive.Content>
            </TooltipPrimitive.Portal>
        </TooltipPrimitive.Root>
    );

    // Under a TooltipProvider the shared one times this tooltip; alone, it
    // brings its own, as every tooltip used to.
    return <>
        {trigger}
        {sharedProvider
            ? root
            : <TooltipPrimitive.Provider delayDuration={resolvedDelay ?? 650} skipDelayDuration={400}>
                {root}
            </TooltipPrimitive.Provider>}
    </>;
};

const styles = `

.TooltipContent {
  animation-duration: 220ms;
  animation-timing-function: cubic-bezier(0.16, 1, 0.3, 1);
  will-change: transform, opacity;
}

.TooltipContent[data-state='delayed-open'][data-side='top'] {
  animation-name: tooltipSlideDownAndFade;
}
.TooltipContent[data-state='delayed-open'][data-side='right'] {
  animation-name: tooltipSlideLeftAndFade;
}
.TooltipContent[data-state='delayed-open'][data-side='bottom'] {
  animation-name: tooltipSlideUpAndFade;
}
.TooltipContent[data-state='delayed-open'][data-side='left'] {
  animation-name: tooltipSlideRightAndFade;
}


@keyframes tooltipSlideUpAndFade {
  from {
    opacity: 0;
    transform: translateY(4px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

@keyframes tooltipSlideRightAndFade {
  from {
    opacity: 0;
    transform: translateX(-4px);
  }
  to {
    opacity: 1;
    transform: translateX(0);
  }
}

@keyframes tooltipSlideDownAndFade {
  from {
    opacity: 0;
    transform: translateY(-4px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

@keyframes tooltipSlideLeftAndFade {
  from {
    opacity: 0;
    transform: translateX(4px);
  }
  to {
    opacity: 1;
    transform: translateX(0);
  }
}

@media (prefers-reduced-motion: reduce) {
  .TooltipContent[data-state] {
    animation: none;
  }
}`;
