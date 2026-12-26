/**
 * @jest-environment jsdom
 */
/**
 * A project that gives its own words for a counted text, without a singular,
 * is shown them at a count of one too. The panel's singular is looked up first,
 * so its word took the place of the project's at one, and only there: "1 grupo"
 * beside "3 familias", and English in a language the panel does not ship.
 */
import React from "react";
import { beforeEach, describe, expect, it } from "@jest/globals";
import { render, screen } from "@testing-library/react";
import { CorabaseI18nProvider, type CorabaseI18nProviderProps, loadStudioTexts } from "../src/i18n/CorabaseI18nProvider";
import { useTranslation } from "../src/hooks/useTranslation";

/** Counted, with a singular in every language. */
const KEY = "studio_home_groups";

function Counted() {
    const { t } = useTranslation();
    return <p>{t(KEY, { count: 1 })} / {t(KEY, { count: 3 })}</p>;
}

const show = async (props: CorabaseI18nProviderProps) => {
    const { unmount } = render(<CorabaseI18nProvider {...props}><Counted/></CorabaseI18nProvider>);
    const text = (await screen.findByText(/ \/ /)).textContent;
    unmount();
    return text;
};

beforeEach(() => localStorage.clear());

describe("a project's own words for a counted text", () => {
    it("are used at a count of one when it gives no singular", async () => {
        expect(await show({ locale: "es", translations: { es: { [KEY]: "familias" } } })).toBe("familias / familias");
        expect(await show({ locale: "es", translations: { es: async () => ({ [KEY]: "familias" }) } })).toBe("familias / familias");
        expect(await show({ locale: "en", translations: { en: { [KEY]: "families" } } })).toBe("families / families");
        expect(await show({ locale: "ja", translations: { ja: { [KEY]: "グループ" } } })).toBe("グループ / グループ");
    });

    it("leave its singular alone where it gives one", async () => {
        expect(await show({ locale: "es", translations: { es: { [KEY]: "familias", [`${KEY}_one`]: "familia" } } })).toBe("familia / familias");
    });

    it("are used in Studio's texts, which arrive after them", async () => {
        await loadStudioTexts();
        expect(await show({ locale: "en", translations: { en: async () => ({ [KEY]: "families" }) } })).toBe("families / families");
    });

    it("are not made up where it gives none", async () => {
        expect(await show({ locale: "es" })).toBe("1 grupo / 3 grupos");
    });
});
