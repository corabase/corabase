import { describe, expect, it, jest } from "@jest/globals";
import { transformImage, UntransformableImageError } from "../src/storage/image-transform";

/**
 * An image that decodes and still cannot be rendered is this server's fault: it
 * must stay a 500 with its log line, not become "your file is not an image".
 */
jest.mock("sharp", () => {
    const pipeline = {
        metadata: async () => ({ format: "png" }),
        rotate: () => pipeline,
        resize: () => pipeline,
        webp: () => pipeline,
        toBuffer: async () => { throw new Error("vips_tracked: out of memory"); },
        stats: async () => ({ channels: [] })
    };
    return { __esModule: true, default: () => pipeline };
});

describe("transformImage, when the encoder fails on a good image", () => {
    it("reports the failure as it is", async () => {
        const failed = transformImage(Buffer.from("png"), { width: 10 });
        await expect(failed).rejects.toThrow("out of memory");
        await expect(failed).rejects.not.toBeInstanceOf(UntransformableImageError);
    });
});
