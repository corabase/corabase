import { describe, expect, jest, test } from "@jest/globals";
import { unflattenObject } from "../../src/data_import/utils/transforms";

describe("UnflattenObject function", () => {

    test("keeps the nested columns when a plain column shares their name, in either order", () => {
        const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
        // A plain cell first: writing an index into its text threw, and the
        // whole file failed to read.
        expect(unflattenObject({ tags: "a;b", "tags[0]": "a", "tags[1]": "b" })).toEqual({ tags: ["a", "b"] });
        expect(unflattenObject({ "tags[0]": "a", tags: "a;b" })).toEqual({ tags: ["a"] });
        expect(unflattenObject({ address: "Main St 1", "address.city": "Lisbon" })).toEqual({ address: { city: "Lisbon" } });
        // An empty plain cell is no conflict worth reporting.
        warn.mockClear();
        expect(unflattenObject({ tags: "", "tags[0]": "a" })).toEqual({ tags: ["a"] });
        expect(warn).not.toHaveBeenCalled();
        warn.mockRestore();
    });

    test("reads an indexed column whose name has a hyphen", () => {
        expect(unflattenObject({ "my-tags[0]": "a", "my-tags[1]": "b" })).toEqual({ "my-tags": ["a", "b"] });
    });

    test("reads the blank cells after a list's last item as the width of the file, not as items", () => {
        expect(unflattenObject({ "tags[0]": "x", "tags[1]": "", "tags[2]": "" })).toEqual({ tags: ["x"] });
        expect(unflattenObject({ "tags[0]": "a", "tags[1]": "", "tags[2]": "c", "tags[3]": "" })).toEqual({ tags: ["a", "", "c"] });
        // The columns may come in any order.
        expect(unflattenObject({ "tags[1]": "", "tags[2]": "c", "tags[0]": "a" })).toEqual({ tags: ["a", "", "c"] });
        // An item spread into columns of its own is blank when all of them are.
        expect(unflattenObject({
            "links[0].label": "A",
            "links[0].url": "",
            "links[1].label": "",
            "links[1].url": ""
        })).toEqual({ links: [{ label: "A", url: "" }] });
        expect(unflattenObject({ "rows[0].tags[0]": "a", "rows[0].tags[1]": "", "rows[1].tags[0]": "" }))
            .toEqual({ rows: [{ tags: ["a"] }] });
    });

    test("reads a list with no item in any of its columns as one blank cell", () => {
        expect(unflattenObject({ "tags[0]": "", "tags[1]": "" })).toEqual({ tags: "" });
        expect(unflattenObject({ "meta.tags[0]": "", "meta.tags[1]": "" })).toEqual({ meta: { tags: "" } });
        expect(unflattenObject({ "tags[0]": "", tags: "a;b" })).toEqual({ tags: "a;b" });
        expect(unflattenObject({ tags: "a;b", "tags[0]": "" })).toEqual({ tags: "a;b" });
    });

    test("Unflattens dotted and indexed keys into nested objects and arrays", () => {
        const input = {
            key1: "value1",
            "key2.key3": "value3",
            "array[0]": "valueA",
            "array[1]": "valueB",
            "key4.key5.key6": "value6"
        };

        const output = unflattenObject(input);

        expect(output).toEqual({
            key1: "value1",
            key2: {
                key3: "value3"
            },
            array: ["valueA", "valueB"],
            key4: {
                key5: {
                    key6: "value6"
                }
            }
        });
    });

    test("Multiple arrays test", () => {
        const input = {
            "images[0]": "dadaki/B000P0MDMS-576916726.jpg",
            "images[1]": "dadaki/B000P0MDMS-1415254616.jpg",
            "available_locales[0]": "fr",
            "available_locales[1]": "it"
        };

        const output = unflattenObject(input);

        expect(output).toEqual({
            images: [
                "dadaki/B000P0MDMS-576916726.jpg",
                "dadaki/B000P0MDMS-1415254616.jpg"
            ],
            available_locales: ["fr", "it"]
        });
    });

    test("Unflattens deeply nested and mixed object/array keys", () => {
        const input = {
            keyA: "value1",
            "keyB.keyC.keyD": "value2",
            "keyE[0]": "value3",
            "keyE[1]": "value4",
            "keyF.keyG[0]": "value5",
            "keyF.keyG[1]": "value6",
            "keyH.keyI[0].keyJ": "value7",
            "keyH.keyI[1].keyJ": "value8"
        };

        const output = unflattenObject(input);

        expect(output).toEqual({
            keyA: "value1",
            keyB: {
                keyC: {
                    keyD: "value2"
                }
            },
            keyE: ["value3", "value4"],
            keyF: {
                keyG: ["value5", "value6"]
            },
            keyH: {
                keyI: [
                    { keyJ: "value7" },
                    { keyJ: "value8" }
                ]
            }
        });
    });

});
