/**
 * @jest-environment jsdom
 */
import React from "react";
import { describe, expect, it, jest } from "@jest/globals";
import { render } from "@testing-library/react";
import type { NumberProperty } from "@corabase/cms-types";

/**
 * A bigint past 2^53 arrives as its digits. The number preview took only a
 * number, so the table drew it as an unexpected value: cut, and with a quote.
 */

jest.mock("@corabase/app", () => {
    const overrides: Record<string, unknown> = {
        useCustomizationController: () => ({ propertyConfigs: {}, locale: undefined }),
        useAuthController: () => ({ user: null }),
        useTranslation: () => ({ t: (key: string) => key })
    };
    return new Proxy({}, {
        get: (_t, key: string | symbol) =>
            (typeof key === "string" && key in overrides)
                ? overrides[key]
                : (jest.requireActual("@corabase/app") as Record<string | symbol, unknown>)[key]
    });
});

import { PropertyPreview } from "../../src/preview/PropertyPreview";

function preview(value: unknown, property: Partial<NumberProperty> = {}) {
    return render(<PropertyPreview propertyKey="big" value={value} property={{ name: "Big", type: "number", ...property }} size="small"/>).container;
}

describe("an integer past 2^53", () => {
    it.each(["9007199254740993", "-9223372036854775808"])("is drawn as its digits: %s", (digits) => {
        expect(preview(digits).textContent).toBe(digits);
    });

    it("is formatted as its property says, with every digit", () => {
        expect(preview("9007199254740993", { admin: { format: { locale: "en-US" } } }).textContent).toBe("9,007,199,254,740,993");
    });

    it("ends in an ellipsis where it does not fit, as every number does", () => {
        for (const value of ["9007199254740993", 12345678901234567000]) {
            expect(preview(value).querySelector("span")?.className).toContain("truncate");
        }
    });

    it("text that is no number is still an unexpected value", () => {
        jest.spyOn(console, "warn").mockImplementation(() => undefined);
        expect(preview("12 pieces").textContent).toContain("unexpected_value");
    });
});
