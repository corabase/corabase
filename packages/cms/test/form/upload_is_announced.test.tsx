/**
 * @jest-environment jsdom
 */
import React, { useState } from "react";
import { describe, expect, it, jest } from "@jest/globals";
import { act, render, screen } from "@testing-library/react";
import type { StorageFieldItem } from "@corabase/app";
import type { StringProperty } from "@corabase/cms-types";
import { fakeStorageSource } from "../helpers/fakes";

let mockFinish: () => void = () => undefined;
const mockStorage = fakeStorageSource({
    putObject: () => new Promise(resolve => {
        mockFinish = () => resolve({ key: "images/cat.png", bucket: "default", storageUrl: "https://x/images/cat.png" });
    })
});

jest.mock("@corabase/app", () => {
    const overrides: Record<string, unknown> = {
        useSnackbarController: () => ({ open: () => undefined }),
        useStorageSource: () => mockStorage
    };
    return new Proxy({}, {
        get: (_t, key: string | symbol) =>
            (typeof key === "string" && key in overrides)
                ? overrides[key]
                : (jest.requireActual("@corabase/app") as Record<string | symbol, unknown>)[key]
    });
});

import { CorabaseI18nProvider } from "@corabase/app";
import { StorageUpload } from "../../src/form/field_bindings/StorageUploadFieldBinding";
import { fileRejectionMessages } from "../../src/util/file_rejections";

const storage = { storagePath: "images" };
const property: StringProperty = { type: "string", name: "Image", storage };

function Field() {
    const [value, setValue] = useState<StorageFieldItem[]>([{ id: 1, file: new File(["x"], "cat.png"), fileName: "cat.png", size: "medium" }]);
    return <StorageUpload
        name="image" property={property} storage={storage} value={value} setInternalValue={setValue}
        onChange={() => undefined} multipleFilesSupported={false} autoFocus={false} disabled={false}
        onFilesAdded={async () => undefined} storagePathBuilder={() => "images"}
        onFileUploadComplete={async () => setValue([])}/>;
}

/** What a live region of the page says. */
const said = () => screen.queryAllByRole("status").map(region => region.textContent).filter(Boolean).join(" ");

describe("an upload", () => {
    it("is said to be under way, and to be done", async () => {
        // It was a grey box that shimmered: nothing for who does not see it.
        render(<CorabaseI18nProvider locale="en"><Field/></CorabaseI18nProvider>);
        expect(said()).toBe("Uploading cat.png…");
        await act(async () => mockFinish());
        expect(said()).toBe("cat.png uploaded");
    });
});

describe("a file that is too large", () => {
    it("is refused with a limit in a unit people read", () => {
        const t = (key: string, vars: Record<string, string> = {}) => `${key} ${vars.size}`;
        const refuse = (maxSize: number) => fileRejectionMessages([{ errors: [{ code: "file-too-large" }] }], t, maxSize)[0];
        expect(refuse(10 * 1024 * 1024)).toBe("error_uploading_file_size 10 MB");
        expect(refuse(1536 * 1024)).toBe("error_uploading_file_size 1.5 MB");
    });
});
