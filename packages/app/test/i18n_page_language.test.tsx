/**
 * @jest-environment jsdom
 */
/**
 * The page says which language it is in. Every app's `index.html` says
 * `lang="en"`, and nothing changed it: a screen reader read the German panel
 * with an English voice, and the browser hyphenated and spell-checked it as
 * English.
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import { act, render, screen, waitFor } from "@testing-library/react";
import { CORABASE_LOCALE_STORAGE_KEY, CorabaseI18nProvider } from "../src/i18n/CorabaseI18nProvider";
import { useTranslation } from "../src/hooks/useTranslation";

const page = document.documentElement;

function Switcher() {
    const { i18n } = useTranslation();
    return <>{["en", "de"].map(l => <button key={l} onClick={() => { void i18n.changeLanguage(l); }}>{l}</button>)}</>;
}

const press = async (name: string) => {
    const button = await screen.findByRole("button", { name });
    await act(async () => button.click());
};

beforeEach(() => {
    localStorage.clear();
    page.lang = "en";
});
afterEach(() => page.removeAttribute("lang"));

describe("the page's language", () => {
    it("is the panel's, and follows it", async () => {
        localStorage.setItem(CORABASE_LOCALE_STORAGE_KEY, "es");
        render(<CorabaseI18nProvider><Switcher/></CorabaseI18nProvider>);
        await screen.findByRole("button", { name: "de" });
        expect(page.lang).toBe("es");

        await press("de");
        await waitFor(() => expect(page.lang).toBe("de"));
        await press("en");
        await waitFor(() => expect(page.lang).toBe("en"));
    });

    it("is the site's again once the panel is gone", async () => {
        const { unmount } = render(<CorabaseI18nProvider locale={"fr"}><Switcher/></CorabaseI18nProvider>);
        await screen.findByRole("button", { name: "de" });
        expect(page.lang).toBe("fr");
        unmount();
        expect(page.lang).toBe("en");
    });

    it("stays the site's while the panel is in the English nobody chose", async () => {
        page.lang = "ja";
        render(<CorabaseI18nProvider><Switcher/></CorabaseI18nProvider>);
        await screen.findByRole("button", { name: "de" });
        expect(page.lang).toBe("ja");
    });

    it("is English in a site of another language once the user has chosen English", async () => {
        page.lang = "ja";
        localStorage.setItem(CORABASE_LOCALE_STORAGE_KEY, "en");
        const { unmount } = render(<CorabaseI18nProvider><Switcher/></CorabaseI18nProvider>);
        await screen.findByRole("button", { name: "de" });
        expect(page.lang).toBe("en");
        unmount();
        expect(page.lang).toBe("ja");
    });
});
