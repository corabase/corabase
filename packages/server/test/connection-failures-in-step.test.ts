/**
 * The words node-postgres and its pool put no code on are listed twice: in
 * `@corabase/common`, for the driver and the callback runner, and here, for
 * `api/errors.ts`, which may not import that package (see
 * `src/functions/portability.test.ts`). The two are one list.
 */
import fs from "node:fs";
import path from "node:path";

const read = (file: string) => fs.readFileSync(path.resolve(__dirname, file), "utf8");

it("the server's copy of connection-failures.ts is the one in @corabase/common", () => {
    const copy = read("../src/utils/connection-failures.ts");
    expect(copy.slice(copy.indexOf("/**"))).toBe(read("../../common/src/util/connection-failures.ts"));
});
