/**
 * @jest-environment jsdom
 */
import React from "react";
import { describe, expect, it } from "@jest/globals";
import { render, screen } from "@testing-library/react";
import type { StringProperty } from "@corabase/cms-types";
import { StringPropertyPreview } from "../../src/preview/property_previews/StringPropertyPreview";
import { InlineEntityPreviewMissing } from "../../src/components/InlineEntityPreview";

/**
 * A value is written in its own direction, whatever the panel's is. Without
 * it "שלום (עולם)!" is drawn with its mark at the wrong end and its brackets
 * around the wrong word, and a long one loses its beginning instead of its end.
 */

const HEBREW = "שלום (עולם)!";

/** Not by a `dir`, for the line around it to find its direction too. */
const hasOwnDirection = (element: HTMLElement) => element.style.unicodeBidi === "plaintext";

const preview = (property: Partial<StringProperty>, value: string) =>
    render(<StringPropertyPreview propertyKey="name" property={{ type: "string", name: "Name", ...property }} value={value} size="medium"/>);

describe("a value in a script that is read from the right", () => {
    it("has its own direction in a cell and in a record's fields", () => {
        preview({}, HEBREW);
        expect(hasOwnDirection(screen.getByText(HEBREW))).toBe(true);
    });

    it("has it over several lines", () => {
        preview({}, `${HEBREW}\nBerlin`);
        expect(hasOwnDirection(screen.getByText(/Berlin/))).toBe(true);
    });

    it("has it in a tag", () => {
        preview({ admin: { previewAsTag: true } }, HEBREW);
        expect(screen.getByText(HEBREW).getAttribute("dir")).toBe("auto");
    });

    it("has it as the name of a linked record, apart from the icon", () => {
        render(<InlineEntityPreviewMissing label={HEBREW}/>);
        expect(screen.getByText(HEBREW).getAttribute("dir")).toBe("auto");
    });

});
