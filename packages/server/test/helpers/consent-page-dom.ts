/**
 * The MCP consent page's own script, run for real against a stand-in for the
 * handful of DOM calls it makes.
 */
import vm from "node:vm";

interface FakeElement {
    id: string;
    value: string;
    textContent: string;
    hidden: boolean;
    disabled: boolean;
    required: boolean;
    submitted: number;
    listeners: Record<string, Array<(event: { preventDefault(): void }) => void>>;
    addEventListener(type: string, fn: (event: { preventDefault(): void }) => void): void;
    removeAttribute(name: string): void;
    setAttribute(name: string, value: string): void;
    focus(): void;
    submit(): void;
}

export interface FetchCall {
    url: string;
    headers: Record<string, string>;
    body: Record<string, unknown>;
    init: Record<string, unknown>;
}
export type Responder = (call: FetchCall) => ResponderAnswer | Promise<ResponderAnswer>;
type ResponderAnswer = { status: number; body: unknown } | { status: number; text: string };

export interface ConsentPageOptions {
    /** Answers the question the page asks on load. Nobody is signed in when absent. */
    probe?: Responder;
    /** No answer to that question arrives before this resolves. */
    probeHeld?: Promise<unknown>;
    /** No other answer arrives before this resolves. */
    held?: Promise<unknown>;
    /** Milliseconds the page's clock is ahead. */
    clock?: { ahead: number };
    /** The browser's Web Locks. It has none when absent. */
    locks?: { request(name: string, options: { signal: AbortSignal }, work: () => unknown): Promise<unknown> };
}

/**
 * Mount the page's script against a stand-in DOM built from the page's own
 * ids. `calls` leaves out the question asked on load, which is in `probes`.
 */
export function mountConsentPage(html: string, respond: Responder, storage?: Map<string, string>, options: ConsentPageOptions = {}) {
    const elements = new Map<string, FakeElement>();
    for (const match of html.matchAll(/<[a-z]+\b([^>]*)>/g)) {
        const attrs = match[1];
        const id = /\sid="([^"]+)"/.exec(attrs)?.[1];
        if (!id) continue;
        const value = /\svalue="([^"]*)"/.exec(attrs)?.[1] ?? "";
        const el: FakeElement = {
            id,
            value,
            textContent: "",
            hidden: /\shidden(\s|$|>)/.test(attrs + ">"),
            disabled: false,
            required: /\srequired(\s|$|>)/.test(attrs + ">"),
            submitted: 0,
            listeners: {},
            addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); },
            removeAttribute(name) { if (name === "required") this.required = false; if (name === "hidden") this.hidden = false; },
            setAttribute(name) { if (name === "required") this.required = true; if (name === "hidden") this.hidden = true; },
            focus() {},
            submit() { this.submitted++; }
        };
        elements.set(id, el);
    }

    const calls: FetchCall[] = [];
    const probes: FetchCall[] = [];
    /** Requests the server is working on, not those a test holds back. */
    let answering = 0;
    const fetch = async (url: string, init: { headers?: Record<string, string>; body?: string }) => {
        const call: FetchCall = { url, headers: init.headers ?? {}, body: init.body ? JSON.parse(init.body) : {}, init: { ...init } };
        const probing = call.body.probe === true;
        (probing ? probes : calls).push(call);
        await (probing ? options.probeHeld : options.held);
        answering++;
        const answer = await (async () => probing ? options.probe?.(call) ?? { status: 204, body: null } : respond(call))()
            .finally(() => { answering--; });
        return {
            ok: answer.status >= 200 && answer.status < 300,
            status: answer.status,
            json: async () => {
                if ("text" in answer) throw new SyntaxError(`Unexpected token '<', "${answer.text}" is not valid JSON`);
                if (answer.status === 204) throw new SyntaxError("Unexpected end of JSON input");
                return answer.body;
            }
        };
    };

    const script = /<script nonce="[^"]+">([\s\S]*?)<\/script>/.exec(html)?.[1];
    if (!script) throw new Error("no inline script in the page");
    const document = {
        getElementById(id: string) {
            const el = elements.get(id);
            if (!el) throw new Error(`the script asked for #${id}, which the page does not have`);
            return el;
        }
    };
    const localStorage = storage && {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => { storage.set(key, value); },
        removeItem: (key: string) => { storage.delete(key); }
    };
    const clock = { now: () => Date.now() + (options.clock?.ahead ?? 0) };
    vm.runInNewContext(script, {
        document, fetch, JSON, Promise, Error, setTimeout, clearTimeout, atob, AbortController, Date: clock,
        ...(options.locks && { navigator: { locks: options.locks } }), ...(localStorage && { localStorage })
    });

    const el = (id: string) => {
        const found = elements.get(id);
        if (!found) throw new Error(`the page has no #${id}`);
        return found;
    };
    /** Wait until the page knows whom it can offer. */
    const ready = async () => {
        for (let waited = 0; elements.get("checking")?.hidden === false && waited < 10_000; waited += 5) await new Promise(resolve => setTimeout(resolve, 5));
    };
    return {
        el,
        calls,
        probes,
        ready,
        async submit() {
            await ready();
            let prevented = false;
            for (const fn of el("consent").listeners.submit ?? []) fn({ preventDefault() { prevented = true; } });
            // Until the page has asked nothing for a moment: one answer leads to the next request.
            for (let quiet = 0; quiet < 4; quiet = answering ? 0 : quiet + 1) await new Promise(resolve => setTimeout(resolve, 5));
            return prevented;
        },
        click(id: string) {
            for (const fn of el(id).listeners.click ?? []) fn({ preventDefault() {} });
        }
    };
}
