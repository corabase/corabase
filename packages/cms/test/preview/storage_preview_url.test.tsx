/**
 * @jest-environment jsdom
 */
import React from "react";
import { describe, expect, it, jest } from "@jest/globals";
import { render } from "@testing-library/react";
import type { StringProperty } from "@corabase/cms-types";

/**
 * `storage.previewUrl` answers the URL to preview a file at. It was handed to
 * the storage source as an object key, so the panel asked
 * `/api/storage/metadata/http%3A//…` and the preview stayed blank.
 */

const getSignedUrl = jest.fn(async (key: string) => ({
    url: `https://api.example.com/api/storage/file/${key}`,
    metadata: { contentType: "image/png" }
}));

jest.mock("@corabase/app", () => {
    const source = { getSignedUrl };
    const sources = { registry: {}, sources: {} };
    const overrides: Record<string, unknown> = {
        useStorageSource: () => source,
        useStorageSources: () => sources,
        useAuthController: () => ({ user: null }),
        useCustomizationController: () => ({ propertyConfigs: {} })
    };
    return new Proxy({}, {
        get: (_t, key: string | symbol) =>
            (typeof key === "string" && key in overrides)
                ? overrides[key]
                : (jest.requireActual("@corabase/app") as Record<string | symbol, unknown>)[key]
    });
});

import { PropertyPreview } from "../../src/preview/PropertyPreview";

function preview(previewUrl: (key: string) => string, value = "covers/soup.png") {
    const property: StringProperty = { name: "Cover", type: "string", storage: { storagePath: "covers/", previewUrl } };
    return render(<PropertyPreview propertyKey="cover" value={value} property={property} size="small"/>).container;
}

describe("a storage field's previewUrl", () => {
    it.each(["https://cdn.example.com/soup.png", "/api/storage/file/covers/soup.png", "https://cdn.example.com/thumb?id=7"])(
        "is drawn as the picture at that URL: %s", url => {
            const image = preview(() => url).querySelector("img");
            expect(image?.getAttribute("src")).toBe(url);
            expect(getSignedUrl).not.toHaveBeenCalled();
        });

    it("is drawn as what the stored file is when that is not an image", () => {
        const container = preview(() => "https://cdn.example.com/play?id=7", "clips/soup.mp4");
        expect(container.querySelector("video")).not.toBeNull();
        expect(container.querySelector("img")).toBeNull();
    });
});
