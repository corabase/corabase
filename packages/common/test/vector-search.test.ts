import { resetDeprecationWarningsForTests, toVectorSearchParams } from "../src";

describe("toVectorSearchParams", () => {
    let warn: jest.SpyInstance;
    beforeEach(() => {
        resetDeprecationWarningsForTests();
        warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    });
    afterEach(() => warn.mockRestore());

    it("names the column and the inner product as the drivers do", () => {
        expect(toVectorSearchParams({ column: "embedding", vector: [1], distance: "ip", threshold: 0 }))
            .toEqual({ property: "embedding", vector: [1], distance: "inner_product", threshold: 0 });
        expect(toVectorSearchParams({ column: "embedding", vector: [1], distance: "inner_product" }))
            .toEqual({ property: "embedding", vector: [1], distance: "inner_product" });
        expect(toVectorSearchParams(undefined)).toBeUndefined();
        expect(warn).not.toHaveBeenCalled();
    });

    it("still takes `property`, and says once what it is called now", () => {
        for (let i = 0; i < 2; i++) {
            expect(toVectorSearchParams({ property: "embedding", vector: [1] })).toEqual({ property: "embedding", vector: [1] });
        }
        expect(warn.mock.calls.map(call => String(call[0]))).toEqual([expect.stringContaining("`column`")]);
    });
});
