import React from "react";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { SnackbarProvider } from "notistack";
import { ApiConfigProvider, AuthControllerContext, setCorabaseEmbedHost, type CorabaseEmbedHost } from "@corabase/app";
import type { AuthController } from "@corabase/cms-types";
import { ReviewQueueButton } from "../src/components/ReviewQueueButton";
import { ReviewQueueView } from "../src/components/ReviewQueueView";
import { formatReviewValue } from "../src/components/StagedChangeDiff";
import type { ReviewConfig, StagedChange } from "../src/config";

const config: ReviewConfig = {
    collections: {
        orders: { mode: "staged-table",
agentRoles: ["agent"] },
        posts: { mode: "state-field",
field: "status",
pendingValue: "draft",
approvedValue: "published",
rejectedValue: "rejected" }
    }
};

const change = (id: string, overrides: Partial<StagedChange> = {}): StagedChange => ({
    id,
    collection_slug: "orders",
    operation: "update",
    target_record_id: "7",
    before_data: { id: 7,
total: 10,
status: "open" },
    proposed_data: { total: 12,
status: "open" },
    status: "pending",
    actor_type: "api_key",
    actor_id: "key-1",
    actor_label: "rk_live_7c2… · outreach-agent",
    reason: "Customer asked for an upgrade",
    reviewed_by: null,
    reviewed_at: null,
    review_note: null,
    created_at: "2026-10-20T10:00:00.000Z",
    ...overrides
});

const IDS = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222", "33333333-3333-4333-8333-333333333333"];

type Call = { url: string; method: string; body: unknown };

/** What the queue reads off a response — jsdom has no `Response`. */
type FakeResponse = Pick<Response, "ok" | "status" | "statusText" | "text">;

function json(body: unknown, status = 200): Promise<FakeResponse> {
    return Promise.resolve({ ok: status < 400,
status,
statusText: status < 400 ? "OK" : "Error",
text: async () => JSON.stringify(body) });
}

describe("ReviewQueueView", () => {
    let calls: Call[];
    let pending: StagedChange[];
    let rows: Record<string, unknown>[];

    beforeEach(() => {
        calls = [];
        pending = [
            change(IDS[0]),
            change(IDS[1], { operation: "insert",
target_record_id: null,
before_data: null,
proposed_data: { total: 5 },
reason: null }),
            change(IDS[2], { operation: "delete",
proposed_data: null,
actor_type: "user",
actor_label: "ana@example.com" })
        ];
        rows = [
            { id: "p1",
title: "First draft",
status: "draft" },
            { id: "p2",
title: "Second draft",
status: "draft" }
        ];
        const fake = jest.fn((input: RequestInfo | URL, init?: RequestInit): Promise<FakeResponse> => {
            const url = String(input);
            const method = init?.method ?? "GET";
            const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
            calls.push({ url,
method,
body });
            if (url.includes("/functions/review/changes?")) {
                const offset = Number(new URL(url).searchParams.get("offset") ?? 0);
                return json({ data: pending.slice(offset, offset + 100),
meta: { total: pending.length,
limit: 100,
offset,
hasMore: offset + 100 < pending.length } });
            }
            const decision = url.match(/\/functions\/review\/changes\/([^/]+)\/(approve|reject)$/);
            if (decision) {
                const decided = pending.find(entry => entry.id === decision[1])!;
                pending = pending.filter(entry => entry.id !== decision[1]);
                return json({ data: { ...decided,
status: decision[2] === "approve" ? "approved" : "rejected" } });
            }
            if (url.endsWith("/functions/review/changes/batch")) {
                const { ids, action } = body as { ids: string[]; action: string };
                const decided = pending.filter(entry => ids.includes(entry.id));
                pending = pending.filter(entry => !ids.includes(entry.id));
                return json({ data: decided.map(entry => ({ ...entry,
status: action === "approve" ? "approved" : "rejected" })) });
            }
            if (url.includes("/data/posts?")) return json({ data: rows.filter(row => row.status === "draft"),
meta: { total: rows.length } });
            const patch = url.match(/\/data\/posts\/([^/]+)$/);
            if (patch && method === "PATCH") {
                rows = rows.map(row => row.id === patch[1] ? { ...row,
...(body as object) } : row);
                return json({ ok: true });
            }
            return json({ error: { message: `unexpected ${method} ${url}` } }, 500);
        });
        // jsdom has no `fetch` (nor `Response`) of its own, and the fake answers
        // only what the queue reads, so it is installed as a property of the
        // global rather than assigned through `fetch`'s own type.
        Object.defineProperty(globalThis, "fetch", { value: fake,
configurable: true,
writable: true });
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    const renderQueue = (slug: string) => render(
        <SnackbarProvider>
            <ApiConfigProvider apiUrl="http://backend.test" getAuthToken={async () => "reviewer-token"}>
                <ReviewQueueView config={config} slug={slug}/>
            </ApiConfigProvider>
        </SnackbarProvider>
    );

    const items = () => screen.queryAllByRole("listitem");

    it("shows each change's operation, proposer, reason and field-by-field diff", async () => {
        renderQueue("orders");
        await waitFor(() => expect(items()).toHaveLength(3));
        const [update, insert, remove] = items();

        expect(within(update).getByText("Update")).toBeTruthy();
        expect(within(update).getByText("rk_live_7c2… · outreach-agent")).toBeTruthy();
        expect(within(update).getByText("Customer asked for an upgrade")).toBeTruthy();
        const total = update.querySelector("[data-field=total]")!;
        expect(total.querySelector("del")?.textContent).toBe("10");
        expect(total.querySelector("ins")?.textContent).toBe("12");
        expect(total.querySelector("del")?.className).toContain("line-through");
        expect(total.querySelector("ins")?.className).toContain("dark:text-emerald-400");
        expect(update.querySelector("[data-field=status]")?.getAttribute("data-kind")).toBe("unchanged");

        expect(within(insert).getByText("Insert")).toBeTruthy();
        expect(within(insert).getByText("No reason given")).toBeTruthy();
        expect(within(remove).getByText("Delete")).toBeTruthy();
        expect(remove.querySelector("[data-field=total] del")?.textContent).toBe("10");
        expect(calls[0].url).toBe("http://backend.test/api/functions/review/changes?collection=orders&status=pending&limit=100");
    });

    it("moves with j and k, approves the focused change with a and rejects with r", async () => {
        renderQueue("orders");
        await waitFor(() => expect(items()).toHaveLength(3));
        const queue = screen.getByTestId("review-queue");

        fireEvent.keyDown(queue, { key: "j" });
        expect(items()[1].getAttribute("aria-current")).toBe("true");
        fireEvent.keyDown(queue, { key: "k" });
        expect(items()[0].getAttribute("aria-current")).toBe("true");

        await act(async () => {
            fireEvent.keyDown(queue, { key: "a" });
        });
        await waitFor(() => expect(items()).toHaveLength(2));
        expect(calls.some(call => call.method === "POST" && call.url.endsWith(`/changes/${IDS[0]}/approve`))).toBe(true);

        await act(async () => {
            fireEvent.keyDown(queue, { key: "r" });
        });
        await waitFor(() => expect(items()).toHaveLength(1));
        expect(calls.some(call => call.url.endsWith(`/changes/${IDS[1]}/reject`))).toBe(true);
    });

    it("selects with Space and decides the selection in one batch", async () => {
        renderQueue("orders");
        await waitFor(() => expect(items()).toHaveLength(3));
        const queue = screen.getByTestId("review-queue");

        fireEvent.keyDown(queue, { key: " " });
        fireEvent.keyDown(queue, { key: "j" });
        fireEvent.keyDown(queue, { key: "j" });
        fireEvent.keyDown(queue, { key: " " });
        expect(screen.getByText("Approve 2")).toBeTruthy();

        await act(async () => {
            fireEvent.click(screen.getByText("Approve 2"));
        });
        await waitFor(() => expect(items()).toHaveLength(1));
        const batch = calls.find(call => call.url.endsWith("/changes/batch"));
        expect(batch?.body).toEqual({ action: "approve",
ids: [IDS[0], IDS[2]] });
        expect(within(items()[0]).getByText("Insert")).toBeTruthy();
    });

    it("does not offer a reviewer the approval of a change they proposed, unless the configuration allows it", async () => {
        pending[2] = { ...pending[2],
actor_id: "ana-uid" };
        // The queue reads one thing of the auth controller: who is signed in.
        const signedIn: AuthController = {
            user: { uid: "ana-uid",
displayName: null,
email: "ana@example.com",
photoURL: null,
providerId: "password",
isAnonymous: false },
            authLoading: false,
            signOut: async () => undefined,
            getAuthToken: async () => "reviewer-token",
            loginSkipped: false,
            extra: undefined,
            setExtra: () => undefined
        };
        const view = (allowSelfApproval: boolean) => (
            <SnackbarProvider>
                <ApiConfigProvider apiUrl="http://backend.test" getAuthToken={async () => "reviewer-token"}>
                    <AuthControllerContext.Provider value={signedIn}>
                        <ReviewQueueView config={{ ...config,
allowSelfApproval }} slug="orders"/>
                    </AuthControllerContext.Provider>
                </ApiConfigProvider>
            </SnackbarProvider>
        );
        const { rerender } = render(view(false));
        await waitFor(() => expect(items()).toHaveLength(3));
        const own = items()[2];
        expect(within(own).getByText("Approve").closest("button")?.disabled).toBe(true);
        expect(within(own).getByText("You proposed this change; another reviewer approves it.")).toBeTruthy();
        expect(within(items()[0]).getByText("Approve").closest("button")?.disabled).toBe(false);

        // Selecting everything and approving leaves the own change out of the batch.
        fireEvent.click(screen.getByLabelText("Select all"));
        await act(async () => {
            fireEvent.click(screen.getByText("Approve 2"));
        });
        await waitFor(() => expect(items()).toHaveLength(1));
        expect(calls.find(call => call.url.endsWith("/changes/batch"))?.body).toEqual({ action: "approve",
ids: [IDS[0], IDS[1]] });

        rerender(view(true));
        await waitFor(() => expect(within(items()[0]).getByText("Approve").closest("button")?.disabled).toBe(false));
    });

    it("flags a change whose row moved on, shows what it holds now, and leaves it out of an approval", async () => {
        pending[0] = { ...pending[0],
conflict: { reason: "changed",
fields: ["total", "status"],
current: { id: 7,
total: 99,
status: "closed" } } };
        pending[1] = { ...pending[1],
hidden_fields: ["margin"] };
        renderQueue("orders");
        await waitFor(() => expect(items()).toHaveLength(3));
        const [moved, hidden] = items();
        expect(within(moved).getByText("This row has changed since the change was proposed.")).toBeTruthy();
        expect(moved.querySelector("[data-field=total]")?.textContent).toContain("Now: 99");
        expect(moved.querySelector("[data-field=status]")?.textContent).toContain("Now: closed");
        expect(within(moved).getByText("Approve").closest("button")?.disabled).toBe(true);
        expect(hidden.querySelector("[data-field=margin]")?.textContent).toContain("You may not read all of this");
        expect(within(hidden).getByText("Approve").closest("button")?.disabled).toBe(true);

        // `a` on a flagged change asks nothing of the server, and a batch leaves it out.
        fireEvent.keyDown(screen.getByTestId("review-queue"), { key: "a" });
        expect(calls.filter(call => call.method === "POST")).toHaveLength(0);
        fireEvent.click(screen.getByLabelText("Select all"));
        await act(async () => {
            fireEvent.click(screen.getByText("Approve 1"));
        });
        await waitFor(() => expect(items()).toHaveLength(2));
        expect(calls.find(call => call.method === "POST")?.url).toContain(`/changes/${IDS[2]}/approve`);
    });

    it("takes the focus when it opens and gets it back after a decision, so the keys keep working", async () => {
        renderQueue("orders");
        await waitFor(() => expect(items()).toHaveLength(3));
        const queue = screen.getByTestId("review-queue");
        expect(document.activeElement).toBe(queue);
        const approve = within(items()[0]).getByText("Approve");
        approve.closest("button")?.focus();
        await act(async () => {
            fireEvent.click(approve);
        });
        await waitFor(() => expect(items()).toHaveLength(2));
        expect(document.activeElement).toBe(queue);
    });

    it("pages through a queue longer than one batch, and steps back when the last page empties", async () => {
        const id = (n: number) => `${String(n).padStart(8, "0")}-1111-4111-8111-111111111111`;
        pending = Array.from({ length: 101 }, (_, n) => change(id(n)));
        renderQueue("orders");
        await waitFor(() => expect(items()).toHaveLength(100));
        expect(screen.getByText("1–100 of 101")).toBeTruthy();
        expect(screen.getByLabelText("Previous page").closest("button")?.disabled).toBe(true);

        fireEvent.click(screen.getByLabelText("Next page"));
        await waitFor(() => expect(items()).toHaveLength(1));
        expect(items()[0].getAttribute("data-change-id")).toBe(id(100));
        expect(screen.getByText("101–101 of 101")).toBeTruthy();

        fireEvent.click(within(items()[0]).getByText("Reject"));
        await waitFor(() => expect(items()).toHaveLength(100));
        // One page is all there is again.
        expect(screen.queryByLabelText("Next page")).toBeNull();
    });

    it("shows a long value in full on request, so nothing is approved unseen", async () => {
        const text = `${"harmless ".repeat(40)}and the part that matters`;
        pending = [change(IDS[0], { proposed_data: { total: text } })];
        renderQueue("orders");
        await waitFor(() => expect(items()).toHaveLength(1));
        const field = items()[0].querySelector("[data-field=total]");
        expect(field?.textContent).not.toContain("the part that matters");
        fireEvent.click(screen.getByText(`Show all ${text.length} characters`));
        expect(field?.textContent).toContain("the part that matters");
        expect(screen.queryByText(/^Show all/)).toBeNull();
    });

    it("leaves keys typed into the note alone", async () => {
        renderQueue("orders");
        await waitFor(() => expect(items()).toHaveLength(3));
        const note = screen.getByPlaceholderText("Note for the proposer (optional)");
        fireEvent.keyDown(note, { key: "a" });
        expect(calls.filter(call => call.method === "POST")).toHaveLength(0);
    });

    it("approves a state-field row by setting its state to the approved value", async () => {
        renderQueue("posts");
        await waitFor(() => expect(items()).toHaveLength(2));
        expect(screen.getByText("Rows waiting in “draft”")).toBeTruthy();

        await act(async () => {
            fireEvent.click(within(items()[0]).getByText("Approve"));
        });
        await waitFor(() => expect(items()).toHaveLength(1));
        expect(calls.find(call => call.method === "PATCH")).toEqual({
            url: "http://backend.test/api/data/posts/p1",
            method: "PATCH",
            body: { status: "published" }
        });

        await act(async () => {
            fireEvent.keyDown(screen.getByTestId("review-queue"), { key: "r" });
        });
        await waitFor(() => expect(items()).toHaveLength(0));
        expect(calls.filter(call => call.method === "PATCH").at(-1)?.body).toEqual({ status: "rejected" });
        expect(screen.getByText("Nothing is waiting for review.")).toBeTruthy();
    });

    describe("inside an assistant's app", () => {
        const PANEL = "https://shop.test/admin/c/orders";
        let tools: { name: string; args: Record<string, unknown> }[];
        let opened: string[];

        /** The host of an MCP App view: tools and links in place of a network. */
        const embed = (overrides: Partial<CorabaseEmbedHost> = {}) => {
            // Only what the queue reads of the host.
            const host: Partial<CorabaseEmbedHost> = {
                callTool: async (name, args) => {
                    tools.push({ name,
args });
                    const offset = typeof args.offset === "number" ? args.offset : 0;
                    const limit = typeof args.limit === "number" ? args.limit : 20;
                    return { data: pending.slice(offset, offset + limit),
meta: { total: pending.length,
limit,
offset,
hasMore: offset + limit < pending.length },
panel_url: PANEL };
                },
                openLink: async url => {
                    opened.push(url);
                },
                ...overrides
            };
            act(() => setCorabaseEmbedHost(host as CorabaseEmbedHost));
        };

        beforeEach(() => {
            tools = [];
            opened = [];
        });
        afterEach(() => act(() => setCorabaseEmbedHost(undefined)));

        it("shows the queue through the server's tool, with nothing to decide it with", async () => {
            embed();
            renderQueue("orders");
            await waitFor(() => expect(items()).toHaveLength(3));

            expect(tools).toEqual([{ name: "list_review_queue",
args: { table: "orders",
limit: 100 } }]);
            expect(calls).toEqual([]);
            expect(within(items()[0]).getByText("Customer asked for an upgrade")).toBeTruthy();
            expect(screen.queryAllByRole("checkbox")).toEqual([]);
            expect(screen.queryAllByRole("textbox")).toEqual([]);
            expect(screen.getAllByRole("button").map(button => button.textContent)).toEqual(["Reload", "Open the admin panel"]);

            // The keys that decide do nothing; the ones that move still do.
            const list = screen.getByTestId("review-queue");
            for (const key of ["a", "r", " "]) fireEvent.keyDown(list, { key });
            fireEvent.keyDown(list, { key: "j" });
            expect(items()[1].getAttribute("aria-current")).toBe("true");
            expect(calls).toEqual([]);
            expect(tools).toHaveLength(1);
        });

        it("opens the panel through the host, and shows the address when the host does not", async () => {
            embed();
            const { unmount } = renderQueue("orders");
            fireEvent.click(await screen.findByRole("button", { name: "Open the admin panel" }));
            expect(opened).toEqual([PANEL]);
            unmount();

            embed({ openLink: () => Promise.reject(new Error("refused")) });
            renderQueue("orders");
            fireEvent.click(await screen.findByRole("button", { name: "Open the admin panel" }));
            expect(await screen.findByText(PANEL)).toBeTruthy();
        });

        it("reads a state-field queue through the view's data, and only shows it", async () => {
            const read = jest.fn(async (_props: unknown) => rows);
            const driver: Partial<CorabaseEmbedHost["dataDriver"]> = { fetchCollection: read as CorabaseEmbedHost["dataDriver"]["fetchCollection"],
count: async () => 2 };
            embed({ dataDriver: driver as CorabaseEmbedHost["dataDriver"] });
            renderQueue("posts");
            await waitFor(() => expect(items()).toHaveLength(2));
            expect(read).toHaveBeenCalledWith({ path: "posts",
filter: { status: ["==", "draft"] },
limit: 100 });
            expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();
            expect(calls).toEqual([]);
        });

        it("offers no button where the server has no queue to read", async () => {
            const button = () => screen.queryByTestId("review-queue-button");
            const view = <SnackbarProvider><ReviewQueueButton config={config} slug="orders"/></SnackbarProvider>;
            const refused = jest.fn(() => Promise.reject(new Error("Unknown tool: list_review_queue")));
            embed({ callTool: refused });
            const { unmount } = render(view);
            await waitFor(() => expect(refused).toHaveBeenCalled());
            expect(button()).toBeNull();
            unmount();

            embed();
            render(view);
            await waitFor(() => expect(button()?.textContent).toBe("Review queue (3)"));
        });
    });
});

describe("formatReviewValue", () => {
    it("reads the data API's wire encoding as the value it stands for", () => {
        const date = "2026-10-20T10:00:00.000Z";
        expect(formatReviewValue({ __type: "date",
value: date })).toBe(new Date(date).toLocaleString());
        expect(formatReviewValue({ __type: "relation",
id: "42",
path: "authors" })).toBe("42");
        expect(formatReviewValue({ a: 1 })).toBe("{\"a\":1}");
        expect(formatReviewValue("")).toBeUndefined();
        expect(formatReviewValue(date, "de")).toBe(new Date(date).toLocaleString("de"));
        expect(formatReviewValue("2026-10-20")).toBe("2026-10-20");
        expect(formatReviewValue([2, 3])).toBe("2, 3");
        expect(formatReviewValue([])).toBeUndefined();
    });
});
