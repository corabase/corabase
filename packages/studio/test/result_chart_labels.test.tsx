/**
 * @jest-environment jsdom
 */
import React from "react";
import { expect, it, jest } from "@jest/globals";
import { render } from "@testing-library/react";

// The chart is drawn at the width it is told.
class ResizeObserverStub {
    constructor(private readonly told: (entries: { contentRect: { width: number, height: number } }[]) => void) {}
    observe() { this.told([{ contentRect: { width: 600, height: 300 } }]); }
    unobserve() {}
    disconnect() {}
}
Object.assign(global, { ResizeObserver: ResizeObserverStub });

jest.mock("@corabase/app", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

import { ResultChart } from "../src/components/SQLEditor/ResultChart";

it("cuts a long label between characters, not inside an emoji", () => {
    const { container } = render(<ResultChart
        rows={[{ city: "Palermo 🍋🍋🍋", sales: 3 }, { city: "Rome", sales: 5 }]}
        columns={["city", "sales"]}
        provenance={null}/>);
    const labels = [...container.querySelectorAll("text")].map(text => text.textContent);
    expect(labels).toContain("Palermo 🍋…");
});
