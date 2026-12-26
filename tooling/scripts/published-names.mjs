/**
 * Which of a package's exported names its published declarations do not have.
 *
 * `stripInternal` in a package's `tsconfig.prod.json` leaves out of the `.d.ts`
 * whatever stands under a comment with `@internal`. `pnpm typecheck` and the
 * tests read the source, where the name is still there, so a package that
 * imports it is green everywhere until the build of all packages reaches it:
 * four names stopped a release build that way on 2026-12-23.
 *
 * Read from the source and by syntax alone, so it takes a second and needs no
 * build. A name is missing when `@internal` stands on the statement that
 * exports it, anywhere on its way through re-exports, or on its declaration. It
 * is broken when a type that its declaration writes down is missing. The reader
 * gets an error, or an `any` where `skipLibCheck` hides it. Not read: a type the compiler
 * infers, a member that is itself `@internal`, and what a package without
 * `stripInternal` passes on with `export *` (none does).
 */
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

const SOURCE = [".ts", ".tsx", "/index.ts", "/index.tsx"];

/**
 * @typedef {{ file: string, line: number, type?: string }} Cause where `@internal`
 * stands; `type` is the missing type, when it is not the name itself.
 * @typedef {{ name: string, dir: string }} Package `dir` is absolute
 */

/** @param {Package[]} packages */
export function publishedNames(packages) {
    const byName = new Map(packages.map(pkg => [pkg.name, pkg]));
    const strips = new Map();
    const modules = new Map();
    const resolved = new Map();
    /** Declarations that write down no missing type, at any depth. */
    const whole = new Set();

    const stripsInternal = pkg => {
        if (!strips.has(pkg)) {
            const config = path.join(pkg.dir, "tsconfig.prod.json");
            const host = { ...ts.sys, readDirectory: () => [], onUnRecoverableConfigFileDiagnostic: () => {} };
            strips.set(pkg, fs.existsSync(config) && ts.getParsedCommandLineOfConfigFile(config, {}, host)?.options.stripInternal === true);
        }
        return strips.get(pkg);
    };
    const packageOf = file => packages.find(pkg => file.startsWith(pkg.dir + path.sep));

    /** The source file of an entry point, or undefined for one that is no module of ours (`./index.css`). */
    function entryFile(pkg, subpath) {
        const manifest = JSON.parse(fs.readFileSync(path.join(pkg.dir, "package.json"), "utf8"));
        const target = manifest.exports?.[subpath];
        const types = typeof target === "object" ? target?.types : target;
        const built = typeof types === "string" ? /^\.\/dist\/(.+)\.d\.ts$/.exec(types) : null;
        if (!built) return undefined;
        const file = existing(path.join(pkg.dir, "src", built[1]));
        if (!file && stripsInternal(pkg)) throw new Error(`${pkg.name} exports ${subpath} as ${types}, and no source file of that name was found.`);
        return file;
    }

    const existing = base => [base, ...SOURCE.map(end => base.replace(/\.js$/, "") + end)].find(file => fs.existsSync(file) && fs.statSync(file).isFile());

    /** The file a specifier names, or undefined for a dependency's. */
    function resolve(from, specifier) {
        const key = specifier.startsWith(".") ? path.resolve(path.dirname(from), specifier) : specifier;
        if (!resolved.has(key)) resolved.set(key, key === specifier ? ofPackage(specifier) : existing(key));
        return resolved.get(key);
    }

    function ofPackage(specifier) {
        const [, name, rest] = /^(@[^/]+\/[^/]+|[^/]+)(\/.*)?$/.exec(specifier) ?? [];
        const pkg = byName.get(name);
        return pkg && entryFile(pkg, `.${rest ?? ""}`);
    }

    function read(file) {
        if (modules.has(file)) return modules.get(file);
        const source = ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
        const strip = stripsInternal(packageOf(file) ?? {});
        // The compiler's own test for what it leaves out.
        const internal = node => strip && ts.isInternalDeclaration(node, source);
        const at = node => ({ file, line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1 });
        const module = { file, internal, at, exports: new Map(), stars: [], locals: new Map(), imports: new Map() };
        modules.set(file, module);

        const declare = (name, node, statement) => {
            module.locals.set(name, [...module.locals.get(name) ?? [], { node, gone: internal(statement) ? at(statement) : undefined }]);
            const flags = ts.getCombinedModifierFlags(statement);
            if (flags & ts.ModifierFlags.Export) module.exports.set(flags & ts.ModifierFlags.Default ? "default" : name, { local: name });
        };
        for (const statement of source.statements) {
            const from = statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier) ? statement.moduleSpecifier.text : undefined;
            if (ts.isExportDeclaration(statement)) {
                const gone = internal(statement) ? at(statement) : undefined;
                if (!statement.exportClause) module.stars.push({ from, gone });
                else if (ts.isNamespaceExport(statement.exportClause)) module.exports.set(statement.exportClause.name.text, { gone });
                else for (const one of statement.exportClause.elements) {
                    const local = (one.propertyName ?? one.name).text;
                    // Exported twice, it is missing only when both are.
                    if (module.exports.has(one.name.text) && gone) continue;
                    module.exports.set(one.name.text, from ? { from, name: local, gone } : { local, gone });
                }
            } else if (ts.isImportDeclaration(statement)) {
                const { name, namedBindings } = statement.importClause ?? {};
                if (name) module.imports.set(name.text, { from, name: "default" });
                if (namedBindings && ts.isNamedImports(namedBindings)) {
                    for (const one of namedBindings.elements) module.imports.set(one.name.text, { from, name: (one.propertyName ?? one.name).text });
                }
            } else if (ts.isVariableStatement(statement)) {
                for (const one of statement.declarationList.declarations) if (ts.isIdentifier(one.name)) declare(one.name.text, one, statement);
            } else if (statement.name && ts.isIdentifier(statement.name)) {
                declare(statement.name.text, statement, statement);
            }
        }
        return module;
    }

    /** Where a name of `file` ends up: `gone` when it is missing, else the declarations that stay. */
    function lookup(file, name, seen = new Set()) {
        if (!file || seen.has(`${file}\0${name}`)) return {};
        seen.add(`${file}\0${name}`);
        const module = read(file);
        const found = module.exports.get(name);
        if (found) {
            if (found.gone) return { found: true, gone: found.gone };
            if (found.from) return { found: true, ...lookup(resolve(file, found.from), found.name, seen) };
            return found.local ? { found: true, ...lookupLocal(module, found.local, seen) } : { found: true };
        }
        if (name === "default") return {};
        let missing = {};
        for (const { from, gone } of module.stars) {
            const through = lookup(resolve(file, from), name, seen);
            if (!through.found) continue;
            if (!gone && !through.gone) return through;
            missing = { found: true, gone: through.gone ?? gone };
        }
        return missing;
    }

    function lookupLocal(module, name, seen = new Set()) {
        const declared = module.locals.get(name);
        if (declared) {
            const kept = declared.filter(one => !one.gone).map(one => one.node);
            return kept.length ? { module, kept } : { gone: declared[0].gone };
        }
        const imported = module.imports.get(name);
        return imported ? lookup(resolve(module.file, imported.from), imported.name, seen) : {};
    }

    /** The first missing type that a declaration writes down, itself or by way of another. */
    function brokenBy({ module, kept = [] }, seen) {
        for (const node of kept) {
            if (seen.has(node) || whole.has(node)) continue;
            seen.add(node);
            for (const name of typesIn(node, module.internal)) {
                const found = lookupLocal(module, name);
                const cause = found.gone ? { ...found.gone, type: name } : brokenBy(found, seen);
                if (cause) return cause;
            }
        }
        return undefined;
    }

    return {
        /**
         * Every name of an entry point that its declarations lack or break.
         *
         * @param {string} specifier `@corabase/types`, `@corabase/server/driver`
         * @returns {Map<string, Cause>}
         */
        missing(specifier) {
            const causes = new Map();
            const [, name] = /^(@[^/]+\/[^/]+|[^/]+)/.exec(specifier) ?? [];
            if (!byName.has(name) || !stripsInternal(byName.get(name))) return causes;
            const file = resolve("", specifier);
            const names = new Set();
            const collect = (at, seen) => {
                if (!at || seen.has(at)) return;
                seen.add(at);
                const module = read(at);
                for (const name of module.exports.keys()) names.add(name);
                for (const { from } of module.stars) collect(resolve(at, from), seen);
            };
            collect(file, new Set());
            for (const exported of names) {
                const found = lookup(file, exported);
                const read = new Set();
                const cause = found.gone ?? brokenBy(found, read);
                if (cause) causes.set(exported, cause);
                else for (const node of read) whole.add(node);
            }
            return causes;
        }
    };
}

/** The type names that a declaration's `.d.ts` writes: no body, no initializer, nothing private or `@internal`. */
function typesIn(declaration, internal) {
    const names = new Set();
    const first = name => ts.isQualifiedName(name) ? first(name.left) : name.text;
    const visit = node => {
        if (ts.isBlock(node) || (node !== declaration && (ts.isTypeElement(node) || ts.isClassElement(node)) && internal(node))) return;
        const modifiers = ts.canHaveModifiers(node) ? ts.getModifiers(node) ?? [] : [];
        if (modifiers.some(modifier => modifier.kind === ts.SyntaxKind.PrivateKeyword)) return;
        if (ts.isTypeReferenceNode(node)) names.add(first(node.typeName));
        if (ts.isTypeQueryNode(node) && ts.isIdentifier(node.exprName)) names.add(node.exprName.text);
        if (ts.isExpressionWithTypeArguments(node) && ts.isIdentifier(node.expression)) names.add(node.expression.text);
        ts.forEachChild(node, child => {
            if (child !== node.initializer) visit(child);
        });
    };
    visit(declaration);
    // A type parameter is its own, whatever else the file calls by that name.
    for (const parameter of declaration.typeParameters ?? []) names.delete(parameter.name.text);
    return names;
}

/**
 * The imports, in `text`, of names that are missing from what they import.
 *
 * @param {string} file for the parser, which reads `.tsx` another way
 * @param {string} text
 * @param {(specifier: string) => Map<string, Cause>} missing
 * @returns {{ line: number, name: string, specifier: string, cause: Cause }[]}
 */
export function missingImports(file, text, missing) {
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
    const found = [];
    const namespaces = new Map();
    const note = (node, name, specifier) => {
        const cause = missing(specifier).get(name);
        if (cause) found.push({ line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1, name, specifier, cause });
    };
    const specifierOf = node => node && ts.isStringLiteralLike(node) ? node.text : undefined;
    const visit = node => {
        if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
            const specifier = specifierOf(node.moduleSpecifier);
            const bindings = ts.isImportDeclaration(node) ? node.importClause?.namedBindings : node.exportClause;
            if (specifier && bindings && (ts.isNamedImports(bindings) || ts.isNamedExports(bindings))) {
                for (const one of bindings.elements) note(one, (one.propertyName ?? one.name).text, specifier);
            } else if (specifier && bindings && ts.isNamespaceImport(bindings)) namespaces.set(bindings.name.text, specifier);
        } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
            const name = node.qualifier && (ts.isQualifiedName(node.qualifier) ? undefined : node.qualifier.text);
            const specifier = specifierOf(node.argument.literal);
            if (name && specifier) note(node, name, specifier);
        } else if (ts.isVariableDeclaration(node) && ts.isObjectBindingPattern(node.name) && node.initializer) {
            // `const { a } = await import("…")`
            const awaited = ts.isAwaitExpression(node.initializer) ? node.initializer.expression : undefined;
            const specifier = awaited && ts.isCallExpression(awaited) && awaited.expression.kind === ts.SyntaxKind.ImportKeyword ? specifierOf(awaited.arguments[0]) : undefined;
            if (specifier) for (const one of node.name.elements) if (ts.isIdentifier(one.propertyName ?? one.name)) note(one, (one.propertyName ?? one.name).text, specifier);
        } else if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) && namespaces.has(node.expression.text)) {
            note(node, node.name.text, namespaces.get(node.expression.text));
        } else if (ts.isQualifiedName(node) && ts.isIdentifier(node.left) && namespaces.has(node.left.text)) {
            note(node, node.right.text, namespaces.get(node.left.text));
        }
        ts.forEachChild(node, visit);
    };
    visit(source);
    return found;
}

const NOT_BUILT = /(?:^|\/)(?:node_modules|dist|dist-bundle|out|test|tests|e2e|__tests__|coverage|\.[^/]+)(?:\/|$)|\.(?:test|spec)\.tsx?$|\.d\.ts$/;

/**
 * Every import of a missing name in the packages' own code. Tests are left out:
 * they resolve the packages to their source, where the name is.
 *
 * @param {Package[]} packages
 */
export function importsOfMissingNames(packages) {
    const names = publishedNames(packages);
    const causes = new Map();
    const missing = specifier => {
        if (!causes.has(specifier)) causes.set(specifier, names.missing(specifier));
        return causes.get(specifier);
    };
    const own = packages.map(pkg => pkg.name.replace(/[/.]/g, "\\$&")).join("|");
    const specifiers = new RegExp(`["'\`]((?:${own})(?:/[\\w./-]+)?)["'\`]`, "g");
    const findings = [];
    let read = 0;
    const walk = (root, dir) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const file = path.join(dir, entry.name);
            if (NOT_BUILT.test(path.relative(root, file))) continue;
            // A package inside this one's folder is read as itself.
            if (entry.isDirectory()) { if (!packages.some(pkg => pkg.dir === file)) walk(root, file); }
            else if (/\.tsx?$/.test(entry.name)) {
                const text = fs.readFileSync(file, "utf8");
                const asked = new Set([...text.matchAll(specifiers)].map(match => match[1]));
                if (!asked.size) continue;
                read++;
                // Parsed only when a missing name is somewhere in it.
                if (![...asked].some(specifier => [...missing(specifier).keys()].some(name => text.includes(name)))) continue;
                for (const found of missingImports(file, text, missing)) findings.push({ file, ...found });
            }
        }
    };
    for (const pkg of packages) walk(pkg.dir, pkg.dir);
    return { findings, read, missing: [...causes.values()].reduce((sum, map) => sum + map.size, 0) };
}
