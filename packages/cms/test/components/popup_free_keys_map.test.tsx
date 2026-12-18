/**
 * @jest-environment jsdom
 *
 * The popup a table cell opens shows the keys of a JSON column of free keys.
 *
 * `col.jsonb(json.object({}, { additional: true }))` names no key and accepts
 * any. It was projected as a group with no declared field, so the cell's
 * preview listed every key of the value while its expand popup (and the record
 * form) drew an empty box above the Save button.
 */
import React from "react";
import { describe, expect, it, jest } from "@jest/globals";
import { act, render } from "@testing-library/react";
import type { AdminCollection, AdminRow } from "@corabase/cms-types";

if (typeof globalThis.ResizeObserver === "undefined") {
    class NoopResizeObserver {
        observe() { /* nothing to observe in jsdom */ }
        unobserve() { /* nothing to observe in jsdom */ }
        disconnect() { /* nothing to observe in jsdom */ }
    }
    Object.defineProperty(globalThis, "ResizeObserver", { value: NoopResizeObserver, configurable: true });
}

jest.mock("@corabase/app", () => {
    const overrides: Record<string, unknown> = {
        useCorabaseContext: () => ({}),
        useAuthController: () => ({ user: null }),
        useCustomizationController: () => ({ plugins: [], propertyConfigs: {}, locale: undefined }),
        useData: () => ({ table: () => ({}) }),
        useTranslation: () => ({ t: (key: string) => key })
    };
    return new Proxy({}, {
        get: (_t, key: string | symbol) =>
            (typeof key === "string" && key in overrides)
                ? overrides[key]
                : (jest.requireActual("@corabase/app") as Record<string | symbol, unknown>)[key]
    });
});

import { AuthControllerContext, CorabaseI18nProvider, CustomizationControllerContext } from "@corabase/app";
import { PopupFormFieldInternal } from "../../src/components/CollectionTableBinding/internal/popup_field/PopupFormField";
import { jsonNodeProperty } from "../../src/tables/column_property";
import { fakeAuthController, fakeCustomization, fakeUser } from "../helpers/fakes";

type Row = { properties: Record<string, unknown> };

// As `telemetry_events.properties` declares it.
const freeKeys = jsonNodeProperty({ kind: "object", fields: {}, additional: true });

const collection: AdminCollection<Row> = {
    slug: "telemetry-events",
    name: "Telemetry events",
    properties: { properties: Object.assign({}, freeKeys, { name: "Properties" }) }
};

const entity: AdminRow<Row> = {
    id: "1",
    path: "telemetry-events",
    values: { properties: { git: true, preset: "blog", duration: "5-30s", headless: false } }
};

describe("the expand popup of a JSON column of free keys", () => {
    it("shows every key of the value", async () => {
        await act(async () => {
            render(
                <CorabaseI18nProvider>
                    <AuthControllerContext.Provider value={fakeAuthController({ user: fakeUser() })}>
                        <CustomizationControllerContext.Provider value={fakeCustomization()}>
                            <PopupFormFieldInternal<Row>
                                tableKey="t"
                                entityId="1"
                                propertyKey="properties"
                                collection={collection}
                                path="telemetry-events"
                                open
                                onClose={() => undefined}
                                container={document.body}
                                entity={entity}/>
                        </CustomizationControllerContext.Provider>
                    </AuthControllerContext.Provider>
                </CorabaseI18nProvider>
            );
        });
        const values = Array.from(document.body.querySelectorAll("input")).map((input) => input.value);
        expect(values).toEqual(expect.arrayContaining(["git", "preset", "blog", "duration", "5-30s", "headless"]));
    });
});
