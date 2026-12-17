import { CLIENT_VERSION_HEADER } from "@corabase/types";
import { CLIENT_HEADER, NEW_WIRE_SHAPES_SINCE, clientReadsNewWireShapes, requestReadsNewWireShapes } from "../src/api/wire-shapes";

/**
 * The gate on the 1.0 response shapes: an SDK at or above 0.43.0-0 gets them,
 * everyone else gets what they always got.
 */
describe("clientReadsNewWireShapes", () => {
    it("starts at 0.43.0-0", () => {
        expect(NEW_WIRE_SHAPES_SINCE).toBe("0.43.0-0");
    });

    it.each([
        "js/0.43.0-0",
        "js/0.43.0-rc.1",
        "js/0.43.0-alpha",
        "js/0.43.0",
        "js/0.43.7",
        "js/0.44.0",
        "js/1.0.0-rc.0",
        "js/1.0.0",
        "js/2.3.4+build.5"
    ])("a 0.43-or-later SDK (%s) reads them", (client) => {
        expect(clientReadsNewWireShapes(client)).toBe(true);
    });

    it.each([
        ["an older SDK", "js/0.42.0"],
        ["an older prerelease", "js/0.42.9-rc.1"],
        ["a source build", "js/0.0.0-dev"],
        ["another SDK's prefix", "py/1.0.0"],
        ["a browser", "Mozilla/5.0"],
        ["a malformed version", "js/1.0"],
        ["an empty one", ""],
        ["none at all", undefined],
        ["null", null]
    ])("%s (%s) does not", (_what, client) => {
        expect(clientReadsNewWireShapes(client)).toBe(false);
    });

    it("reads the header the SDK sends", () => {
        expect(CLIENT_HEADER).toBe(CLIENT_VERSION_HEADER);
        const request = (value?: string) => ({ req: { header: (name: string) => (name === CLIENT_VERSION_HEADER ? value : undefined) } });
        expect(requestReadsNewWireShapes(request("js/0.43.0"))).toBe(true);
        expect(requestReadsNewWireShapes(request("js/0.42.0"))).toBe(false);
        expect(requestReadsNewWireShapes(request())).toBe(false);
    });
});
