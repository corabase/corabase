/**
 * What an app sees through a type: every member reachable from an entry point,
 * at any depth, with its parameters, its options and what it answers.
 *
 * `api-surface.mjs` records an export's name and the names of its members, one
 * level down. The client an app holds is the return value of a function, and
 * its `auth`, `functions` and `storage` are what factories return, so all of it
 * was the two words `function createCorabaseClient`: `signInWithEmail` could be
 * renamed, `batch` could lose an argument, and no baseline changed.
 *
 * This walks the types instead, with the compiler, from the entry points it is
 * given. Nothing below them is named here. Lines are:
 *
 *   createCorabaseClient(options: X): Y     an entry point, or a method
 *   X.key?: string                          a member; `?` when it may be absent
 *   client.auth.signUp(options).email: …    a member of an object with no name,
 *                                           by the path that reaches it: `(p)`
 *                                           is a parameter, `()` the answer
 *   X | "a"                                 one alternative of a union
 *   X requires a, b                         what a caller must pass, in one
 *                                           line so that a new demand changes it
 *   X = …                                   a type only its own text describes
 *
 * A type of ours is described once, under its name. A type of the platform or
 * of a dependency is only named. Private, `_` and `@internal` members are left
 * out: no published declaration has them.
 *
 * `@outsidePromise` is for what a published declaration does have and the 1.0
 * promise does not cover: our own packages call it, so `@internal`, which takes
 * it out of the declarations, would break them. A member with the tag has no
 * line, a type with it is named and not described, and both are in `outside`,
 * which a test compares with docs/compatibility.md.
 */
import path from "node:path";
import ts from "typescript";

const { TypeFlags: T, ObjectFlags: O, SymbolFlags: S } = ts;

/** A type's name in a line, until every name is known: two types may share one. */
const MARK = "\u0001";

/**
 * @param {ts.Program} program
 * @param {{
 *   ours: (file: string) => boolean,
 *   where: (file: string) => string,
 *   entries: { file: string, exports?: string[], written?: boolean }[],
 *   rename?: Record<string, string>
 * }} options `ours` tells our declarations from a dependency's, `where` names a
 * file where two types share a name, `entries` are modules with the exports to
 * walk (all of them when not said) and whether an app writes its types, not
 * only reads them, `rename` gives a type a plainer name.
 * @returns {{ entryPoints: string[], types: string[], outside: string[] }}
 */
export function typeSurface(program, { ours, where, entries, rename = {} }) {
    const checker = program.getTypeChecker();
    const lines = new Set();
    const entryPoints = new Set();
    const names = new Map();
    const seen = new Set();
    const outside = new Set();
    /** @type {{ symbol: ts.Symbol, input: boolean }[]} */
    const queue = [];
    let out = lines;

    const fileOf = symbol => symbol.declarations?.[0]?.getSourceFile().fileName ?? "";
    const isOurs = symbol => Boolean(symbol.declarations?.length) && symbol.declarations.every(d => ours(d.getSourceFile().fileName));
    const unalias = symbol => symbol.flags & S.Alias ? checker.getAliasedSymbol(symbol) : symbol;
    const oneLine = text => text.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|\s)\/\/.*$/gm, " ").replace(/\s+/g, " ").trim();

    /** Whether a declaration carries `tag`; for `{ name }`, whether what `name` stands for does. */
    const tagged = (symbol, tag) => (symbol.declarations ?? []).some(d => {
        const value = ts.isShorthandPropertyAssignment(d) ? checker.getShorthandAssignmentValueSymbol(d) : undefined;
        return [d, ...value?.declarations ?? []].some(at => ts.getJSDocTags(at).some(found => found.tagName.text === tag));
    });

    function hidden(symbol) {
        const name = symbol.getName();
        if (name.startsWith("_") && !name.startsWith("__@")) return true;
        if (name === "prototype") return true;
        return tagged(symbol, "internal") || (symbol.declarations ?? []).some(d =>
            Boolean(ts.getCombinedModifierFlags(d) & (ts.ModifierFlags.Private | ts.ModifierFlags.Protected))
            || (d.name && ts.isPrivateIdentifier(d.name)));
    }

    /** The members a release of ours can take away: not `Error`'s or `Array`'s own. */
    const membersOf = type => checker.getPropertiesOfType(type).filter(member => !hidden(member) && (!member.declarations?.length || isOurs(member)));

    const memberName = symbol => {
        const name = symbol.getName();
        if (name.startsWith("__@")) return `[${name.slice(3).split("@")[0]}]`;
        return /^[\w$]+$/.test(name) ? name : JSON.stringify(name);
    };

    function mention(symbol, input) {
        const name = rename[symbol.getName()] ?? symbol.getName();
        const key = `${MARK}${name}${MARK}${where(fileOf(symbol))}${MARK}`;
        names.set(name, (names.get(name) ?? new Set()).add(key));
        const id = `${key}${input}`;
        if (!seen.has(id)) {
            seen.add(id);
            if (tagged(symbol, "outsidePromise")) outside.add(key);
            else queue.push({ symbol, input });
        }
        return key;
    }

    const typeArgs = (args, ctx) => args?.length ? `<${args.map(arg => print(arg, ctx)).join(", ")}>` : "";

    /** The types of ours that a piece of source text names. */
    function mentionsIn(node, input) {
        const visit = child => {
            const name = ts.isTypeReferenceNode(child) ? child.typeName
                : ts.isExpressionWithTypeArguments(child) ? child.expression : undefined;
            const found = name && checker.getSymbolAtLocation(name);
            const symbol = found && unalias(found);
            if (symbol && !(symbol.flags & S.TypeParameter) && symbol.flags & S.Type && isOurs(symbol)) mention(symbol, input);
            ts.forEachChild(child, visit);
        };
        visit(node);
    }

    const ownText = (node, input) => {
        mentionsIn(node, input);
        return oneLine(node.getText());
    };

    /**
     * @typedef {{ input: boolean, at: string | null, stack: ts.Type[], alias?: ts.Symbol, optional?: boolean }} Ctx
     * `at` is the path an unnamed object's members are written under; null
     * writes the object out where it stands. `optional` leaves out the
     * `undefined` that a `?` already says.
     */

    /** @param {ts.Type} type @param {Ctx} ctx @returns {string} */
    function print(type, ctx) {
        const alias = type.aliasSymbol;
        if (alias && alias !== ctx.alias) {
            const args = typeArgs(type.aliasTypeArguments, ctx);
            return `${isOurs(alias) ? mention(alias, ctx.input) : alias.getName()}${args}`;
        }
        if (type.flags & T.TypeParameter) return type.symbol?.getName() ?? "this";
        if (type.flags & T.EnumLike && type.symbol && !(type.flags & T.Union && !(type.symbol.flags & S.Enum))) {
            const symbol = type.symbol.flags & S.EnumMember ? checker.getSymbolAtLocation(type.symbol.valueDeclaration.parent.name) : type.symbol;
            return isOurs(symbol) ? mention(symbol, ctx.input) : symbol.getName();
        }
        if (type.isUnion()) return union(type, ctx).join(" | ");
        ctx = { ...ctx, optional: false };
        if (type.isIntersection()) {
            return type.types.map(part => {
                const text = print(part, { ...ctx, alias: undefined });
                return part.isUnion() && !part.aliasSymbol || isCall(part) ? `(${text})` : text;
            }).join(" & ");
        }
        if (type.flags & T.Conditional) return ownText(type.root.node, ctx.input);
        if (type.flags & T.IndexedAccess) return `${print(type.objectType, ctx)}[${print(type.indexType, ctx)}]`;
        if (type.flags & T.Index) return `keyof ${print(type.type, ctx)}`;
        if (type.flags & T.Object) return object(type, ctx);
        return checker.typeToString(type, undefined, ts.TypeFormatFlags.NoTruncation);
    }

    /** The alternatives of a union, sorted: the compiler's own order follows what it happened to read first. */
    function union(type, ctx) {
        // A tree: its nodes are the union itself again, by way of each alternative.
        if (ctx.stack.includes(type)) return ["(itself)"];
        const parts = alternatives(type).filter(part => !(ctx.optional && part.flags & T.Undefined));
        const inner = { ...ctx, alias: undefined, optional: false, stack: [...ctx.stack, type], at: parts.filter(hasUnnamed).length > 1 ? null : ctx.at };
        const printed = new Set(parts.map(part => isCall(part) && parts.length > 1 ? `(${print(part, inner)})` : print(part, inner)));
        if (printed.has("true") && printed.has("false")) {
            printed.delete("true");
            printed.delete("false");
            printed.add("boolean");
        }
        const last = text => text === "null" || text === "undefined" ? 1 : 0;
        return [...printed].sort((a, b) => last(a) - last(b) || (a < b ? -1 : 1));
    }

    /** What a union was written from: `Json | undefined` names `Json`, where its flat list no longer does. */
    function alternatives(type) {
        const written = type.origin?.flags & T.Union ? type.origin.types : type.types;
        return written.flatMap(part => part.isUnion() && !part.aliasSymbol && !(part.flags & T.EnumLike) ? alternatives(part) : [part]);
    }

    /** Whether a type holds an object whose members would be written under the path. */
    const hasUnnamed = type => !type.aliasSymbol && (type.isIntersection()
        ? type.types.some(hasUnnamed)
        : Boolean(type.flags & T.Object && isUnnamed(type) && !type.getCallSignatures().length));

    /** A bare function type, which needs brackets beside anything else. */
    const isCall = type => Boolean(type.flags & T.Object && !type.aliasSymbol && isUnnamed(type) && type.getCallSignatures().length && !membersOf(type).length);

    /** The calls a member answers: a function's own, or each of two that were declared for it. */
    function callsOf(type) {
        if (type.isIntersection() && type.types.every(part => part.flags & T.Object && isUnnamed(part) && part.getCallSignatures().length)) {
            return type.types.flatMap(part => part.getCallSignatures());
        }
        return type.flags & T.Object && !type.aliasSymbol && isUnnamed(type) ? type.getCallSignatures() : [];
    }

    const isUnnamed = type => !type.symbol
        || Boolean(type.objectFlags & (O.Mapped | O.Anonymous) && !(type.symbol.flags & (S.Class | S.Interface | S.Enum | S.ValueModule)));

    function object(type, ctx) {
        if (checker.isTupleType(type)) {
            const { elementFlags, labeledElementDeclarations } = type.target;
            return `[${checker.getTypeArguments(type).map((arg, i) => {
                const label = labeledElementDeclarations?.[i]?.name.getText();
                const rest = elementFlags[i] & ts.ElementFlags.Variable;
                const maybe = elementFlags[i] & ts.ElementFlags.Optional;
                return `${rest ? "..." : ""}${label ? `${label}${maybe ? "?" : ""}: ` : ""}${print(arg, { ...ctx, at: null })}${rest ? "[]" : ""}`;
            }).join(", ")}]`;
        }
        if (checker.isArrayType(type)) {
            const [item] = checker.getTypeArguments(type);
            const text = print(item, { ...ctx, at: ctx.at === null ? null : `${ctx.at}[]` });
            const readonly = type.symbol?.getName() === "ReadonlyArray" ? "readonly " : "";
            const wrap = !item.aliasSymbol && (item.isUnionOrIntersection() || (item.flags & T.Object && isUnnamed(item) && item.getCallSignatures().length)) && !/^\S+$/.test(text);
            return `${readonly}${wrap ? `(${text})` : text}[]`;
        }
        if (type.objectFlags & (O.ClassOrInterface | O.Reference) && type.symbol) {
            const all = checker.getTypeArguments(type);
            // A class or an interface carries its own `this` after its parameters.
            const params = type.target?.typeParameters?.length ?? 0;
            const args = typeArgs(all.slice(0, params), ctx);
            return `${isOurs(type.symbol) ? mention(type.symbol, ctx.input) : type.symbol.getName()}${args}`;
        }
        if (ctx.stack.includes(type) || ctx.stack.length > 12) return "(itself)";
        const inside = { ...ctx, alias: undefined, stack: [...ctx.stack, type] };
        if (type.symbol && type.symbol.flags & S.Class) return `typeof ${mention(type.symbol, ctx.input)}`;

        const calls = type.getCallSignatures();
        const news = type.getConstructSignatures();
        const members = membersOf(type);
        const indexes = checker.getIndexInfosOfType(type);
        if (!members.length && !indexes.length && calls.length + news.length === 1) {
            const { params, answer } = signature(calls[0] ?? news[0], { ...inside, at: null });
            return `${news.length ? "new " : ""}${params} => ${answer}`;
        }
        if (type.objectFlags & O.Mapped && !members.length && !indexes.length && type.declaration) return ownText(type.declaration, ctx.input);
        if (!members.length && !indexes.length && !calls.length && !news.length) {
            return checker.getPropertiesOfType(type).length ? checker.typeToString(type, undefined, ts.TypeFormatFlags.NoTruncation) : "{}";
        }
        if (ctx.at !== null && (members.length || indexes.length)) {
            describe(type, ctx.at, inside);
            return "{…}";
        }
        const parts = [
            ...[...calls, ...news].map((sig, i) => {
                const { params, answer } = signature(sig, inside);
                return `${i >= calls.length ? "new " : ""}${params}: ${answer}`;
            }),
            ...indexes.map(info => `[key: ${print(info.keyType, inside)}]: ${print(info.type, inside)}`),
            ...members.map(member => {
                const { optional, type: of } = memberType(member);
                return `${memberName(member)}${optional ? "?" : ""}: ${print(of, { ...inside, optional })}`;
            }).sort()
        ];
        return `{ ${parts.join("; ")} }`;
    }

    /** A member's type, and the function it is when a `?` is all that stands beside it. */
    function memberType(member) {
        const type = checker.getTypeOfSymbol(member);
        const optional = Boolean(member.flags & S.Optional);
        if (!optional || !type.isUnion() || type.aliasSymbol) return { optional, type };
        const rest = alternatives(type).filter(part => !(part.flags & T.Undefined));
        return { optional, type: rest.length === 1 ? rest[0] : type };
    }

    const typeParams = (params, ctx) => params?.length ? `<${params.map(param => {
        const constraint = checker.getBaseConstraintOfType(param) && param.symbol?.declarations?.[0]?.constraint;
        const fallback = param.symbol?.declarations?.[0]?.default;
        return `${param.symbol.getName()}${constraint ? ` extends ${ownText(constraint, ctx.input)}` : ""}${fallback ? ` = ${ownText(fallback, ctx.input)}` : ""}`;
    }).join(", ")}>` : "";

    /** A call: its parameters are the other side's to give, its answer is this side's. */
    function signature(sig, ctx) {
        const generic = typeParams(sig.typeParameters, ctx);
        const params = sig.getParameters().map((param, i) => {
            const declared = param.valueDeclaration;
            const name = param.getName().startsWith("__") ? `arg${i + 1}` : param.getName();
            const optional = Boolean(declared && ts.isParameter(declared) && (declared.questionToken || declared.initializer));
            const rest = Boolean(declared && ts.isParameter(declared) && declared.dotDotDotToken);
            const type = checker.getTypeOfSymbol(param);
            const at = ctx.at === null ? null : `${ctx.at}(${name})`;
            return `${rest ? "..." : ""}${name}${optional ? "?" : ""}: ${print(type, { ...ctx, alias: undefined, optional, input: !ctx.input, at })}`;
        });
        const declared = sig.declaration?.type;
        ctx = { ...ctx, optional: false };
        const answer = declared && ts.isTypePredicateNode(declared)
            ? ownText(declared, ctx.input)
            : print(sig.getReturnType(), { ...ctx, alias: undefined, at: ctx.at === null ? null : `${ctx.at}()` });
        return { params: `${generic}(${params.join(", ")})`, answer };
    }

    /** One member, or one entry point, as its line or lines. */
    function line(at, type, { optional, readonly }, ctx) {
        const mark = optional ? "?" : "";
        const calls = callsOf(type);
        if (!calls.length) {
            const text = print(type, { ...ctx, alias: undefined, optional, at });
            out.add(`${at}${mark}: ${text}${readonly ? " (readonly)" : ""}`);
            return;
        }
        for (const sig of calls) {
            const { params, answer } = signature(sig, { ...ctx, alias: undefined, at });
            out.add(`${at}${mark}${params}: ${answer}`);
        }
        if (membersOf(type).length) describe(type, at, { ...ctx, stack: [...ctx.stack, type] });
    }

    /** The members of an object, each under `at`. */
    function describe(type, at, ctx) {
        const members = membersOf(type);
        for (const member of members) {
            if (tagged(member, "outsidePromise")) {
                outside.add(`${at}.${memberName(member)}`);
                continue;
            }
            const { optional, type: of } = memberType(member);
            const readonly = (member.declarations ?? []).some(d => ts.getCombinedModifierFlags(d) & ts.ModifierFlags.Readonly);
            line(`${at}.${memberName(member)}`, of, { optional, readonly }, ctx);
        }
        for (const info of checker.getIndexInfosOfType(type)) {
            line(`${at}[${print(info.keyType, { ...ctx, at: null })}]`, info.type, {}, ctx);
        }
        if (!ctx.input) return;
        const required = members.filter(member => !(member.flags & S.Optional) && !tagged(member, "outsidePromise")).map(memberName).sort();
        if (required.length) out.add(`${at} requires ${required.join(", ")}`);
    }

    /** A named type of ours, under its name. */
    function declare(symbol, input) {
        const at = mention(symbol, input);
        const type = checker.getDeclaredTypeOfSymbol(symbol);
        const ctx = { input, at, stack: [], alias: symbol };
        const node = symbol.declarations.find(d => ts.isTypeAliasDeclaration(d) || ts.isInterfaceDeclaration(d) || ts.isClassDeclaration(d));
        const params = node?.typeParameters?.map(param => oneLine(param.getText()));
        if (params?.length) {
            node.typeParameters.forEach(param => mentionsIn(param, input));
            out.add(`${at}<${params.join(", ")}>`);
        }
        if (symbol.flags & S.Enum) {
            for (const member of checker.getExportsOfModule(symbol)) {
                out.add(`${at}.${member.getName()} = ${JSON.stringify(checker.getConstantValue(member.valueDeclaration))}`);
            }
            return;
        }
        if (type.isUnion()) {
            for (const part of union(type, { ...ctx, at: null })) out.add(`${at} | ${part}`);
            return;
        }
        if (type.isIntersection()) {
            // What a type parameter decides is in no member list.
            for (const part of type.types) {
                if (part.flags & (T.Instantiable) || (part.flags & T.Object && part.objectFlags & O.Mapped && !checker.getPropertiesOfType(part).length)) {
                    out.add(`${at} & ${print(part, { ...ctx, at: null })}`);
                }
            }
        }
        if (!checker.isTupleType(type) && (type.flags & T.Object || type.isIntersection())) {
            const all = checker.getPropertiesOfType(type);
            for (const sig of type.getCallSignatures()) {
                const { params: text, answer } = signature(sig, ctx);
                out.add(`${at}${text}: ${answer}`);
            }
            describe(type, at, { ...ctx, alias: undefined, stack: [type] });
            const foreign = (node?.heritageClauses ?? []).flatMap(clause => clause.types).filter(base => {
                const found = checker.getSymbolAtLocation(base.expression);
                return found && !isOurs(unalias(found));
            });
            for (const base of foreign) out.add(`${at} extends ${ownText(base, input)}`);
            const described = membersOf(type).length || type.getCallSignatures().length || checker.getIndexInfosOfType(type).length;
            if (described && (!node || !ts.isTypeAliasDeclaration(node) || all.length === membersOf(type).length)) return;
            if (!described && !(node && ts.isTypeAliasDeclaration(node))) {
                if (!foreign.length) out.add(`${at}: {}`);
                return;
            }
        }
        if (node && ts.isTypeAliasDeclaration(node)) out.add(`${at} = ${ownText(node.type, input)}`);
    }

    out = entryPoints;
    for (const { file, exports, written = false } of entries) {
        const source = program.getSourceFile(file);
        const module = source && checker.getSymbolAtLocation(source);
        if (!module) throw new Error(`type-surface: ${file} is not a module of the program.`);
        const found = new Map(checker.getExportsOfModule(module).map(symbol => [symbol.getName(), unalias(symbol)]));
        for (const name of exports ?? found.keys()) {
            const symbol = found.get(name);
            if (!symbol) throw new Error(`type-surface: ${where(file)} exports no \`${name}\`, so nothing below it is read.`);
            if (hidden(symbol)) continue;
            // A dependency's name re-exported is the dependency's to describe.
            if (!isOurs(symbol)) {
                out.add(`${name} (re-exported)`);
                continue;
            }
            if (symbol.flags & S.Value) {
                const type = checker.getTypeOfSymbol(symbol);
                const ctx = { input: false, at: name, stack: [] };
                for (const sig of type.getConstructSignatures()) {
                    const { params, answer } = signature(sig, ctx);
                    out.add(`new ${name}${params}: ${answer}`);
                }
                if (symbol.flags & S.Class) {
                    describe(type, name, { ...ctx, stack: [type] });
                    mention(symbol, false);
                } else {
                    line(name, type, {}, ctx);
                }
            } else if (symbol.flags & S.Type) {
                out.add(`type ${mention(symbol, written)}`);
            }
        }
    }
    out = lines;
    for (let next = queue.shift(); next; next = queue.shift()) declare(next.symbol, next.input);

    // Two types of one name are told apart by their file; a name alone stands.
    const plain = text => text.replace(new RegExp(`${MARK}([^${MARK}]*)${MARK}([^${MARK}]*)${MARK}`, "g"),
        (_whole, name, file) => names.get(name).size > 1 ? `${name}@${file}` : name);
    return { entryPoints: [...entryPoints].map(plain), types: [...lines].map(plain), outside: [...outside].map(plain).sort() };
}

/**
 * The program the surface is read from: the monorepo's source, as
 * `pnpm typecheck` resolves it, so no build is needed.
 *
 * @param {string} root
 * @param {string[]} files
 * @param {{ overlay?: Map<string, string>, before?: ts.Program }} [options]
 * `overlay` stands in for a file's text (the tests edit a source without writing it).
 */
export function sourceProgram(root, files, { overlay, before } = {}) {
    const config = path.join(root, "tsconfig.typecheck.json");
    const { config: json, error } = ts.readConfigFile(config, ts.sys.readFile);
    if (error) throw new Error(ts.flattenDiagnosticMessageText(error.messageText, "\n"));
    const { options } = ts.parseJsonConfigFileContent({ compilerOptions: json.compilerOptions, files: [] }, ts.sys, root);
    const host = ts.createCompilerHost(options, true);
    if (overlay) {
        const { getSourceFile, readFile } = host;
        host.readFile = name => overlay.get(name) ?? readFile(name);
        host.getSourceFile = (name, target, ...rest) => overlay.has(name)
            ? ts.createSourceFile(name, overlay.get(name), target, true)
            : before?.getSourceFile(name) ?? getSourceFile(name, target, ...rest);
    }
    return ts.createProgram({ rootNames: files, options, host, oldProgram: before });
}

/**
 * What each surface starts from. A whole module where the promise in
 * docs/compatibility.md covers it whole; from the server's root, which exports
 * a good deal of its own machinery, the names that promise freezes.
 */
const ENTRIES = {
    sdk: [{ file: "packages/client/src/index.ts" }],
    authoring: [
        { file: "packages/server/src/functions/index.ts" },
        { file: "packages/server/src/schema/index.ts" },
        {
            file: "packages/server/src/index.ts",
            exports: ["createCorabaseBackend", "initializeCorabaseBackend", "loadEnv", "createCustomAuthAdapter", "createEmailService"]
        },
        // An app writes one and hands it to the driver, whose options are not walked.
        { file: "packages/types/src/index.ts", exports: ["ChannelBus"], written: true }
    ]
};

/** The source files every surface starts from, for one program that reads them all. */
export const surfaceFiles = root => Object.values(ENTRIES).flat().map(({ file }) => path.join(root, file));

/**
 * One surface of the monorepo.
 *
 * @param {ts.Program} program from {@link sourceProgram} over {@link surfaceFiles}
 * @param {string} root
 * @param {keyof typeof ENTRIES} name
 */
export function readTypeSurface(program, root, name) {
    const packages = path.join(root, "packages") + path.sep;
    return typeSurface(program, {
        entries: ENTRIES[name].map(entry => ({ ...entry, file: path.join(root, entry.file) })),
        ours: file => file.startsWith(packages) && !file.includes("/node_modules/"),
        where: file => path.relative(packages, file).split(path.sep).join("/").replace("/src/", "/").replace(/\.tsx?$/, ""),
        rename: { CreateCorabaseClientResult: "client" }
    });
}
