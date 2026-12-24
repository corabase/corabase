import { execFileSync } from "node:child_process";
import * as path from "node:path";

/**
 * What an app that only reads rows downloads. esbuild and webpack keep a call
 * at the top of a module unless it is marked `@__PURE__`, and the column
 * builders of `@corabase/types`, which only a schema uses, went along with
 * every client for a few of them.
 */
const alias = (name: string, file: string) => `--alias:${name}=${path.resolve(__dirname, "../..", file)}`;

it("holds no column builders", () => {
    // The binary, not the API: that one refuses to run in jsdom.
    const code = execFileSync(require.resolve("esbuild/bin/esbuild"), [
        "--bundle", "--format=esm",
        alias("@corabase/client", "client/src/index.ts"),
        alias("@corabase/common/migrate", "common/src/migrate/index.ts"),
        alias("@corabase/common", "common/src/index.ts"),
        alias("@corabase/types", "types/src/index.ts"),
        alias("@corabase/utils", "utils/src/index.ts")
    ], {
        cwd: __dirname,
        encoding: "utf8",
        maxBuffer: 1 << 26,
        input: `
            import { createCorabaseClient } from "@corabase/client";
            createCorabaseClient({ baseUrl: "https://api.test", anonymous: true }).data.table("posts").find().then(console.log);
        `
    });
    expect(code).toContain("https://api.test");
    expect(code).not.toContain("ColumnBuilder");
}, 60_000);
