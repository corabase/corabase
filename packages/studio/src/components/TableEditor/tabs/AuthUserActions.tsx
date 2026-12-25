import React, { useState } from "react";
import {
    Button,
    CopyIcon,
    Dialog,
    DialogActions,
    DialogContent,
    DialogTitle,
    IconButton,
    iconSize,
    KeyRoundIcon,
    LockIcon,
    ShieldIcon,
    Tooltip,
    Typography,
    UserCheckIcon
} from "@corabase/ui";
import { useAdminUserRequest, useSnackbarController, useTableDescriptors, useTranslation } from "@corabase/app";
import type { DbTableInfo } from "../tableModel";

/**
 * Whether `table` is the auth table this backend serves — the one whose rows
 * are the users, by the server's own description (`descriptor.auth`).
 */
export function useIsAuthTable(table: DbTableInfo): boolean {
    const { tables } = useTableDescriptors();
    return tables.some(descriptor => descriptor.auth !== undefined
        && (descriptor.schema ?? "public") === table.schema
        && descriptor.table.split(".").pop() === table.name);
}

type Row = Record<string, unknown>;

/** Whether the row's account is switched off: its `disabled_at` is set. */
function isDisabled(row: Row): boolean {
    const value = row.disabled_at ?? row.disabledAt;
    return value !== null && value !== undefined && value !== "";
}

/**
 * The account actions on a row of the auth table: reset its password, reset
 * its two-step verification, switch it off or on. The same requests the admin
 * panel's users collection sends (`useAdminUserRequest`), so a Studio running
 * without the panel manages accounts the same way, under the same rules —
 * `users:write`, and never an account that holds more than the caller.
 */
export function AuthUserRowActions({ row, uid, iconClassName, onChanged }: {
    row: Row;
    uid: string;
    iconClassName?: string;
    onChanged: () => void;
}) {
    const { t } = useTranslation();
    const request = useAdminUserRequest();
    const snackbar = useSnackbarController();
    /**
     * What is asked, and of which account: the one this row held when the
     * dialog opened. The table reuses its rows, so after a reload or a sort
     * the same buttons can stand on somebody else.
     */
    const [dialog, setDialog] = useState<{ ask: "password" | "mfa" | "disable"; uid: string; email: string } | null>(null);
    const [busy, setBusy] = useState(false);
    const [result, setResult] = useState<{ temporaryPassword?: string; invitationSent?: boolean } | null>(null);
    const disabled = isDisabled(row);
    const email = typeof row.email === "string" ? row.email : uid;

    const fail = (err: unknown) => snackbar.open({ type: "error", message: err instanceof Error ? err.message : String(err) });

    const resetPassword = async (uid: string) => {
        setBusy(true);
        try {
            const data = await request<{ temporaryPassword?: string; invitationSent?: boolean }>(
                `${encodeURIComponent(uid)}/reset-password`, { method: "POST", body: {} });
            snackbar.open({ type: "success", message: t("reset_password_success") });
            if (data.temporaryPassword || data.invitationSent) setResult(data);
            else setDialog(null);
        } catch (err) {
            fail(err);
        } finally {
            setBusy(false);
        }
    };

    const resetMfa = async (uid: string) => {
        setBusy(true);
        try {
            await request(`${encodeURIComponent(uid)}/mfa`, { method: "DELETE" });
            snackbar.open({ type: "success", message: t("reset_mfa_success") });
            setDialog(null);
        } catch (err) {
            fail(err);
        } finally {
            setBusy(false);
        }
    };

    const setDisabled = async (uid: string, disable: boolean) => {
        setBusy(true);
        try {
            await request(encodeURIComponent(uid), { method: "PUT", body: { disabled: disable } });
            snackbar.open({ type: "success", message: t(disable ? "account_disabled_success" : "account_enabled_success") });
            setDialog(null);
            onChanged();
        } catch (err) {
            fail(err);
        } finally {
            setBusy(false);
        }
    };

    const question = dialog?.ask === "mfa"
        ? { title: "reset_mfa_title", body: "reset_mfa_description", action: "reset_mfa_confirm", run: resetMfa } as const
        : dialog?.ask === "disable"
            ? { title: "account_disable", body: "account_disabled_description", action: "account_disable", run: (uid: string) => setDisabled(uid, true) } as const
            : { title: "reset_password", body: "reset_password_confirmation", action: "reset_password", run: resetPassword } as const;

    const close = () => {
        setDialog(null);
        setResult(null);
    };

    return (
        <>
            <Tooltip title={t("reset_password")}>
                <IconButton size="small" aria-label={t("reset_password")} className={iconClassName} onClick={() => setDialog({ ask: "password", uid, email })}>
                    <KeyRoundIcon size={iconSize.smallest}/>
                </IconButton>
            </Tooltip>
            <Tooltip title={t("reset_mfa_title")}>
                <IconButton size="small" aria-label={t("reset_mfa_title")} className={iconClassName} onClick={() => setDialog({ ask: "mfa", uid, email })}>
                    <ShieldIcon size={iconSize.smallest}/>
                </IconButton>
            </Tooltip>
            {/* Named by what it does. Disabling ends every session the account
                has, so it is asked about; enabling takes nothing away. */}
            <Tooltip title={t(disabled ? "account_enable" : "account_disable")}>
                <IconButton size="small" aria-label={t(disabled ? "account_enable" : "account_disable")} className={iconClassName}
                    disabled={busy} onClick={() => { if (disabled) void setDisabled(uid, false); else setDialog({ ask: "disable", uid, email }); }}>
                    {disabled ? <UserCheckIcon size={iconSize.smallest}/> : <LockIcon size={iconSize.smallest}/>}
                </IconButton>
            </Tooltip>

            <Dialog open={dialog !== null} onOpenChange={(open) => { if (!open) close(); }} maxWidth="sm" fullWidth>
                <DialogTitle>{t(question.title)}</DialogTitle>
                <DialogContent className="flex flex-col gap-3">
                    <Typography variant="body2" className="font-medium break-words">{dialog?.email}</Typography>
                    {result?.temporaryPassword ? (
                        <>
                            <Typography variant="body2">{t("temporary_password_description")}</Typography>
                            <div className="flex items-center gap-2">
                                <code className="font-mono text-sm px-2 py-1 rounded bg-surface-card">{result.temporaryPassword}</code>
                                <IconButton size="small" aria-label={t("copy_password")} onClick={() => {
                                    void navigator.clipboard?.writeText(result.temporaryPassword ?? "");
                                    snackbar.open({ type: "success", message: t("password_copied") });
                                }}>
                                    <CopyIcon size={iconSize.smallest}/>
                                </IconButton>
                            </div>
                        </>
                    ) : result?.invitationSent ? (
                        <Typography variant="body2">{t("invitation_sent", { email: dialog?.email ?? email })}</Typography>
                    ) : (
                        <Typography variant="body2">
                            {t(question.body)}
                        </Typography>
                    )}
                </DialogContent>
                <DialogActions>
                    <Button variant="text" onClick={close} disabled={busy}>{t(result ? "close" : "cancel")}</Button>
                    {!result && (
                        <Button variant="filled" color="primary" disabled={busy}
                            onClick={() => { if (dialog) void question.run(dialog.uid); }}>
                            {t(question.action)}
                        </Button>
                    )}
                </DialogActions>
            </Dialog>
        </>
    );
}
