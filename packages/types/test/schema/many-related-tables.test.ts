import path from "node:path";
import ts from "typescript";

/**
 * A schema of many tables that are all related, each in its own file, type
 * checks. TypeScript used to follow every `() => other` thunk into the table it
 * names while it was still inside the previous one, about a hundred frames a
 * table, so `cora build`, `tsc` and the editor stopped at around fifty tables
 * with "Maximum call stack size exceeded".
 */

const TABLES = 200;
/** Files that exist in memory only; the directory has to be a real one. */
const HERE = __dirname;
const SCHEMA = path.join(__dirname, "../../src/schema/index");

const table = (i: number) => `t${i}`;

/** One chain through every table and back: each has the next, and belongs to the one before. */
function source(i: number): string {
    const next = i + 1 < TABLES ? table(i + 1) : undefined;
    const previous = i > 0 ? table(i - 1) : undefined;
    return [
        `import { col, defineTable, rel } from ${JSON.stringify(SCHEMA)};`,
        next && `import { ${next} } from "./${next}";`,
        previous && `import { ${previous} } from "./${previous}";`,
        `export const ${table(i)} = defineTable("${table(i)}", {`,
        "    columns: { id: col.uuid().primaryKey(), title: col.text().notNull() },",
        "    relations: {",
        next && `        children: rel.hasMany(() => ${next}, { foreignKey: "parent_ref" }),`,
        next && `        first: rel.hasOne(() => ${next}),`,
        previous && `        parent: rel.belongsTo(() => ${previous}, { localKey: "parent_ref" }),`,
        previous && `        others: rel.manyToMany(() => ${previous})`,
        "    },",
        "    rls: \"admin-only\"",
        "});"
    ].filter(Boolean).join("\n");
}

function diagnose(files: ReadonlyMap<string, string>): string[] {
    const options: ts.CompilerOptions = {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        strict: true,
        skipLibCheck: true,
        noEmit: true,
        types: []
    };
    const host = ts.createCompilerHost(options);
    const { getSourceFile, fileExists, readFile } = host;
    host.fileExists = (name) => files.has(name) || fileExists(name);
    host.readFile = (name) => files.get(name) ?? readFile(name);
    host.getSourceFile = (name, languageVersion, ...rest) => {
        const text = files.get(name);
        return text === undefined
            ? getSourceFile(name, languageVersion, ...rest)
            : ts.createSourceFile(name, text, languageVersion);
    };
    const program = ts.createProgram([...files.keys()], options, host);
    return [...files.keys()].flatMap((name) => program.getSemanticDiagnostics(program.getSourceFile(name)))
        .map((d) => `${path.basename(d.file?.fileName ?? "")}: ${ts.flattenDiagnosticMessageText(d.messageText, "\n")}`);
}

it(`${TABLES} related tables type check, in one chain`, () => {
    const files = new Map(Array.from({ length: TABLES }, (_, i) => [path.join(HERE, `${table(i)}.ts`), source(i)]));
    // Proof that the program reads the real builders: a wrong option is an error.
    files.set(path.join(HERE, "wrong.ts"), [
        `import { rel } from ${JSON.stringify(SCHEMA)};`,
        "import { t0 } from \"./t0\";",
        "export const wrong = rel.belongsTo(() => t0, { column: \"parent_ref\" });"
    ].join("\n"));
    expect(diagnose(files)).toEqual([expect.stringMatching(/^wrong\.ts: .*'column' does not exist/)]);
}, 120_000);
