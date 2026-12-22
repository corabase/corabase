/**
 * @jest-environment jsdom
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render } from "@testing-library/react";

/**
 * A task's box in the markdown editor is ticked by a click, and only where the
 * field can be edited.
 */

class ResizeObserverStub {
    observe() {}
    unobserve() {}
    disconnect() {}
}

Object.assign(global, { ResizeObserver: ResizeObserverStub });

jest.mock("@corabase/app", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

import { RichTextEditor } from "../../src/editor";

describe("a task's box", () => {
    beforeEach(() => { jest.useFakeTimers(); });
    afterEach(() => { jest.useRealTimers(); });

    async function tick(disabled: boolean): Promise<string[]> {
        const written: string[] = [];
        const { container } = render(<RichTextEditor content={"- [ ] todo\n- [x] done"}
            disabled={disabled}
            onMarkdownContentChange={(markdown) => written.push(markdown)}
            handleImageUpload={async () => ""}/>);
        await act(async () => { await jest.advanceTimersByTimeAsync(1000); });
        const boxes = container.querySelectorAll("[role=\"checkbox\"]");
        expect([...boxes].map(box => box.getAttribute("aria-checked"))).toEqual(["false", "true"]);
        await act(async () => { fireEvent.click(boxes[0]); });
        await act(async () => { await jest.advanceTimersByTimeAsync(1000); });
        return written;
    }

    it("is ticked by a click", async () => {
        expect((await tick(false)).at(-1)?.trim()).toBe("- [x] todo\n\n- [x] done");
    });

    it("is not, in a field that cannot be edited", async () => {
        expect(await tick(true)).toEqual([]);
    });
});
