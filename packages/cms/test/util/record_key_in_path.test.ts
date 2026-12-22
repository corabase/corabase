/**
 * A record whose key has a slash opens at its own address, and what the
 * address is read back as is that key: bare, the slash read as the record
 * before it, open on a tab.
 */
import { getNavigationEntriesFromPath } from "@corabase/app";
import type { AdminCollection } from "@corabase/cms-types";
import { decodeUrlPath, encodeUrlPath } from "../../src/hooks/navigation/url_segments";
import { navigateToEntity } from "../../src/util/navigation_utils";
import { fakeSidePanelController, fakeUrlController } from "../helpers/fakes";

const folders: AdminCollection = { slug: "folders", table: "folders", name: "Folders", properties: {} };

describe("a record's key in an admin address", () => {
    it.each(["a/b", "/home", "home/", "50%", "50%25", "a%2Fb", "plain", "é #1?"])("opens and reads back as %j", (id) => {
        const navigate = jest.fn<void, [string]>();
        navigateToEntity({
            openRowMode: "full_screen", id, path: "folders",
            sidePanelController: fakeSidePanelController().panels,
            navigation: fakeUrlController({ buildUrlCollectionPath: encodeUrlPath, navigate })
        });
        const pathname = navigate.mock.calls[0][0].split("?")[0].split("#")[0];
        const entries = getNavigationEntriesFromPath({ path: decodeUrlPath(pathname), collections: [folders] });
        expect(entries.map(entry => entry.type)).toEqual(["collection", "entity"]);
        expect(entries[1]).toMatchObject({ entityId: id });
    });
});
