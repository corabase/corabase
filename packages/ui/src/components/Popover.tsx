"use client";
import React, { useCallback, useEffect, useRef, useState } from "react";
import * as PopoverPrimitive from "@radix-ui/react-popover";

import { focusedDisabled, paperMixin } from "../styles";
import { cls } from "../util";
import { useInjectStyles } from "../hooks";
import { usePortalContainer } from "../hooks/PortalContainerContext";

export type PopoverSide = "top" | "right" | "bottom" | "left";
export type PopoverAlign = "start" | "center" | "end";

export interface PopoverProps {
    trigger: React.ReactNode;
    children: React.ReactNode;
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
    side?: PopoverSide;
    sideOffset?: number;
    align?: PopoverAlign;
    alignOffset?: number;
    arrowPadding?: number;
    sticky?: "partial" | "always";
    hideWhenDetached?: boolean;
    avoidCollisions?: boolean;
    enabled?: boolean;
    modal?: boolean;
    className?: string;
    portalContainer?: HTMLElement | null;
    onMouseEnter?: React.MouseEventHandler<HTMLDivElement>;
    onMouseLeave?: React.MouseEventHandler<HTMLDivElement>;
}

/**
 * Closes an open popover for a press outside it whose click Radix never gets.
 * Radix waits for that click, and takes a stopped one as a press somebody else
 * has dealt with. A table stops the click of every cell, and a cell that turns
 * into its editor under the press has none, so a popover over a table stayed
 * open, beside the editor.
 */
function useStoppedPressOutside(open: boolean, close: () => void) {
    /** The press under way: whether it began outside, and closed the popover yet. */
    const press = useRef({ outside: false, closed: false });
    const closedHere = useRef(false);
    const content = useRef<HTMLDivElement | null>(null);
    const closeRef = useRef(close);
    closeRef.current = close;

    useEffect(() => {
        if (!open) return undefined;
        closedHere.current = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const onPointerDown = (event: PointerEvent) => {
            const target = event.target;
            press.current = {
                outside: event.button === 0 && target instanceof Element &&
                    // A modal layer opened from here takes the presses.
                    document.body.style.pointerEvents !== "none" &&
                    // The trigger closes it by itself.
                    (!content.current?.id || target.closest("[aria-controls]")?.getAttribute("aria-controls") !== content.current.id),
                closed: false
            };
        };
        // Not for a finger that scrolls: that press ends without one.
        const onMouseUp = () => {
            // After its click, if it has one, has been everywhere.
            timer = setTimeout(() => {
                if (!press.current.outside || press.current.closed) return;
                press.current.outside = false;
                closedHere.current = true;
                closeRef.current();
            }, 0);
        };
        document.addEventListener("pointerdown", onPointerDown, true);
        document.addEventListener("mouseup", onMouseUp, true);
        return () => {
            clearTimeout(timer);
            document.removeEventListener("pointerdown", onPointerDown, true);
            document.removeEventListener("mouseup", onMouseUp, true);
        };
    }, [open]);

    return {
        content,
        /** On the content: also for what is drawn elsewhere from inside it. */
        onPointerDownCapture: useCallback(() => {
            press.current.outside = false;
        }, []),
        onClosed: useCallback(() => {
            press.current.closed = true;
        }, []),
        // The focus is where the press put it, and stays there.
        onCloseAutoFocus: useCallback((event: Event) => {
            if (closedHere.current) event.preventDefault();
        }, [])
    };
}

export function Popover({
                            trigger,
                            children,
                            open,
                            onOpenChange,
                            side,
                            sideOffset = 5,
                            align,
                            alignOffset,
                            arrowPadding,
                            sticky,
                            hideWhenDetached,
                            avoidCollisions,
                            enabled = true,
                            modal = false,
                            portalContainer,
                            className,
                            onMouseEnter,
                            onMouseLeave
                        }: PopoverProps) {

    useInjectStyles("Popover", popoverStyles);

    // Get the portal container from context
    const contextContainer = usePortalContainer();

    // Prioritize manual prop, fallback to context container
    const finalContainer = (portalContainer ?? contextContainer ?? undefined) as HTMLElement | undefined;

    const [ownOpen, setOwnOpen] = useState(false);
    const isOpen = open ?? ownOpen;
    const changeOpen = (next: boolean) => {
        if (!next) pressOutside.onClosed();
        if (open === undefined) setOwnOpen(next);
        onOpenChange?.(next);
    };
    const pressOutside = useStoppedPressOutside(enabled && isOpen, () => changeOpen(false));

    const contentRef = pressOutside.content;
    const setContent = useCallback((node: HTMLDivElement | null) => {
        contentRef.current = node;
        // It is a dialog, called after the button that opens it.
        if (!node?.id || node.hasAttribute("aria-label") || node.hasAttribute("aria-labelledby")) return;
        const opener = Array.from(document.querySelectorAll("[aria-controls]"))
            .find((element) => element.getAttribute("aria-controls") === node.id);
        const name = opener?.getAttribute("aria-label") ?? opener?.textContent?.trim();
        if (name) node.setAttribute("aria-label", name);
    }, [contentRef]);

    if (!enabled)
        return <>{trigger}</>;

    return <PopoverPrimitive.Root open={isOpen}
                                  onOpenChange={changeOpen}
                                  modal={modal}>

        <PopoverPrimitive.Trigger asChild>
            {trigger}
        </PopoverPrimitive.Trigger>

        <PopoverPrimitive.Portal container={finalContainer}>
            <PopoverPrimitive.Content
                ref={setContent}
                // `z-50`, the floating layer — see the note in `Menu`. Below it
                // a popover opened from inside a dialog or a side panel is
                // painted under the thing that owns its trigger.
                // `focusedDisabled`, as Menu and Select: the panel takes focus
                // when opened from the keyboard and is not a control to ring.
                className={cls(paperMixin, focusedDisabled,
                    "PopoverContent z-50", className)}
                side={side}
                sideOffset={sideOffset}
                align={align}
                alignOffset={alignOffset}
                arrowPadding={arrowPadding}
                sticky={sticky}
                hideWhenDetached={hideWhenDetached}
                avoidCollisions={avoidCollisions}
                onPointerDownCapture={pressOutside.onPointerDownCapture}
                onCloseAutoFocus={pressOutside.onCloseAutoFocus}
                onMouseEnter={onMouseEnter}
                onMouseLeave={onMouseLeave}>

                {children}
                <PopoverPrimitive.Arrow className="fill-surface-card"/>
            </PopoverPrimitive.Content>
        </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>;
}

const popoverStyles = `
.PopoverContent {
  transform-origin: var(--radix-popover-content-transform-origin);
  animation-duration: 120ms;
  animation-timing-function: cubic-bezier(0.16, 1, 0.3, 1);
  will-change: transform, opacity;
}
.PopoverContent[data-state='open'] {
  animation-name: popoverDirectionalIn;
}

@keyframes popoverDirectionalIn {
  from {
    opacity: 0;
    transform: scale(0.96);
  }
  to {
    opacity: 1;
    transform: scale(1);
  }
}

@media (prefers-reduced-motion: reduce) {
  .PopoverContent[data-state] {
    animation: none;
  }
}
`;
