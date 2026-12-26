import React, { useEffect } from "react";
import { act, render } from "@testing-library/react";
import type { CorabaseI18nProviderProps } from "../src/i18n/CorabaseI18nProvider";
import { enStudio } from "../src/locales/en_studio";

/**
 * Studio's English texts come with the first tool opened, not with the sign-in
 * page. A tool waits for `loadStudioTexts()` beside its own code, so by its
 * first render the texts are there, the app's overrides win as they always
 * did, and nothing on screen is drawn again for it: a new `t` makes Studio
 * register its tools anew, which takes down the one being opened.
 */
describe("the texts of Studio's tools", () => {
    let CorabaseI18nProvider: (props: React.PropsWithChildren<CorabaseI18nProviderProps>) => React.ReactNode;
    let loadStudioTexts: () => Promise<void>;
    let useTranslation: () => { t: (key: string) => string };
    let seenT: unknown[];

    beforeEach(async () => {
        window.localStorage.clear();
        jest.resetModules();
        jest.doMock("react", () => React);
        ({ CorabaseI18nProvider, loadStudioTexts } = await import("../src/i18n/CorabaseI18nProvider"));
        ({ useTranslation } = await import("../src/hooks/useTranslation"));
        seenT = [];
    });

    function Tool() {
        const { t } = useTranslation();
        return <span data-testid="tool">{t("studio_sql_run")} / {t("studio_sql_explain")} / {t("save")}</span>;
    }

    function App({ translations, locale, open }: { translations?: CorabaseI18nProviderProps["translations"]; locale?: string; open: boolean }) {
        return <CorabaseI18nProvider translations={translations} locale={locale}><Chrome/>{open && <Tool/>}</CorabaseI18nProvider>;
    }

    /** What is on screen before a tool is, and follows `t` as Studio's registration does. */
    function Chrome() {
        const { t } = useTranslation();
        useEffect(() => {
            seenT.push(t);
        }, [t]);
        return null;
    }

    const shipped = `${enStudio.studio_sql_run} / ${enStudio.studio_sql_explain} / Save`;

    it("are there once loaded, and nothing on screen was told", async () => {
        const view = render(<App open={false}/>);
        await act(loadStudioTexts);
        view.rerender(<App open/>);
        expect(view.getByTestId("tool").textContent).toBe(shipped);
        expect(seenT).toHaveLength(1);
    });

    it("are there from the first render of a panel mounted after them", async () => {
        await loadStudioTexts();
        const view = render(<App open/>);
        expect(view.getByTestId("tool").textContent).toBe(shipped);
    });

    it("leave the app's own words in place, and come back when those are taken away", async () => {
        const translations = { en: { studio_sql_run: "Go", save: "Publish" } };
        const view = render(<App translations={translations} open={false}/>);
        await act(loadStudioTexts);
        view.rerender(<App translations={translations} open/>);
        expect(view.getByTestId("tool").textContent).toBe(`Go / ${enStudio.studio_sql_explain} / Publish`);
        view.rerender(<App open/>);
        expect(view.getByTestId("tool").textContent).toBe(shipped);
    });

    it("do not bring back words the app took away before they came", async () => {
        const view = render(<App translations={{ en: { studio_sql_run: "Go" } }} open={false}/>);
        view.rerender(<App open={false}/>);
        await act(loadStudioTexts);
        view.rerender(<App open/>);
        expect(view.getByTestId("tool").textContent).toBe(shipped);
    });

    it("leave the words of an English table given as a loader in place", async () => {
        // Written inline, as the docs show it: a new function on every render of the app.
        const words = () => ({ en: () => Promise.resolve({ studio_sql_run: "Go", save: "Publish" }) });
        const view = render(<App translations={words()} open={false}/>);
        await act(async () => undefined);
        view.rerender(<App translations={words()} open={false}/>);
        await act(loadStudioTexts);
        view.rerender(<App translations={words()} open/>);
        expect(view.getByTestId("tool").textContent).toBe(`Go / ${enStudio.studio_sql_explain} / Publish`);
    });

    it("fill in for a language only the app has", async () => {
        const translations = { ca: { save: "Desa" } };
        const view = render(<App translations={translations} locale="ca" open={false}/>);
        await act(loadStudioTexts);
        view.rerender(<App translations={translations} locale="ca" open/>);
        expect(view.getByTestId("tool").textContent).toBe(`${enStudio.studio_sql_run} / ${enStudio.studio_sql_explain} / Desa`);
    });

    it("are asked for again after a load that failed", async () => {
        jest.doMock("../src/locales/en_studio", () => {
            throw new Error("Failed to fetch dynamically imported module");
        });
        await expect(loadStudioTexts()).rejects.toThrow("Failed to fetch");
        jest.dontMock("../src/locales/en_studio");
        await loadStudioTexts();
        const view = render(<App open/>);
        expect(view.getByTestId("tool").textContent).toBe(shipped);
    });
});
