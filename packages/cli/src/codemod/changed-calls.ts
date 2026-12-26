/**
 * The calls 0.44 answers differently under the name they had: `cora upgrade`
 * cannot rewrite them, and a compiler passes over most, since a password is an
 * optional argument. Listed for the project, with what each now needs.
 *
 * A client reaches a call through too many hands to be told by its type
 * (nothing is installed when this runs), so a call is told by its name on a
 * value of the name it always has: `….auth.changeEmail()`, or on a variable set
 * to one. A call the project declares itself is another function, and is not
 * listed.
 */
import type { ts as TS } from "ts-morph";
import { eachNode, lineOf, projectProgram } from "./project-program";
import type { NameLeftover } from "./removed-names";
import type { TsMorph } from "./row-names";

interface Demand {
    /** What the value it is called on is named. */
    on: RegExp;
    /** The argument that carries the options, and the options any one of which answers the demand. */
    at: number;
    takes: readonly string[];
    /** What a call without one is refused for, unless somebody signed in a moment ago. */
    section: number;
}

const AUTH = /^auth(?:Controller)?$/i;
const ASKS_FOR_PASSWORD: Readonly<Record<string, Demand>> = {
    changeEmail: { on: AUTH, at: 1, takes: ["password"], section: 201 },
    enroll: { on: /^mfa$/, at: 0, takes: ["password"], section: 202 },
    linkProvider: { on: AUTH, at: 2, takes: ["password", "linkProof"], section: 202 },
    createKey: { on: /^personalKeys$/, at: 1, takes: ["password"], section: 203 },
    approveDeviceLogin: { on: AUTH, at: 1, takes: ["password"], section: 203 }
};

/** The calls of `files` (path → text) that 0.44 answers differently, by file. */
export function findChangedCalls(files: ReadonlyMap<string, string>, tsm: TsMorph): Map<string, NameLeftover[]> {
    const names = [...Object.keys(ASKS_FOR_PASSWORD), "linkAnonymous"];
    const found = new Map<string, NameLeftover[]>();
    if (![...files.values()].some(text => names.some(name => text.includes(name)))) return found;
    const { ts, checker, file: fileOf } = projectProgram(files, tsm);
    for (const name of files.keys()) {
        const file = fileOf(name);
        if (!file) continue;
        const left: NameLeftover[] = [];
        eachNode(ts, file, node => {
            const message = ts.isCallExpression(node) ? changedCall(ts, checker, node) : undefined;
            if (message) left.push({ line: lineOf(node), message });
        });
        if (left.length > 0) found.set(name, left);
    }
    return found;
}

function changedCall(ts: typeof TS, checker: TS.TypeChecker, call: TS.CallExpression): string | undefined {
    const callee = calleeOf(ts, checker, call.expression);
    if (!callee) return undefined;
    if (callee.name === "linkAnonymous") {
        if (!callee.on.some(name => AUTH.test(name)) || isDiscarded(ts, call) || call.getSourceFile().text.includes("confirmationRequired")) return undefined;
        return "`linkAnonymous()` with `requireEmailVerification` mails a link and answers `user: null`: check `confirmationRequired` before you read `user` (upgrade guide, section 204).";
    }
    if (!Object.hasOwn(ASKS_FOR_PASSWORD, callee.name)) return undefined;
    const { on, at, takes, section } = ASKS_FOR_PASSWORD[callee.name];
    if (!callee.on.some(value => on.test(value)) || !lacks(ts, call.arguments, at, takes)) return undefined;
    return `\`${callee.name}()\` asks for the account's current password: pass ${takes.map(key => `\`${key}\``).join(" or ")} in its options, or it can answer 403 REAUTHENTICATION_REQUIRED (upgrade guide, section ${section}).`;
}

/** The name called, and the names of the value it is called on or was unpacked from. */
function calleeOf(ts: typeof TS, checker: TS.TypeChecker, expression: TS.Expression): { name: string; on: string[] } | undefined {
    const key = keyOf(ts, expression);
    if (key && (ts.isPropertyAccessExpression(expression) || ts.isElementAccessExpression(expression))) {
        const declared = checker.getSymbolAtLocation(key)?.declarations;
        return declared?.length ? undefined : { name: key.text, on: namesOf(ts, checker, expression.expression) };
    }
    if (!ts.isIdentifier(expression)) return undefined;
    // `const { changeEmail } = useAuthController();`
    const element = checker.getSymbolAtLocation(expression)?.valueDeclaration;
    if (!element || !ts.isBindingElement(element) || !ts.isVariableDeclaration(element.parent.parent)) return undefined;
    const { initializer } = element.parent.parent;
    const read = element.propertyName ?? element.name;
    return initializer && ts.isIdentifier(read) ? { name: read.text, on: namesOf(ts, checker, initializer) } : undefined;
}

/** What `client.auth` and `client["auth"]` read. */
function keyOf(ts: typeof TS, expression: TS.Expression): TS.MemberName | TS.StringLiteralLike | undefined {
    if (ts.isPropertyAccessExpression(expression)) return expression.name;
    return ts.isElementAccessExpression(expression) && ts.isStringLiteralLike(expression.argumentExpression) ? expression.argumentExpression : undefined;
}

/**
 * `client.auth!` is `auth`, `useAuthController()` what it answers,
 * `AuthController`, and a variable its own name and what it was set to.
 */
function namesOf(ts: typeof TS, checker: TS.TypeChecker, expression: TS.Expression, seen: readonly TS.Node[] = []): string[] {
    if (ts.isParenthesizedExpression(expression) || ts.isNonNullExpression(expression) || ts.isAsExpression(expression)) return namesOf(ts, checker, expression.expression, seen);
    const key = keyOf(ts, expression);
    if (key) return [key.text];
    if (ts.isCallExpression(expression)) return namesOf(ts, checker, expression.expression, seen).map(name => name.replace(/^use(?:Corabase)?/, ""));
    if (!ts.isIdentifier(expression)) return [];
    const variable = checker.getSymbolAtLocation(expression)?.valueDeclaration;
    if (!variable || seen.includes(variable)) return [expression.text];
    if (ts.isBindingElement(variable) && variable.propertyName && ts.isIdentifier(variable.propertyName)) return [expression.text, variable.propertyName.text];
    if (!ts.isVariableDeclaration(variable) || !variable.initializer) return [expression.text];
    return [expression.text, ...namesOf(ts, checker, variable.initializer, [...seen, variable])];
}

/** Whether the options at `at` are missing, or are written out there without any of `takes`. What cannot be read is taken to have it. */
function lacks(ts: typeof TS, given: readonly TS.Expression[], at: number, takes: readonly string[]): boolean {
    if (given.slice(0, at + 1).some(argument => ts.isSpreadElement(argument))) return false;
    if (given.length <= at) return true;
    const options = given[at];
    return ts.isObjectLiteralExpression(options) && options.properties.every(property =>
        !ts.isSpreadAssignment(property) && !(property.name && (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) && takes.includes(property.name.text)));
}

/** Whether nothing reads what the call answers: `await auth.linkAnonymous(…);`. */
function isDiscarded(ts: typeof TS, call: TS.CallExpression): boolean {
    let node: TS.Node = call;
    while (ts.isAwaitExpression(node.parent) || ts.isParenthesizedExpression(node.parent) || ts.isVoidExpression(node.parent)) node = node.parent;
    return ts.isExpressionStatement(node.parent);
}
