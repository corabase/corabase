/**
 * A Slider's name is on what has the role and takes the focus.
 */
import React from "react";
import { render, screen } from "@testing-library/react";
import { Slider } from "../src";

beforeAll(() => {
    global.ResizeObserver = class {
        observe() { /* nothing laid out */ }
        unobserve() { /* nothing laid out */ }
        disconnect() { /* nothing laid out */ }
    };
});

describe("a Slider's name", () => {
    test("is on the thumb, which is the slider", () => {
        render(<><b id="volume">Volume</b><Slider aria-label="Zoom" value={[3]}/><Slider aria-labelledby="volume" value={[3]}/></>);
        expect(screen.getByRole("slider", { name: "Zoom" })).toBeTruthy();
        expect(screen.getByRole("slider", { name: "Volume" })).toBeTruthy();
    });

    test("is on the group of several thumbs, each with its own", () => {
        render(<Slider aria-label="Price" value={[3, 7]}/>);
        expect(screen.getByRole("group", { name: "Price" })).toBeTruthy();
        expect(screen.getAllByRole("slider").map(thumb => thumb.getAttribute("aria-label"))).toEqual(["Minimum", "Maximum"]);
    });
});
