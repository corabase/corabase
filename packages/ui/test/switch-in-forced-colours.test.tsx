/**
 * @jest-environment jsdom
 */
import React from "react";
import { expect, it } from "@jest/globals";
import { render, screen } from "@testing-library/react";
import { BooleanSwitch } from "../src/components/BooleanSwitch";

/**
 * With the system's own colours forced on (Windows high contrast), fills are
 * dropped. The switch was fills only: an empty pill, the same on and off.
 */
it.each([true, false, null])("the knob of a switch at %s is drawn without its fill", (value) => {
    render(<BooleanSwitch value={value} allowIndeterminate onValueChange={() => undefined} aria-label="Flag"/>);
    const track = screen.getByRole("switch");
    expect(track.className).toContain("forced-colors:focus-visible:outline-4");
    expect(track.firstElementChild?.className).toContain("forced-colors:bg-[ButtonText]");
    expect(track.firstElementChild?.className).toContain("forced-color-adjust-none");
});
