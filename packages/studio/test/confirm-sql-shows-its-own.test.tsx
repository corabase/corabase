/**
 * @jest-environment jsdom
 */
import React from "react";
import { describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";

jest.mock("@corabase/app", () => ({
    useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }),
    ErrorView: () => null
}));

import { useConfirmSql } from "../src/components/Database/shared";

/**
 * A drop is confirmed against the SQL it runs. The preview of one that was
 * cancelled, answered late, was shown under the next one, with its button armed.
 */
describe("confirming a statement", () => {
    it("shows the SQL of what is asked, not a late answer about what was asked before", async () => {
        const answers = new Map<string, (statements: string[]) => void>();
        const ran: string[] = [];
        function Drops() {
            const [dialog, ask] = useConfirmSql();
            return <>
                {["one", "two"].map(name => <button key={name} onClick={() => ask({
                    title: `drop ${name}`,
                    confirmLabel: "run it",
                    preview: () => new Promise(resolve => { answers.set(name, resolve); }),
                    run: async () => { ran.push(name); }
                })}>{`ask ${name}`}</button>)}
                {dialog}
            </>;
        }
        render(<Drops/>);
        fireEvent.click(screen.getByText("ask one"));
        fireEvent.click(screen.getByText("ask two"));
        const run = () => screen.getByText("run it").closest("button");

        await act(async () => answers.get("one")?.(["DROP FUNCTION one"]));
        expect(document.body.textContent).not.toContain("DROP FUNCTION one");
        expect(run()?.disabled).toBe(true);

        await act(async () => answers.get("two")?.(["DROP FUNCTION two"]));
        expect(document.body.textContent).toContain("DROP FUNCTION two");
        const button = run();
        if (button) fireEvent.click(button);
        await waitFor(() => expect(ran).toEqual(["two"]));
    });
});
