import React, { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import {
    Alert,
    Button,
    cardSelectedMixin,
    Checkbox,
    ChevronLeftIcon,
    ChevronRightIcon,
    Chip,
    CircularProgress,
    cls,
    IconButton,
    iconSize,
    surfaceHoverMixin,
    TextField,
    Tooltip,
    Typography
} from "@corabase/ui";
import { AuthControllerContext, useSnackbarController } from "@corabase/app";
import type { ReviewConfig, StagedChange, StagedChangeConflict, StagedChangeOperation, StagedTableReview, StateFieldReview } from "../config/types";
import { useReviewApi, type ReviewApi, type ReviewQueueAnswer, type ReviewRow } from "../hooks/useReviewApi";
import { useReviewTranslation, type ReviewTranslationKey } from "../i18n";
import { fieldRowMixin, formatReviewValue, StagedChangeDiff } from "./StagedChangeDiff";

/** How many entries the queue shows at a time: as many as one batch may decide. */
const PAGE_SIZE = 100;

/** Which entries of a queue are shown, when it holds more than a page. */
export interface ReviewQueuePage {
    offset: number;
    total: number;
    onOffsetChange: (offset: number) => void;
}

/** One entry of the queue, whatever the review mode. */
export interface ReviewQueueItem {
    id: string;
    /** The badges and title line. */
    header: React.ReactNode;
    /** What the reviewer judges: the diff, or the row. */
    body: React.ReactNode;
    /**
     * Why this reviewer may not approve the entry, in words, when they may
     * not: they proposed it, its row has moved on, or it sets a value they
     * may not read. The server refuses the same approvals. It can still be
     * rejected.
     */
    blocked?: string;
}

const OPERATION_COLORS: Record<StagedChangeOperation, "emerald" | "yellow" | "red"> = {
    insert: "emerald",
    update: "yellow",
    delete: "red"
};

const OPERATION_LABELS: Record<StagedChangeOperation, ReviewTranslationKey> = {
    insert: "review_op_insert",
    update: "review_op_update",
    delete: "review_op_delete"
};

/** Whether a key press is typing into a field rather than a command to the queue. */
function isTyping(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    return target.isContentEditable || target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT";
}

/**
 * The list a reviewer works through, with the keyboard or the pointer.
 *
 * `j` / `k` (or the arrows) move, `a` approves and `r` rejects — the selection
 * when there is one, the focused entry otherwise — and Space adds the focused
 * entry to the selection. The keys are handled on the list itself, so they
 * only act while focus is in it, and each one it acts on is claimed with
 * `preventDefault()`.
 */
export function ReviewQueueList({
    items,
    loading,
    error,
    onDecide,
    onReload,
    allowReject,
    page,
    readOnly
}: {
    items: ReviewQueueItem[];
    loading: boolean;
    error?: string;
    onDecide: (action: "approve" | "reject", ids: string[], note?: string) => Promise<void>;
    onReload: () => void;
    allowReject: boolean;
    page?: ReviewQueuePage;
    /** The queue is shown, not decided: what stands above the list in place of the controls. */
    readOnly?: React.ReactNode;
}) {
    const { t } = useReviewTranslation();
    const deciding = readOnly === undefined;
    const [active, setActive] = useState(0);
    const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
    const [busy, setBusy] = useState(false);
    const [note, setNote] = useState("");
    const entries = useRef(new Map<string, HTMLElement>());
    const queue = useRef<HTMLDivElement>(null);

    // The keys work on the list, so it takes the focus when it opens and gets
    // it back after a decision, which removes the button that had it. A field
    // someone is typing in keeps its own.
    const takeFocus = useCallback(() => {
        if (!isTyping(document.activeElement)) queue.current?.focus({ preventScroll: true });
    }, []);
    const hasItems = items.length > 0;
    useEffect(() => {
        if (hasItems) takeFocus();
    }, [hasItems, takeFocus]);

    // Keep the focus and the selection on entries that still exist.
    useEffect(() => {
        setActive(index => Math.min(index, Math.max(items.length - 1, 0)));
        setSelected(current => {
            const ids = new Set(items.map(item => item.id));
            const kept = [...current].filter(id => ids.has(id));
            return kept.length === current.size ? current : new Set(kept);
        });
    }, [items]);

    // Another page starts at its first entry.
    const pageOffset = page?.offset ?? 0;
    useEffect(() => setActive(0), [pageOffset]);

    useEffect(() => {
        const id = items[active]?.id;
        const element = id ? entries.current.get(id) : undefined;
        if (element && typeof element.scrollIntoView === "function") element.scrollIntoView({ block: "nearest" });
    }, [active, items]);

    const toggle = useCallback((id: string) => {
        setSelected(current => {
            const next = new Set(current);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });
    }, []);

    const decide = useCallback(async (action: "approve" | "reject", requested: string[]) => {
        // Entries this reviewer may not approve are left out of an approval,
        // and stay in the queue for someone else.
        const blocked = new Set(items.filter(item => item.blocked !== undefined).map(item => item.id));
        const ids = action === "approve" ? requested.filter(id => !blocked.has(id)) : requested;
        if (ids.length === 0 || busy) return;
        if (action === "reject" && !allowReject) return;
        setBusy(true);
        try {
            await onDecide(action, ids, note.trim() || undefined);
            setSelected(new Set());
            setNote("");
        } finally {
            setBusy(false);
            takeFocus();
        }
    }, [allowReject, busy, items, note, onDecide, takeFocus]);

    const targets = useCallback((): string[] => {
        if (selected.size > 0) return items.filter(item => selected.has(item.id)).map(item => item.id);
        const focused = items[active];
        return focused ? [focused.id] : [];
    }, [active, items, selected]);

    const onKeyDown = useCallback((event: React.KeyboardEvent<HTMLDivElement>) => {
        if (event.defaultPrevented || event.nativeEvent.isComposing || isTyping(event.target)) return;
        if (event.metaKey || event.ctrlKey || event.altKey) return;
        const focused = items[active];
        switch (event.key) {
            case "j":
            case "ArrowDown":
                event.preventDefault();
                setActive(index => Math.min(index + 1, items.length - 1));
                return;
            case "k":
            case "ArrowUp":
                event.preventDefault();
                setActive(index => Math.max(index - 1, 0));
                return;
            default:
        }
        if (!deciding) return;
        switch (event.key) {
            case " ":
                if (!focused) return;
                event.preventDefault();
                toggle(focused.id);
                return;
            case "a":
                event.preventDefault();
                void decide("approve", targets());
                return;
            case "r":
                if (!allowReject) return;
                event.preventDefault();
                void decide("reject", targets());
                return;
            default:
        }
    }, [active, allowReject, decide, deciding, items, targets, toggle]);

    const approvable = items.filter(item => selected.has(item.id) && item.blocked === undefined).length;
    const allSelected = items.length > 0 && selected.size === items.length;

    return (
        // The active entry carries the focus ring, so the list draws none of its own.
        <div className="flex flex-col h-full min-h-0 outline-none focus-visible:outline-none focus-visible:ring-0" ref={queue} tabIndex={0} onKeyDown={onKeyDown}
             aria-label={t("review_queue")} data-testid="review-queue">
            <div className="flex items-center gap-2 px-4 py-2">
                {deciding && <Checkbox
                    size="small"
                    checked={allSelected}
                    indeterminate={selected.size > 0 && !allSelected}
                    disabled={items.length === 0}
                    aria-label={t("review_select_all")}
                    onCheckedChange={checked => setSelected(checked ? new Set(items.map(item => item.id)) : new Set())}/>}
                <Typography variant="caption" color="secondary" className="flex-grow truncate">
                    {t(deciding ? "review_keyboard_hint" : "review_keyboard_hint_read_only")}
                </Typography>
                <Button size="small" variant="text" color="neutral" onClick={onReload} disabled={loading || busy}>
                    {t("review_reload")}
                </Button>
            </div>

            {readOnly && <div className="px-4 pb-2">{readOnly}</div>}

            <div className="flex-grow overflow-auto px-4 pt-1 pb-4 flex flex-col gap-2" role="list">
                {loading && items.length === 0 && (
                    <div className="flex items-center gap-2 py-8 justify-center">
                        <CircularProgress size="small"/>
                        <Typography variant="body2" color="secondary">{t("review_queue_loading")}</Typography>
                    </div>
                )}
                {error && <Typography variant="body2" color="error" className="py-4">{error}</Typography>}
                {!loading && !error && items.length === 0 && (
                    <Typography variant="body2" color="secondary" className="py-8 text-center">{t("review_queue_empty")}</Typography>
                )}
                {items.map((item, index) => {
                    const isActive = index === active;
                    const isSelected = selected.has(item.id);
                    return (
                        <div
                            key={item.id}
                            role="listitem"
                            aria-current={isActive ? "true" : undefined}
                            data-change-id={item.id}
                            ref={element => {
                                if (element) entries.current.set(item.id, element);
                                else entries.current.delete(item.id);
                            }}
                            onClick={() => setActive(index)}
                            className={cls(
                                "rounded-lg p-3 flex gap-3 scroll-my-1",
                                isActive ? cardSelectedMixin : surfaceHoverMixin
                            )}>
                            {deciding && <div className="pt-0.5">
                                <Checkbox size="small" checked={isSelected} aria-label={t("review_select_change")}
                                          onCheckedChange={() => toggle(item.id)}/>
                            </div>}
                            <div className="flex-grow min-w-0 flex flex-col gap-2">
                                {item.header}
                                {item.body}
                                {deciding && <div className="flex flex-wrap items-center gap-2">
                                    <Button size="small" variant="outlined" color="neutral" disabled={busy || item.blocked !== undefined}
                                            onClick={() => void decide("approve", [item.id])}>
                                        {t("review_approve")}
                                    </Button>
                                    {allowReject && (
                                        <Button size="small" variant="text" color="neutral" disabled={busy}
                                                onClick={() => void decide("reject", [item.id])}>
                                            {t("review_reject")}
                                        </Button>
                                    )}
                                    {item.blocked !== undefined && (
                                        <Typography variant="caption" color="secondary">{item.blocked}</Typography>
                                    )}
                                </div>}
                            </div>
                        </div>
                    );
                })}
            </div>

            {(deciding || (page && page.total > PAGE_SIZE)) && <div className="flex flex-col gap-2 px-4 py-3 bg-surface-card">
                {page && page.total > PAGE_SIZE && (
                    <div className="flex items-center justify-end gap-1">
                        <Typography variant="caption" color="secondary" className="flex-grow">
                            {t("review_page_range", { from: Math.min(page.offset + 1, page.total),
to: Math.min(page.offset + PAGE_SIZE, page.total),
total: page.total })}
                        </Typography>
                        <IconButton size="small" aria-label={t("review_previous_page")} disabled={loading || busy || page.offset === 0}
                                    onClick={() => page.onOffsetChange(Math.max(page.offset - PAGE_SIZE, 0))}>
                            <ChevronLeftIcon size={iconSize.small}/>
                        </IconButton>
                        <IconButton size="small" aria-label={t("review_next_page")} disabled={loading || busy || page.offset + PAGE_SIZE >= page.total}
                                    onClick={() => page.onOffsetChange(page.offset + PAGE_SIZE)}>
                            <ChevronRightIcon size={iconSize.small}/>
                        </IconButton>
                    </div>
                )}
                {deciding && <TextField size="small" value={note} onChange={event => setNote(event.target.value)}
                           placeholder={t("review_note_placeholder")}/>}
                {selected.size > 0 && (
                    <div className="flex gap-2 justify-end">
                        {allowReject && (
                            <Button variant="outlined" color="neutral" disabled={busy}
                                    onClick={() => void decide("reject", targets())}>
                                {t("review_reject_selected", { count: selected.size })}
                            </Button>
                        )}
                        <Button color="primary" disabled={busy || approvable === 0} onClick={() => void decide("approve", targets())}>
                            {t("review_approve_selected", { count: approvable })}
                        </Button>
                    </div>
                )}
            </div>}
        </div>
    );
}

/**
 * Said above a queue that is only shown: where its changes are decided, with
 * a way there. An address the person's browser was not sent to is shown, to
 * copy.
 */
function ReadOnlyNotice({ api, panelUrl }: { api: ReviewApi; panelUrl?: string }) {
    const { t } = useReviewTranslation();
    const [unopened, setUnopened] = useState(false);
    const { openLink } = api;
    return (
        <Alert color="info" size="small" role={null} action={panelUrl && openLink && !unopened ? (
            <Button size="small" variant="text" color="neutral" onClick={() => {
                openLink(panelUrl).catch(() => setUnopened(true));
            }}>
                {t("review_open_panel")}
            </Button>
        ) : undefined}>
            {t("review_read_only")}
            {panelUrl && (!openLink || unopened) && <span className="block break-all select-all">{panelUrl}</span>}
        </Alert>
    );
}

/** The badges and lines that say what a staged change is and who proposed it. */
export function StagedChangeHeader({ change }: { change: StagedChange }) {
    const { t, language } = useReviewTranslation();
    const created = new Date(change.created_at);
    const when = Number.isNaN(created.getTime()) ? change.created_at : created.toLocaleString(language);
    return (
        <div className="flex flex-col gap-1 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
                <Chip size="small" colorScheme={OPERATION_COLORS[change.operation]}>
                    {t(OPERATION_LABELS[change.operation])}
                </Chip>
                <Typography variant="body2" className="font-medium truncate">
                    {change.target_record_id ? t("review_row", { id: change.target_record_id }) : t("review_new_row")}
                </Typography>
                <Tooltip title={change.actor_id ?? undefined} className="flex min-w-0">
                    <Chip size="small">{change.actor_label || change.actor_id || t("review_actor_unknown")}</Chip>
                </Tooltip>
                <Typography variant="caption" color="secondary">{t("review_proposed_at", { date: when })}</Typography>
            </div>
            <Typography variant="body2" color={change.reason ? "primary" : "secondary"} className={change.reason ? "" : "italic"}>
                {change.reason ?? t("review_no_reason")}
            </Typography>
        </div>
    );
}

const CONFLICT_TEXT: Record<StagedChangeConflict["reason"], ReviewTranslationKey> = {
    changed: "review_conflict_changed",
    missing: "review_conflict_missing",
    unseen: "review_conflict_unseen"
};

/** What a reviewer judges: a warning when the row moved on, then the change field by field. */
function StagedChangeBody({ change }: { change: StagedChange }) {
    const { t } = useReviewTranslation();
    return (
        <div className="flex flex-col gap-2">
            {change.conflict && (
                <Alert color="warning" size="small" role={null}>{t(CONFLICT_TEXT[change.conflict.reason])}</Alert>
            )}
            <StagedChangeDiff change={change}/>
        </div>
    );
}

/** Answer a decision with a toast either way, and reload what it changed. */
function useDecision(reload: () => Promise<void>) {
    const { t } = useReviewTranslation();
    const snackbar = useSnackbarController();
    return useCallback(async (action: "approve" | "reject", run: () => Promise<number>) => {
        try {
            const count = await run();
            snackbar.open({ type: "success",
message: t(action === "approve" ? "review_approved_toast" : "review_rejected_toast", { count }) });
        } catch (error) {
            snackbar.open({ type: "error",
message: t("review_decide_error", { message: error instanceof Error ? error.message : String(error) }) });
        } finally {
            await reload();
        }
    }, [reload, snackbar, t]);
}

/** Load something on open and on demand, keeping the last answer while reloading. */
function useLoader<T>(load: () => Promise<T>, empty: T) {
    const [value, setValue] = useState<T>(empty);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | undefined>();
    const { t } = useReviewTranslation();
    const reload = useCallback(async () => {
        setLoading(true);
        try {
            setValue(await load());
            setError(undefined);
        } catch (failure) {
            setError(t("review_queue_error", { message: failure instanceof Error ? failure.message : String(failure) }));
        } finally {
            setLoading(false);
        }
    }, [load, t]);
    useEffect(() => {
        void reload();
    }, [reload]);
    return { value,
loading,
error,
reload };
}

/**
 * Where a queue is being read from. Deciding the last entries of the last page
 * leaves the page empty, so it steps back to the last one that has any.
 */
function useQueuePage(total: number | undefined): [number, (offset: number) => void] {
    const [offset, setOffset] = useState(0);
    useEffect(() => {
        if (total !== undefined && offset > 0 && offset >= total) setOffset(Math.max(Math.ceil(total / PAGE_SIZE) - 1, 0) * PAGE_SIZE);
    }, [offset, total]);
    return [offset, setOffset];
}

function StagedChangesQueue({ api, slug, allowSelfApproval, onCountChange }: {
    api: ReviewApi;
    slug: string;
    review: StagedTableReview;
    allowSelfApproval: boolean;
    onCountChange?: (count: number) => void;
}) {
    // The signed-in reviewer, whose own proposals they may not approve.
    const signedIn: unknown = useContext(AuthControllerContext)?.user?.uid;
    const uid = typeof signedIn === "string" ? signedIn : undefined;
    const [total, setTotal] = useState<number | undefined>();
    const [offset, setOffset] = useQueuePage(total);
    const load = useCallback(() => api.listChanges({ collection: slug,
status: "pending",
limit: PAGE_SIZE,
offset }), [api, offset, slug]);
    const { value, loading, error, reload } = useLoader<ReviewQueueAnswer>(load, { data: [],
meta: { total: 0,
limit: 0,
offset: 0,
hasMore: false } });
    useEffect(() => {
        if (loading) return;
        setTotal(value.meta.total);
        onCountChange?.(value.meta.total);
    }, [loading, onCountChange, value.meta.total]);
    const { t } = useReviewTranslation();
    const settle = useDecision(reload);
    const items = useMemo(() => value.data.map((change): ReviewQueueItem => {
        const own = !allowSelfApproval && uid !== undefined && change.actor_id === uid;
        const blocked = own ? "review_own_change"
            : change.conflict ? "review_blocked_conflict"
                : change.hidden_fields ? "review_blocked_hidden"
                    : undefined;
        return {
            id: change.id,
            header: <StagedChangeHeader change={change}/>,
            body: <StagedChangeBody change={change}/>,
            ...(blocked ? { blocked: t(blocked) } : {})
        };
    }), [allowSelfApproval, t, uid, value.data]);
    const onDecide = useCallback((action: "approve" | "reject", ids: string[], note?: string) =>
        settle(action, async () => (await api.decide(action, ids, note)).length), [api, settle]);
    return <ReviewQueueList items={items} loading={loading} error={error} onDecide={onDecide} onReload={() => void reload()} allowReject
                            page={{ offset, total: value.meta.total, onOffsetChange: setOffset }}
                            readOnly={api.readOnly ? <ReadOnlyNotice api={api} panelUrl={value.panelUrl}/> : undefined}/>;
}

/** The fields of a row worth showing a reviewer: everything but its id and its state. */
function RowFields({ row, review }: { row: ReviewRow; review: StateFieldReview }) {
    const { language } = useReviewTranslation();
    const entries = Object.entries(row).filter(([key]) => key !== "id" && key !== review.field);
    return (
        <div className="@container flex flex-col gap-1">
            {entries.map(([key, value]) => (
                <div key={key} className={fieldRowMixin}>
                    <Typography variant="caption" className="font-mono truncate" color="secondary">{key}</Typography>
                    <Typography variant="body2" className="break-words">{formatReviewValue(value, language) ?? "—"}</Typography>
                </div>
            ))}
        </div>
    );
}

function StateFieldQueue({ api, slug, review, onCountChange }: { api: ReviewApi; slug: string; review: StateFieldReview; onCountChange?: (count: number) => void }) {
    const { t } = useReviewTranslation();
    const [total, setTotal] = useState<number | undefined>();
    const [offset, setOffset] = useQueuePage(total);
    const load = useCallback(() => api.listRowsInState({ collection: slug,
field: review.field,
value: review.pendingValue,
limit: PAGE_SIZE,
offset }),
        [api, offset, review.field, review.pendingValue, slug]);
    const { value, loading, error, reload } = useLoader(load, { rows: [],
total: 0 });
    useEffect(() => {
        if (loading) return;
        setTotal(value.total);
        onCountChange?.(value.total);
    }, [loading, onCountChange, value.total]);
    const settle = useDecision(reload);
    const items = useMemo(() => value.rows.flatMap((row): ReviewQueueItem[] => {
        const id = row.id;
        if (typeof id !== "string" && typeof id !== "number") return [];
        return [{
            id: String(id),
            header: (
                <div className="flex items-center gap-2">
                    <Chip size="small" colorScheme="yellow">{review.pendingValue}</Chip>
                    <Typography variant="body2" className="font-medium truncate">{t("review_row", { id: String(id) })}</Typography>
                </div>
            ),
            body: <RowFields row={row} review={review}/>
        }];
    }), [review, t, value.rows]);
    const onDecide = useCallback((action: "approve" | "reject", ids: string[]) => settle(action, async () => {
        const state = action === "approve" ? review.approvedValue : review.rejectedValue;
        if (state === undefined) return 0;
        for (const id of ids) await api.setRowState({ collection: slug,
id,
field: review.field,
value: state });
        return ids.length;
    }), [api, review, settle, slug]);
    return (
        <div className="flex flex-col h-full min-h-0">
            <Typography variant="caption" color="secondary" className="px-4 pt-2">
                {t("review_pending_rows", { value: review.pendingValue })}
            </Typography>
            <ReviewQueueList items={items} loading={loading} error={error} onDecide={onDecide}
                             onReload={() => void reload()} allowReject={review.rejectedValue !== undefined}
                             page={{ offset, total: value.total, onOffsetChange: setOffset }}
                             readOnly={api.readOnly ? <ReadOnlyNotice api={api}/> : undefined}/>
        </div>
    );
}

/**
 * One collection's review queue: the proposed changes waiting in the staged
 * table, or the rows held in the pending state.
 */
export function ReviewQueueView({ config, slug, onCountChange }: {
    config: ReviewConfig;
    slug: string;
    /** Told how many entries are waiting each time the queue loads. */
    onCountChange?: (count: number) => void;
}) {
    const api = useReviewApi(config);
    const review = config.collections[slug];
    if (!review) return null;
    return review.mode === "staged-table"
        ? <StagedChangesQueue api={api} slug={slug} review={review} allowSelfApproval={config.allowSelfApproval === true} onCountChange={onCountChange}/>
        : <StateFieldQueue api={api} slug={slug} review={review} onCountChange={onCountChange}/>;
}
