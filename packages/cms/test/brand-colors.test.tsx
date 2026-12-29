import { describe, expect, test, beforeEach } from "@jest/globals";
import React from "react";
import { render } from "@testing-library/react";
import { isSafeCssColorValue, useBrandColors } from "../src/hooks/useBrandColors";

function BrandHarness({ primaryColor, secondaryColor }: { primaryColor?: string; secondaryColor?: string }) {
    useBrandColors({ primaryColor, secondaryColor });
    return <div data-testid="brand-harness" />;
}

describe("useBrandColors", () => {
    beforeEach(() => {
        document.documentElement.style.removeProperty("--color-primary");
        document.documentElement.style.removeProperty("--color-secondary");
    });

    test("sets --color-primary and --color-secondary on :root and restores prior inline values on unmount", () => {
        document.documentElement.style.setProperty("--color-primary", "#112233");

        const { rerender, unmount } = render(
            <BrandHarness primaryColor="#0D9488" secondaryColor="oklch(0.62 0.16 50)" />
        );

        expect(document.documentElement.style.getPropertyValue("--color-primary")).toBe("#0D9488");
        expect(document.documentElement.style.getPropertyValue("--color-secondary")).toBe("oklch(0.62 0.16 50)");

        rerender(<BrandHarness primaryColor="#7C3AED" />);
        expect(document.documentElement.style.getPropertyValue("--color-primary")).toBe("#7C3AED");
        expect(document.documentElement.style.getPropertyValue("--color-secondary")).toBe("");

        unmount();
        expect(document.documentElement.style.getPropertyValue("--color-primary")).toBe("#112233");
    });

    test("rejects unsafe CSS payloads that attempt property breakout or url() fetches", () => {
        expect(isSafeCssColorValue("#0D9488")).toBe(true);
        expect(isSafeCssColorValue("rgb(13 148 136)")).toBe(true);
        expect(isSafeCssColorValue("oklch(0.58 0.16 250)")).toBe(true);

        expect(isSafeCssColorValue("")).toBe(false);
        expect(isSafeCssColorValue("#000; background: red")).toBe(false);
        expect(isSafeCssColorValue("url(https://evil.example/track.png)")).toBe(false);
        expect(isSafeCssColorValue("red } body { display: none")).toBe(false);
        expect(isSafeCssColorValue("#000\n--surface-card: red")).toBe(false);

        render(<BrandHarness primaryColor="#000; --surface-card: red" />);
        expect(document.documentElement.style.getPropertyValue("--color-primary")).toBe("");
    });
});
