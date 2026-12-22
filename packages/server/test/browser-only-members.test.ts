import { resetDeprecationWarningsForTests } from "@corabase/common";
import { browserOnlyMembers } from "../src/backend/browser-only-members";

describe("the server client's browser-only members", () => {
    let warn: jest.SpyInstance;
    beforeEach(() => {
        resetDeprecationWarningsForTests();
        warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    });
    afterEach(() => warn.mockRestore());

    it("still work, and each says once that it belongs in the browser", () => {
        const client = { setToken: jest.fn(), setAuthTokenGetter: jest.fn(), setOnUnauthorized: jest.fn() };
        const wrapped = browserOnlyMembers(client);
        const getter = async () => "t";
        const handler = async () => true;

        wrapped.setToken("one");
        wrapped.setToken(null);
        wrapped.setAuthTokenGetter(getter);
        wrapped.setOnUnauthorized(handler);

        expect(client.setToken.mock.calls).toEqual([["one"], [null]]);
        expect(client.setAuthTokenGetter).toHaveBeenCalledWith(getter);
        expect(client.setOnUnauthorized).toHaveBeenCalledWith(handler);
        const said = warn.mock.calls.map(call => call.join(" "));
        expect(said).toHaveLength(3);
        expect(said[0]).toContain("corabase.setToken");
        expect(said[0]).toContain("getSql(c)");
    });
});
