"use client";
import * as React from "react";
import { cls } from "../util";
import { defaultBorderMixin } from "../styles";

export type InputLabelProps = {
    children?: React.ReactNode;
    className?: string;
    shrink?: boolean;
} & React.LabelHTMLAttributes<HTMLLabelElement>;

const defaultClasses = {
    root: "origin-left transition-transform block whitespace-nowrap overflow-hidden text-ellipsis max-w-full",
    shrink: "transform translate-y-[2px] scale-75 translate-x-[12px]",
    // As far from the right edge as from the left: the shift is not in the width.
    expanded: "translate-x-[16px] top-0 transform translate-y-[16px] scale-100 max-w-[calc(100%-32px)]"
};

export const InputLabel = React.forwardRef<HTMLLabelElement, InputLabelProps>(function InputLabel(inProps, ref) {
    const {
        shrink,
        className,
        ...other
    } = inProps;

    const computedClassName = cls(defaultClasses.root,
        {
            [defaultClasses.shrink]: shrink,
            [defaultClasses.expanded]: !shrink
        }, className);

    return (
        <label
            className={cls("text-sm font-medium peer-disabled:cursor-not-allowed",
                defaultBorderMixin, computedClassName)}
            data-shrink={shrink}
            ref={ref}
            {...other}
        />
    );
});
