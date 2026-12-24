import React, { useCallback, useRef, useState } from "react";
import { Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, Typography } from "@corabase/ui";
import { useSnackbarController, useTranslation } from "@corabase/app";
import { asStringArray, isRecord, useAdminFetch, type AdminFetchOptions } from "../../utils/adminFetch";
import { SqlBlock } from "./SqlBlock";

interface PendingChange {
    title: string;
    path: string;
    method: NonNullable<AdminFetchOptions["method"]>;
    body: Record<string, unknown>;
    /** `null` until the server answered the dry run. */
    statements: string[] | null;
    done: string;
    destructive: boolean;
    onDone?: () => void;
}

export interface DdlChange {
    /** The dialog's title: what is about to happen, in words. */
    title: string;
    path: string;
    method: NonNullable<AdminFetchOptions["method"]>;
    body: Record<string, unknown>;
    /** The snackbar's sentence once it ran. */
    done: string;
    /** Draws the run button in the error ink. */
    destructive?: boolean;
    onDone?: () => void;
}

/**
 * A schema change, shown as the SQL it will run before it runs: the route is
 * asked with `dryRun: true` first, the statements are shown, and only "Run"
 * sends it for real. The dialog opens while that first answer is on its way. Every DDL route under `/api/admin/db` answers a dry run.
 */
export function useDdlConfirm() {
    const { t } = useTranslation();
    const { requestJson } = useAdminFetch();
    const snackbar = useSnackbarController();
    const [pending, setPending] = useState<PendingChange | null>(null);
    const [running, setRunning] = useState(false);

    // The change on screen: the preview of one closed or replaced meanwhile is dropped.
    const current = useRef<DdlChange | null>(null);
    const close = useCallback(() => {
        current.current = null;
        setPending(null);
    }, []);

    const confirm = useCallback(async (change: DdlChange) => {
        current.current = change;
        setPending({ ...change, destructive: change.destructive ?? false, statements: null });
        try {
            const preview = await requestJson(change.path, { method: change.method, body: { ...change.body, dryRun: true } });
            const statements = isRecord(preview) ? asStringArray(preview.statements) : [];
            if (current.current !== change) return;
            setPending({ ...change, destructive: change.destructive ?? false, statements });
        } catch (err: unknown) {
            if (current.current !== change) return;
            close();
            snackbar.open({ type: "error", message: err instanceof Error ? err.message : String(err) });
        }
    }, [requestJson, snackbar, close]);

    const run = async () => {
        if (!pending) return;
        setRunning(true);
        try {
            await requestJson(pending.path, { method: pending.method, body: pending.body });
            snackbar.open({ type: "success", message: pending.done });
            pending.onDone?.();
            close();
        } catch (err: unknown) {
            snackbar.open({ type: "error", message: err instanceof Error ? err.message : String(err) });
        } finally {
            setRunning(false);
        }
    };

    const dialog = (
        <Dialog open={pending !== null} onOpenChange={(open) => { if (!open && !running) close(); }} maxWidth="2xl" fullWidth>
            <DialogTitle>{pending?.title}</DialogTitle>
            <DialogContent className="flex flex-col gap-3">
                <Typography variant="body2" color="secondary">{t("studio_tables_ddl_preview_intro")}</Typography>
                {pending?.statements
                    ? <SqlBlock sql={pending.statements.join("\n")}/>
                    : <div className="flex justify-center py-2"><CircularProgress size="small"/></div>}
            </DialogContent>
            <DialogActions>
                <Button variant="text" disabled={running} onClick={close}>{t("cancel")}</Button>
                <Button variant="filled" color={pending?.destructive ? "error" : "primary"} disabled={running || !pending?.statements} onClick={() => void run()}>
                    {running ? t("studio_tables_ddl_running") : t("studio_tables_ddl_run")}
                </Button>
            </DialogActions>
        </Dialog>
    );

    return { confirm, dialog };
}
