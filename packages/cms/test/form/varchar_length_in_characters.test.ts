/**
 * @jest-environment jsdom
 */
import { expect, it } from "@jest/globals";
import type { StringProperty } from "@corabase/cms-types";

import { mapPropertyToZod } from "../../src/form/validation";

const accepts = (columnType: StringProperty["columnType"], value: string) =>
    mapPropertyToZod({ property: { type: "string", name: "Name", columnType, validation: { max: 12 } } }).safeParse(value).success;

/** The length of a `varchar(12)` reaches the form as `validation.max`; Postgres counts an emoji as one character. */
it("holds a varchar to its length in characters", () => {
    expect(accepts("varchar", "😀".repeat(12))).toBe(true);
    expect(accepts("varchar", "😀".repeat(13))).toBe(false);
    expect(accepts("char", "😀".repeat(12))).toBe(true);
    expect(accepts("text", "😀".repeat(12))).toBe(false);
});
