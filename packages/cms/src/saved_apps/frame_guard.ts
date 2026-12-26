/**
 * What runs in a saved app's document before anything of the app's.
 *
 * The app's code was written by a model that may have read hostile text, so
 * it is treated as hostile. The document's policy stops its requests; this
 * script closes what no policy governs:
 *
 * - WebRTC: its constructors are gone, and so is every way to a window that
 *   still has them. A child frame is one (its script gets fresh globals), so
 *   frames cannot be made, and once the app starts no other script can run.
 * - Connection hints: `<link rel=preconnect>` and `dns-prefetch` name a host
 *   under any policy, so a `<link>` cannot be made either.
 * - `target="_blank"`: WebKit looks up the host of such a link when it is
 *   clicked, though the sandbox refuses the window. No attribute keeps that
 *   value: a named target is refused without a lookup.
 *
 * An element of those kinds is made as an inert one instead, so an app that
 * draws one still runs. Every native function used after the app has started
 * is held here and called with `Reflect.apply`: the app can replace anything
 * it can reach.
 *
 * It does not close navigation: a page can always set its own `location`. The
 * frame's parent refuses the navigation, but Chromium looks up and connects to
 * the host first.
 */

/** The app's document saying it is ours, with the key it was made with and a port. */
export const FRAME_HELD = "corabase/frame-held";

/** On that port: the document is there, or on its way out. */
export const PORT_HERE = 1;
export const PORT_LEAVING = 0;

/** The elements that open a window or name a host outside the policy. */
const DENIED = "link|iframe|frame|object|embed|applet|portal|fencedframe|webview";

/** The guard's code, for a document made with `key`. */
export function frameGuard(key: string): string {
    return String.raw`(() => {
const { apply } = Reflect;
const { defineProperty, getOwnPropertyDescriptor, getOwnPropertyNames } = Object;
const { exec } = RegExp.prototype, { slice } = String.prototype;
const { get: tailOf, set: keepTail } = WeakMap.prototype;
const post = MessagePort.prototype.postMessage, listen = EventTarget.prototype.addEventListener;
// The key is in this script's text: gone before the app can read the document.
document.currentScript.remove();

for (const name of getOwnPropertyNames(window)) {
    if (/^(?:webkit|moz)?RTC|^WebTransport|^XSLTProcessor$/.test(name)) defineProperty(window, name, { value: undefined, writable: false, configurable: false });
}

const NAME = /^(?:[^:]*:)?(?:${DENIED})$/i;
const TAG = /<(?=(?:[^\s<>\/:]*:)?(?:${DENIED})(?:[\s\/>]|$)|!entity|!attlist)/gi;
// A target that is, or may decode to, one that opens a window: "_blank", or a line break with a "<".
const BLANK = /^_blank$|[\t\n\r][^]*<|<[^]*[\t\n\r]/i, TARGET = /^(?:[^:]*:)?target$/i;
const TARGETS = /([\s"'\/])target(?=\s*=\s*(?:"(?:_blank"|[^"]*[&<])|'(?:_blank'|[^']*[&<])|_blank(?:[\s>]|$)|[^\s"'>][^\s>]*[&<]|&))/gi;
const aimed = value => { const text = ${"`${value}`"}; return apply(exec, BLANK, [text]) ? "corabase-blocked" : text; };
const named = name => { const text = ${"`${name}`"}; return apply(exec, NAME, [text]) ? "corabase-blocked" : text; };
// An element comes from markup only where its tag is spelled out there.
const markup = html => {
    let text = html === null ? "" : ${"`${html}`"}, out = "", from = 0, match;
    TAG.lastIndex = TARGETS.lastIndex = 0;
    while ((match = apply(exec, TAG, [text]))) {
        out += apply(slice, text, [from, match.index]) + "&lt;";
        from = match.index + 1;
    }
    text = out + apply(slice, text, [from]);
    out = "";
    from = 0;
    while ((match = apply(exec, TARGETS, [text]))) {
        out += apply(slice, text, [from, match.index]) + match[1] + "data-target";
        from = match.index + 7;
    }
    return out + apply(slice, text, [from]);
};
const method = (type, name, wrap) => {
    const native = type && getOwnPropertyDescriptor(type.prototype, name);
    if (native?.value) defineProperty(type.prototype, name, { ...native, value: wrap(native.value) });
};
const setter = (type, name, clean) => {
    const native = getOwnPropertyDescriptor(type.prototype, name);
    if (native?.set) defineProperty(type.prototype, name, { ...native, set(value) { apply(native.set, this, [clean(value, this)]); } });
};

// The newer ways to parse markup, some in pieces a tag can be split over: no app needs them.
for (const name of getOwnPropertyNames(window)) {
    const type = getOwnPropertyDescriptor(window, name)?.value;
    for (const target of typeof type === "function" ? [type, type.prototype] : []) {
        if (!target) continue;
        for (const member of getOwnPropertyNames(target)) {
            if (/^(?:set|parse|stream|append|prepend|before|after|replace).*HTML/.test(member)) delete target[member];
        }
    }
}

method(Document, "createElementNS", native => function createElementNS(space, name, options) { return apply(native, this, [space, named(name), options]); });
method(DOMImplementation, "createDocument", native => function createDocument(space, name, type) { return apply(native, this, [space, name === null ? name : named(name), type ?? null]); });
method(window.CustomElementRegistry, "define", native => function define(name, type, options) {
    const base = options?.extends;
    return apply(native, this, base === undefined ? [name, type] : [name, type, { extends: named(base) }]);
});
setter(Element, "innerHTML", markup);
setter(Element, "outerHTML", markup);
setter(ShadowRoot, "innerHTML", markup);
method(Element, "insertAdjacentHTML", native => function insertAdjacentHTML(where, html) { return apply(native, this, [where, markup(html)]); });
method(Range, "createContextualFragment", native => function createContextualFragment(html) { return apply(native, this, [markup(html)]); });
method(DOMParser, "parseFromString", native => function parseFromString(html, type) { return apply(native, this, [markup(html), type]); });
method(Document, "execCommand", native => function execCommand(command, ui, value) { return apply(native, this, [command, ui, value === undefined ? value : markup(value)]); });

// Every way to give an attribute its value. The markup above is the other.
const attrName = getOwnPropertyDescriptor(Attr.prototype, "name").get, attrValue = getOwnPropertyDescriptor(Attr.prototype, "value");
const kindOf = getOwnPropertyDescriptor(Node.prototype, "nodeType").get;
const isTarget = node => apply(kindOf, node, []) === 2 && apply(exec, TARGET, [apply(attrName, node, [])]) !== null;
const cleanAttr = (value, node) => value !== null && isTarget(node) ? aimed(value) : value;
for (const type of [HTMLAnchorElement, HTMLAreaElement, HTMLBaseElement]) setter(type, "target", aimed);
for (const name of ["nodeValue", "textContent"]) setter(Node, name, cleanAttr);
setter(Attr, "value", cleanAttr);
method(Element, "setAttribute", native => function setAttribute(name, value) {
    const text = ${"`${name}`"};
    return apply(native, this, [text, apply(exec, TARGET, [text]) ? aimed(value) : value]);
});
method(Element, "setAttributeNS", native => function setAttributeNS(space, name, value) {
    const text = ${"`${name}`"};
    return apply(native, this, [space, text, apply(exec, TARGET, [text]) ? aimed(value) : value]);
});
for (const [type, name] of [[Element, "setAttributeNode"], [Element, "setAttributeNodeNS"], [NamedNodeMap, "setNamedItem"], [NamedNodeMap, "setNamedItemNS"]]) {
    method(type, name, native => ({ [name](attr) {
        if (isTarget(attr)) apply(attrValue.set, attr, [aimed(apply(attrValue.get, attr, []))]);
        return apply(native, this, [attr]);
    } })[name]);
}

const { port1: port, port2 } = new MessageChannel();
const leaving = () => apply(post, port, [${PORT_LEAVING}]);
const watch = () => apply(listen, window, ["pagehide", leaving]);
// Reads nothing of the event: the app may have replaced its getters, and they would be handed the port.
port.onmessage = () => apply(post, port, [${PORT_HERE}]);
watch();

// document.write takes a tag in pieces, so an unfinished one, or an unfinished target, waits for its rest.
// Opening a document drops its window's listeners.
const tails = new WeakMap(), UNFINISHED = /(?:<[^\s<>\/]*|[\s"'\/](?:t|ta|tar|targ|targe|target\s*(?:=\s*(?:"[^"]*|'[^']*|[^\s"'>][^\s>]*)?)?))$/i;
const writeNative = Document.prototype.write;
for (const name of ["write", "writeln"]) method(Document, name, native => ({ [name](...parts) {
    let text = apply(tailOf, tails, [this]) ?? "";
    for (let at = 0; at < parts.length; at++) text += ${"`${parts[at]}`"};
    if (name === "writeln") text += "\n";
    const tail = apply(exec, UNFINISHED, [text]);
    apply(keepTail, tails, [this, tail ? tail[0] : ""]);
    apply(native, this, [markup(tail ? apply(slice, text, [0, tail.index]) : text)]);
    watch();
} })[name]);
method(Document, "close", native => function close() {
    const tail = apply(tailOf, tails, [this]);
    apply(keepTail, tails, [this, ""]);
    if (tail) apply(writeNative, this, [markup(tail)]);
    return apply(native, this, []);
});
method(Document, "open", native => function open(...args) {
    apply(keepTail, tails, [this, ""]);
    const opened = apply(native, this, args);
    watch();
    return opened;
});

// The view runs the app as a script it makes. That script's first statement
// is this: from there on the document runs no other, nor does any it could open.
let sealed = false;
defineProperty(window, "__corabaseSeal", { value: () => {
    if (sealed) return;
    sealed = true;
    for (const element of document.querySelectorAll("${DENIED.replaceAll("|", ",")}")) element.remove();
    const policy = document.createElement("meta");
    policy.httpEquiv = "Content-Security-Policy";
    policy.content = "script-src 'none'";
    document.head.append(policy);
} });
const text = getOwnPropertyDescriptor(Node.prototype, "textContent");
method(Document, "createElement", native => function createElement(name, options) {
    const element = apply(native, this, [named(name), options]);
    if (!sealed && element instanceof HTMLScriptElement) defineProperty(element, "textContent", {
        configurable: true,
        get() { return apply(text.get, this, []); },
        set(code) { apply(text.set, this, ["__corabaseSeal();" + code]); }
    });
    return element;
});

// Last: a document this script did not finish in is not one the host talks to.
parent.postMessage({ method: "${FRAME_HELD}", key: "${key}" }, "*", [port2]);
})();`;
}
