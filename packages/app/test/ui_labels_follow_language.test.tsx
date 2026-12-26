import React from "react";
import { act, render, screen, waitFor } from "@testing-library/react";
import { defaultUiLabels, SearchBar, useUiLabels, type UiLabels } from "@corabase/ui";
import { formatRelativeTime } from "@corabase/utils";
import { CorabaseI18nProvider } from "../src/i18n/CorabaseI18nProvider";

/**
 * The UI kit's own words follow the admin language.
 *
 * `@corabase/ui` said "No records found", "All 3 records loaded", "Search"
 * and "5m ago" in English inside an admin otherwise in Italian. The admin's
 * i18n provider now fills the kit's labels from its translations, and refills
 * them when the language changes.
 */

const FIVE_MINUTES_AGO = () => Date.now() - 5.5 * 60_000;

function Probe() {
    const labels = useUiLabels();
    return <div>
        <span data-testid="empty">{labels.noEntriesFound}</span>
        <span data-testid="loaded">{labels.allEntriesLoaded(3)}</span>
        <span data-testid="failed">{labels.errorLoadingData("boom")}</span>
        <span data-testid="relative">{formatRelativeTime(FIVE_MINUTES_AGO(), { labels: labels.relativeTime })}</span>
        <span data-testid="metric">{`${labels.lastDays(30)} · ${labels.changeUp("12%")} · ${labels.noData} · ${labels.locale}`}</span>
        <SearchBar onTextSearch={() => undefined}/>
    </div>;
}

function renderIn(locale: string) {
    const view = render(<CorabaseI18nProvider locale={locale}><Probe/></CorabaseI18nProvider>);
    return {
        setLocale: (next: string) => act(async () => {
            view.rerender(<CorabaseI18nProvider locale={next}><Probe/></CorabaseI18nProvider>);
        })
    };
}

/** Every word of the kit but the relative times, those that take a value given one. */
function spoken(labels: UiLabels): Record<string, string> {
    const { relativeTime: _relativeTime, locale: _locale, ...words } = labels;
    const told: Record<string, string> = {};
    for (const [name, word] of Object.entries(words)) if (typeof word === "string") told[name] = word;
    return {
        ...told,
        errorLoadingData: labels.errorLoadingData("7"),
        allEntriesLoaded: labels.allEntriesLoaded(7),
        changeUp: labels.changeUp("7"),
        changeDown: labels.changeDown("7"),
        previousPeriodValue: labels.previousPeriodValue(7, "7"),
        lastDays: labels.lastDays(7),
        providedValue: labels.providedValue("7"),
        filterColumn: labels.filterColumn("7"),
        addTo: labels.addTo("7"),
        sortNone: labels.sortAction(undefined),
        sortAscending: labels.sortAction("asc", 1),
        sortDescending: labels.sortAction("desc")
    };
}

function AllLabels() {
    return <pre data-testid="all">{JSON.stringify(spoken(useUiLabels()))}</pre>;
}

describe("the UI kit's labels under the admin's i18n provider", () => {
    beforeEach(() => window.localStorage.clear());

    it("are the English ones in English", async () => {
        renderIn("en");
        expect((await screen.findByTestId("empty")).textContent).toBe("No records found");
        expect(screen.getByTestId("loaded").textContent).toBe("All 3 records loaded");
        expect(screen.getByTestId("failed").textContent).toBe("Error loading data: boom");
        expect(screen.getByTestId("relative").textContent).toBe("5m ago");
        expect(screen.getByRole("search", { name: "Search" })).toBeTruthy();
        expect(screen.getByTestId("metric").textContent).toBe("Last 30 days · Up 12% · No data for this period · en");
    });

    it("are Italian in Italian, and follow a change of language", async () => {
        const view = renderIn("en");
        expect((await screen.findByTestId("empty")).textContent).toBe("No records found");
        await view.setLocale("it");
        await waitFor(() => expect(screen.getByTestId("empty").textContent).toBe("Nessun record trovato"), { timeout: 15_000 });
        expect(screen.getByTestId("loaded").textContent).toBe("Tutti i 3 record caricati");
        expect(screen.getByTestId("failed").textContent).toBe("Errore nel caricamento dei dati: boom");
        expect(screen.getByTestId("relative").textContent).toBe("5 min fa");
        expect(screen.getByRole("search", { name: "Cerca" })).toBeTruthy();
        expect(screen.getByTestId("metric").textContent).toBe("Ultimi 30 giorni · Aumento: 12% · Nessun dato per questo periodo · it");

        await view.setLocale("de");
        await waitFor(() => expect(screen.getByTestId("empty").textContent).toBe("Keine Datensätze gefunden"), { timeout: 15_000 });
        expect(screen.getByTestId("relative").textContent).toBe("vor 5 Min.");
        expect(screen.getByRole("search", { name: "Suchen" })).toBeTruthy();
    }, 30_000);

    it("are all given: the kit's own in English, and none of them in another language", async () => {
        const english = spoken(defaultUiLabels);
        const view = render(<CorabaseI18nProvider locale="en"><AllLabels/></CorabaseI18nProvider>);
        const shown = (): Record<string, string> => JSON.parse(screen.getByTestId("all").textContent ?? "{}");
        await screen.findByTestId("all");
        // The panel writes a type's name, "date", in lower case.
        expect(shown()).toEqual({ ...english, date: "date" });

        await act(async () => view.rerender(<CorabaseI18nProvider locale="es"><AllLabels/></CorabaseI18nProvider>));
        await waitFor(() => expect(shown().noEntriesFound).not.toBe(english.noEntriesFound), { timeout: 15_000 });
        const spanish = shown();
        // "Error" is the Spanish word too.
        expect(Object.keys(english).filter(name => spanish[name] === english[name])).toEqual(["error"]);
    }, 30_000);
});
