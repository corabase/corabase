import { describe, expect, it } from "@jest/globals";
import { compileSchema } from "@corabase/common";
import { col, defineAuthTable } from "@corabase/types";
import { servedMetadata } from "../src/auth/served-metadata";

const tableWith = ({ closed = false } = {}) => compileSchema([defineAuthTable("users", {
    columns: {
        id: col.uuid().primaryKey(), email: col.text(), nickname: col.text(), creditScore: col.text().private(),
        metadata: closed ? col.jsonb().private() : col.jsonb()
    },
    rls: "admin-only"
})])[0].descriptor;

/** As the repository hands it over: the added columns beside what the JSON column holds. */
const user = { metadata: { nickname: "Ann", creditscore: "7", theme: "dark" } };

describe("the metadata an auth answer carries", () => {
    it("is what the users table lets the account's holder read", () => {
        expect(servedMetadata(user, ["admin"], tableWith())).toEqual({ nickname: "Ann", theme: "dark" });
    });

    it("keeps the columns beside it when the JSON column itself is withheld", () => {
        expect(servedMetadata(user, [], tableWith({ closed: true }))).toEqual({ nickname: "Ann" });
    });

    it("is handed over whole where no users table is known", () => {
        expect(servedMetadata(user, [], undefined)).toEqual(user.metadata);
        expect(servedMetadata({ metadata: null }, [], tableWith())).toEqual({});
    });
});
