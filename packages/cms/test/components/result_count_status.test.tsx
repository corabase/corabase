/**
 * @jest-environment jsdom
 */
import React from "react";
import { expect, it } from "@jest/globals";
import { render, screen } from "@testing-library/react";

import { ResultCountStatus } from "../../src/components/CollectionViewBinding/ResultCountStatus";
import { InEnglish } from "../helpers/english";

/**
 * A search or a filter changes the list and leaves the focus where it was: a
 * screen reader heard "Loading..." and never how many rows were found.
 */
it("says how many rows a search found, once they are counted", () => {
    const { rerender } = render(<ResultCountStatus count={40} narrowed={false}/>, { wrapper: InEnglish });
    const status = screen.getByRole("status");
    // The whole table is no answer to anything.
    expect(status.textContent).toBe("");
    rerender(<ResultCountStatus count={null} narrowed/>);
    expect(status.textContent).toBe("");
    rerender(<ResultCountStatus count={3} narrowed/>);
    expect(screen.getByRole("status")).toBe(status);
    expect(status.textContent).toBe("Records in this view: 3");
});
