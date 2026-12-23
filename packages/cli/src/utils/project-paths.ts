/**
 * The path aliases of a project's backend (`paths` in `backend/tsconfig.json`),
 * for the two readers that are not TypeScript: the importer that loads the
 * tables, and the bundle, whose emitted files Node loads as they are.
 */
import fs from "fs";
import os from "os";
import path from "path";
import type { ts as TsApi } from "ts-morph";

/** The aliases of a project, each target an absolute path. */
export interface ProjectPaths {
    /** Aliases onto the project's own code. */
    paths: Record<string, string[]>;
    /** Aliases with no target inside the project. */
    dropped: string[];
    /** The config sets `baseUrl`, itself or through `extends`. */
    hasBaseUrl: boolean;
}

const isInside = (root: string, target: string): boolean => {
    const relative = path.relative(root, target);
    return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
};

/**
 * Read them with TypeScript's own config parser, which follows `extends` and
 * resolves each target against the config that declares it.
 *
 * An alias that leaves the project is dropped. A monorepo commonly aliases its
 * workspace packages to their **source** (`"@acme/types":
 * ["packages/types/src/index.ts"]`) so editors jump to real files. That is right
 * for developing the monorepo and wrong for building a bundle, which is built
 * against *installed packages*: it drags foreign `.ts` files into the program.
 *
 * A `baseUrl` is a fallback for every bare name, so it is read as the alias it
 * amounts to, `"*"`. TypeScript 6 deprecates the option and 7 drops it.
 *
 * Undefined when there is nothing to alias.
 */
export async function readProjectPaths(projectRoot: string): Promise<ProjectPaths | undefined> {
    const file = path.join(projectRoot, "backend", "tsconfig.json");
    if (!fs.existsSync(file)) return undefined;
    // Loading the compiler costs a few hundred milliseconds, and most projects alias nothing.
    if (!/"(paths|baseUrl|extends)"/.test(fs.readFileSync(file, "utf8"))) return undefined;

    const { ts } = await import("ts-morph");
    const { config } = ts.readConfigFile(file, ts.sys.readFile);
    if (!config) return undefined;
    // The compiler options are all that is read, so the files are not listed.
    const { options } = ts.parseJsonConfigFileContent(
        config,
        { ...ts.sys, readDirectory: () => [] },
        path.dirname(file),
        undefined,
        file
    );

    const base = options.baseUrl
        ?? (typeof options.pathsBasePath === "string" ? options.pathsBasePath : path.dirname(file));
    const declared: Record<string, string[]> = { ...options.paths };
    if (options.baseUrl !== undefined) declared["*"] ??= [path.join(options.baseUrl, "*")];

    const paths: Record<string, string[]> = {};
    const dropped: string[] = [];
    for (const [alias, targets] of Object.entries(declared)) {
        const own = targets.map(target => path.resolve(base, target)).filter(target => isInside(projectRoot, target));
        if (own.length > 0) paths[alias] = own;
        else if (options.paths?.[alias]) dropped.push(alias);
    }
    if (Object.keys(paths).length === 0 && dropped.length === 0 && options.baseUrl === undefined) return undefined;
    return { paths, dropped, hasBaseUrl: options.baseUrl !== undefined };
}

const written = new Set<string>();

/**
 * Write the aliases as a config of their own, for a loader that takes only a
 * file: jiti, which reads it again for every module it loads. So it stays until
 * the process ends, outside the project.
 */
export function writePathsConfig(aliases: ProjectPaths): string {
    if (written.size === 0) {
        process.once("exit", () => {
            for (const dir of written) fs.rmSync(dir, { recursive: true, force: true });
        });
    }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "corabase-paths-"));
    written.add(dir);
    const file = path.join(dir, "tsconfig.json");
    fs.writeFileSync(file, JSON.stringify({ compilerOptions: { paths: aliases.paths } }));
    return file;
}

/** The file TypeScript emits for a source, by its extension. */
const emittedName = (source: string): string =>
    source.replace(/\.tsx?$/, ".js").replace(/\.mts$/, ".mjs").replace(/\.cts$/, ".cjs");

/**
 * A function that answers what an emitted file has to import instead of an
 * alias: the relative path of the file it stands for, or undefined for a name
 * that is no alias of the project's own code (a package, or a Node built-in).
 *
 * Resolved by TypeScript, so several targets, an index file and a wildcard
 * mean here what they meant to the compile.
 */
export async function aliasResolver(
    projectRoot: string,
    outDir: string,
    aliases: ProjectPaths
): Promise<(emittedFile: string, specifier: string) => string | undefined> {
    const { ts } = await import("ts-morph");
    const options: TsApi.CompilerOptions = {
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        allowJs: true,
        resolveJsonModule: true,
        paths: aliases.paths
    };
    // Resolution answers real paths; `/tmp` on macOS is a link.
    const realRoot = fs.realpathSync(projectRoot);
    const names = Object.keys(aliases.paths).map(alias => alias.split("*"));
    const isAliased = (specifier: string): boolean => names.some(([before, after]) => after === undefined
        ? specifier === before
        : specifier.length >= before.length + after.length && specifier.startsWith(before) && specifier.endsWith(after));

    return (emittedFile, specifier) => {
        if (!isAliased(specifier)) return undefined;
        const importer = path.join(projectRoot, path.relative(outDir, emittedFile));
        const found = ts.resolveModuleName(specifier, importer, options, ts.sys).resolvedModule;
        if (!found || found.isExternalLibraryImport) return undefined;
        if (!isInside(realRoot, found.resolvedFileName) || found.resolvedFileName.includes("/node_modules/")) return undefined;

        const target = path.join(outDir, emittedName(path.relative(realRoot, found.resolvedFileName)));
        const relative = path.relative(path.dirname(emittedFile), target).split(path.sep).join("/");
        return relative.startsWith(".") ? relative : `./${relative}`;
    };
}
