/**
 * EXPERIMENTAL. A saved app in the admin panel, run as Claude runs it: the
 * MCP App view in a frame, with this page as its host.
 *
 * The frame is sandboxed without `allow-same-origin`, so it has an opaque
 * origin: no cookies, no storage of the admin panel's, no reach into this
 * page. Its policy allows no network at all. Every read and write the app
 * makes is a message to this page, which relays it to the admin panel's MCP
 * endpoint as the person signed in, where it runs under their RLS — so stored
 * code someone else wrote can do nothing the viewer could not, and cannot
 * send their session anywhere.
 *
 * Its own policy does not stop it navigating itself, and an address can carry
 * the rows it read. A frame's navigations are its parent's policy to refuse,
 * so the app's document sits one frame down, in a document of ours that
 * allows no frame an address and passes the messages on ({@link hostDocument}).
 * An app that leaves its document is closed, and nothing the frame says
 * afterwards is answered. What no policy governs — WebRTC, connection hints —
 * is taken from the app's document before its code runs (`frame_guard.ts`).
 *
 * One way out stays open: Chromium looks up and connects to the host of a
 * navigation before it refuses it, so an app can put rows in the host names
 * of one burst (200 at most, Chromium's own limit) and is then closed. WebKit
 * refuses first.
 *
 * Nor anything outside the app itself: every call names the app
 * (`client.forApp`), and the server confines that session to the tables the
 * app declared. This page refuses the rest before it is sent: a call to a
 * tool that manages saved apps, or one naming a table the app did not declare.
 */
import React, { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "@corabase/app";
import { Alert, CircularProgress, Typography } from "@corabase/ui";
import { FRAME_HELD, PORT_HERE, frameGuard } from "./frame_guard";
import { isRecord, toolText, type AdminAppsClient, type AdminToolResult } from "./admin_apps_client";

/** The view document's address (`MCP_APP_URI` in `@corabase/server`). */
const VIEW_URI = "ui://corabase/app.html";

/** Its address before the rename to Corabase: asked for when a backend from before it knows only that one. */
const LEGACY_VIEW_URI = "ui://rebase/app.html";

/** No network, no frames, no forms posted anywhere: only the document's own inline code and data. */
const FRAME_POLICY = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; "
    + "font-src data:; media-src data: blob:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'";

/** The host document's: the app's frame may load its own document again, and no address. */
const HOST_POLICY = FRAME_POLICY.replace("frame-src 'none'", "frame-src about:");

/** What the app may do: run its code and submit its own forms. No origin, no popups, no reach above its frame. */
const SANDBOX = "allow-scripts allow-forms";

/** {@link hostDocument}'s word that the app's frame loaded something other than the document it was given. */
const FRAME_LEFT = "corabase/frame-left";

/** Tools an app's code never calls through this page: they manage saved apps, not the app's data. */
const NOT_RELAYED = new Set(["save_app", "delete_app", "list_apps", "open_app"]);

/** The tables open_app says the app reads. */
function tablesOf(opened: AdminToolResult): string[] {
    const content = opened.structuredContent;
    const tables = isRecord(content) && Array.isArray(content.tables) ? content.tables : [];
    return tables.filter((table): table is string => typeof table === "string");
}

/** The view document with the frame's policy at the top of its head, and the guard that runs before the app. */
export function sandboxedViewDocument(html: string, key: string): string {
    // Off once, no later `on` counts: Chromium otherwise looks up the host of every link drawn.
    const top = `<meta http-equiv="Content-Security-Policy" content="${FRAME_POLICY}"><meta http-equiv="x-dns-prefetch-control" content="off">`
        + `<script>${frameGuard(key)}</script>`;
    return /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, match => `${match}${top}`) : `${top}${html}`;
}

/**
 * The document between this page and the app's: the app's in a frame that may
 * load no address, since the frame's parent carries the policy (`frame-src`
 * in {@link HOST_POLICY}), and a relay for the messages of the two sides.
 *
 * It relays for the app's document alone. That document says it is ours with
 * `key`, which the app cannot read, and holds a port that closes with it. A
 * frame loads again when the app sets its hash (WebKit), submits a form
 * (Chromium) or writes its document, so a load is not a departure: the
 * document either says it is ours anew or answers on its port. Until it does
 * its messages wait, and one that never does is not our document: the relay
 * ends there for good and says so. So it does when the frame is refused a host.
 */
export function hostDocument(view: string, key: string): string {
    const srcdoc = view.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
    return `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="${HOST_POLICY}">`
        + "<style>html,body,iframe{display:block;width:100%;height:100%;margin:0;border:0}</style>"
        + `<script>
let port, held = false, announced = false, left = false, timer, waiting = [];
const app = () => document.querySelector("iframe")?.contentWindow;
const relay = (toApp, data) => toApp ? app()?.postMessage(data, "*") : parent.postMessage(data, "*");
const hold = () => {
    clearTimeout(timer);
    held = true;
    for (const [toApp, data] of waiting.splice(0)) relay(toApp, data);
};
/** Our document's word, within this long. */
const expect = time => {
    held = false;
    clearTimeout(timer);
    timer = setTimeout(leave, time);
};
const leave = () => {
    if (left) return;
    left = true;
    clearTimeout(timer);
    parent.postMessage({ jsonrpc: "2.0", method: "${FRAME_LEFT}" }, "*");
};
document.addEventListener("load", event => {
    if (left || !(event.target instanceof HTMLIFrameElement)) return;
    if (announced) {
        announced = false;
        return;
    }
    // One that is there answers, once it is not busy; one that said it was leaving has no port to be asked on.
    port?.postMessage(0);
    expect(port ? 10000 : 1000);
}, true);
// The frame was refused a host. At once, or the app would load itself again and name the next, for ever.
// Not for a blob, which names none: WebKit reports a file the app exports here too.
document.addEventListener("securitypolicyviolation", event => {
    if (/^https?:/i.test(event.blockedURI)) leave();
});
addEventListener("message", event => {
    if (left || !event.source) return;
    const toApp = event.source === parent;
    if (!toApp && event.source !== app()) return;
    if (!toApp && event.data?.method === "${FRAME_HELD}") {
        if (event.data.key !== "${key}" || !event.ports[0]) return;
        port?.close();
        port = event.ports[0];
        const from = port;
        port.onmessage = ({ data }) => {
            if (from !== port || left) return;
            if (data === ${PORT_HERE}) return hold();
            // Its word can come after the next document's load. Before it, that load is still to come, and not its own.
            port = undefined;
            announced = false;
            expect(held ? 10000 : 1000);
        };
        announced = true;
        waiting = [];
        hold();
        return;
    }
    if (held) relay(toApp, event.data);
    else waiting.push([toApp, event.data]);
});
</script></head><body><iframe title="Saved app" sandbox="${SANDBOX}" srcdoc="${srcdoc}"></iframe></body></html>`;
}

/** A key no app can guess. `crypto.randomUUID` needs HTTPS, which a panel on a LAN may not have. */
function frameKey(): string {
    return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, "0")).join("");
}

export function SavedAppFrame({ client: panelClient, appId }: { client: AdminAppsClient; appId: string }) {
    // Every call this frame makes, its own open_app included, is the app's.
    const client = useMemo(() => panelClient.forApp(appId), [panelClient, appId]);
    const { t } = useTranslation();
    const frame = useRef<HTMLIFrameElement>(null);
    /** How often the frame loaded: once is our document. */
    const loads = useRef(0);
    const [document, setDocument] = useState<string>();
    const [opened, setOpened] = useState<AdminToolResult>();
    const [error, setError] = useState<string>();
    /** The frame no longer holds the app's document: it is closed, and its messages go unanswered. */
    const [left, setLeft] = useState(false);
    const [height, setHeight] = useState(640);

    // The view, and the app as open_app answers it.
    useEffect(() => {
        let cancelled = false;
        setError(undefined);
        setLeft(false);
        setDocument(undefined);
        setOpened(undefined);
        loads.current = 0;
        Promise.all([
            client.request("resources/read", { uri: VIEW_URI })
                .catch(() => client.request("resources/read", { uri: LEGACY_VIEW_URI })),
            client.callTool("open_app", { id: appId })
        ]).then(([read, result]) => {
            if (cancelled) return;
            const contents = isRecord(read) && Array.isArray(read.contents) ? read.contents : [];
            const html = contents.find(isRecord)?.text;
            if (typeof html !== "string") throw new Error("This backend serves no app view.");
            if (result.isError) throw new Error(toolText(result) ?? "The app could not be opened.");
            setOpened(result);
            const key = frameKey();
            setDocument(hostDocument(sandboxedViewDocument(html, key), key));
        }).catch((reason: unknown) => {
            if (!cancelled) setError(reason instanceof Error ? reason.message : String(reason));
        });
        return () => {
            cancelled = true;
        };
    }, [client, appId]);

    // The host's half of the MCP Apps protocol, for the one frame.
    useEffect(() => {
        if (!opened || left) return;
        const target = () => frame.current?.contentWindow ?? null;
        const send = (message: Record<string, unknown>) => target()?.postMessage({ jsonrpc: "2.0", ...message }, "*");
        const theme = () => window.document.documentElement.classList.contains("dark") ? "dark" : "light";
        const tables = new Set(tablesOf(opened));

        const receive = (event: MessageEvent) => {
            // Only the frame speaks to this host; its origin is opaque, so the window is the check.
            if (event.source === null || event.source !== target()) return;
            const message: unknown = event.data;
            if (!isRecord(message) || message.jsonrpc !== "2.0" || typeof message.method !== "string") return;
            const id = typeof message.id === "string" || typeof message.id === "number" ? message.id : undefined;
            const params = isRecord(message.params) ? message.params : {};
            const answer = (result: unknown) => id !== undefined && send({ id, result });
            const refuse = (text: string) => id !== undefined && send({ id, error: { code: -32000, message: text } });

            switch (message.method) {
                case FRAME_LEFT:
                    setLeft(true);
                    return;
                case "ui/initialize":
                    answer({
                        protocolVersion: params.protocolVersion,
                        hostInfo: { name: "corabase-admin", version: "0.1.0" },
                        hostCapabilities: {},
                        hostContext: { theme: theme(), displayMode: "inline", availableDisplayModes: ["inline"] }
                    });
                    return;
                case "ui/notifications/initialized":
                    send({ method: "ui/notifications/tool-result", params: opened });
                    return;
                case "tools/call": {
                    const name = typeof params.name === "string" ? params.name : "";
                    const args = isRecord(params.arguments) ? params.arguments : {};
                    if (NOT_RELAYED.has(name)) {
                        refuse(`A saved app cannot call ${name}.`);
                        return;
                    }
                    if ("table" in args && (typeof args.table !== "string" || !tables.has(args.table))) {
                        refuse(`This app reads only the tables it was saved with: ${[...tables].join(", ")}.`);
                        return;
                    }
                    client.callTool(name, args).then(answer, (reason: unknown) => refuse(reason instanceof Error ? reason.message : String(reason)));
                    return;
                }
                case "ui/notifications/size-changed":
                    if (typeof params.height === "number" && params.height > 0) setHeight(Math.ceil(params.height));
                    return;
                case "ui/request-display-mode":
                    answer({ mode: "inline" });
                    return;
                case "ui/update-model-context":
                    // No conversation to tell here.
                    answer({});
                    return;
                default:
                    refuse(`The admin panel does not answer ${message.method}.`);
            }
        };
        window.addEventListener("message", receive);
        return () => window.removeEventListener("message", receive);
    }, [opened, client, left]);

    if (error) return <Alert color="error" size="small">{error}</Alert>;
    if (left) return <Alert color="warning" size="small">{t("saved_app_left")}</Alert>;
    if (!document) {
        return (
            <div className="flex items-center gap-2 p-4">
                <CircularProgress size="small"/>
                <Typography variant="body2" color="secondary">{t("saved_app_opening")}</Typography>
            </div>
        );
    }
    return (
        <iframe
            ref={frame}
            title={t("saved_app")}
            sandbox={SANDBOX}
            srcDoc={document}
            onLoad={() => {
                loads.current += 1;
                if (loads.current > 1) setLeft(true);
            }}
            className="w-full rounded-xl border-0"
            style={{ height }}
        />
    );
}
