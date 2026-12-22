/**
 * The button of a row or card that has other controls on it: the row's name,
 * with a click area and a focus ring as large as the row. The row itself
 * cannot be the button, because a button holds no other. The row needs
 * `relative`, and so does each control after the button, to lie above it.
 */
export const coveringButton = "after:absolute after:inset-0 after:rounded-[inherit] " +
    "focus-visible:ring-0 focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-primary";
