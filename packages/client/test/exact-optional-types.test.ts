import { describe, expect, it } from "@jest/globals";
import path from "node:path";
import ts from "typescript";

/**
 * What a project with `exactOptionalPropertyTypes` may write, which `tsc --init`
 * has turned on since TypeScript 5.9. There `after?: string` refuses a variable
 * of type `string | undefined`, so the cursor loop of the pagination page and a
 * client given `token: process.env.KEY` did not compile.
 *
 * Only the consumer's own lines are judged: this package is not built with the
 * option, so its source has errors of its own under it.
 */
/** Exists only in memory. */
const consumer = path.join(__dirname, "consumer.ts");

function errorsIn(source: string): string[] {
    const root = path.resolve(__dirname, "../..");
    const options: ts.CompilerOptions = {
        noEmit: true, strict: true, exactOptionalPropertyTypes: true, skipLibCheck: true,
        target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
        lib: ["lib.es2022.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"], types: ["node"],
        paths: {
            "@corabase/client": [path.join(root, "client/src/index.ts")],
            "@corabase/types": [path.join(root, "types/src/index.ts")],
            "@corabase/common": [path.join(root, "common/src/index.ts")],
            "@corabase/utils": [path.join(root, "utils/src/index.ts")]
        }
    };
    const host = ts.createCompilerHost(options);
    const { getSourceFile, fileExists } = host;
    host.fileExists = (name) => name === consumer || fileExists(name);
    host.getSourceFile = (name, ...rest) => name === consumer
        ? ts.createSourceFile(name, source, ts.ScriptTarget.ES2022)
        : getSourceFile(name, ...rest);
    const program = ts.createProgram([consumer], options, host);
    const file = program.getSourceFile(consumer);
    return ts.getPreEmitDiagnostics(program, file).map((one) => ts.flattenDiagnosticMessageText(one.messageText, " "));
}

describe("a project with exactOptionalPropertyTypes", () => {
    it("may pass undefined for an option it has no value for", () => {
        expect(errorsIn(`
            import { createCorabaseClient } from "@corabase/client";
            declare const maybe: string | undefined;
            const client = createCorabaseClient({ baseUrl: maybe, token: maybe, auth: { authFlowMode: undefined } });
            const tasks = client.data.table<{ id: string; title: string }>("tasks");
            export async function all() {
                let after: string | undefined;
                do {
                    const { meta } = await tasks.find({ orderBy: ["title", "asc"], limit: 100, after });
                    after = meta.nextCursor;
                } while (after);
            }
            void tasks.findAll({ searchString: maybe, maxRows: undefined });
            void client.functions.invoke("orgs", {}, { path: maybe });
            void client.storage.putObject({ file: new Blob([]), key: maybe, bucket: maybe });
        `)).toEqual([]);
    });

    it("is still told of a wrong one", () => {
        expect(errorsIn(`
            import { createCorabaseClient } from "@corabase/client";
            void createCorabaseClient({ baseUrl: "" }).data.table("tasks").find({ after: 3 });
        `)).toHaveLength(1);
    });
});
