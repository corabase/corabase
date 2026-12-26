/**
 * @jest-environment jsdom
 */
import { describe, expect, it } from "@jest/globals";
import { render, screen } from "@testing-library/react";
import { Chip } from "../src/components/Chip";

/** `text-ellipsis` does nothing on a flex box's own text: the "…" needs a box around the label. */
describe("a chip too narrow for its label", () => {
    it.each(["tinted", "dot"] as const)("ends in an ellipsis (%s)", (variant) => {
        render(<Chip variant={variant} className="max-w-[120px] truncate">If you can&apos;t re-run it</Chip>);
        const label = screen.getByText("If you can't re-run it");
        expect(label.className).toMatch(/\btext-ellipsis\b/);
        expect(label.className).not.toMatch(/\bflex\b|inline-flex/);
    });
});
