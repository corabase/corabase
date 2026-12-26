import {
    Alert,
    BooleanSwitch,
    Button,
    CircularProgress,
    CopyIcon,
    Dialog,
    DialogActions,
    DialogContent,
    DialogTitle,
    iconSize,
    KeyRoundIcon,
    Label,
    LoadingButton,
    LockIcon,
    PencilIcon,
    RadioGroup,
    RadioGroupItem,
    ShieldIcon,
    TextField,
    Trash2Icon,
    Unlink2Icon,
    Typography,
    lazyChunk
} from "@corabase/ui";
import type { User } from "@corabase/types";
import type { CorabaseContext, RowAction, UserCreationResult } from "@corabase/cms-types";
import {
    apiBaseOf,
    populateFetchCache,
    useAuthController,
    useCorabaseClient,
    useSnackbarController,
    useTranslation
} from "@corabase/app";
// Lazy: the navigation layer imports the account actions from this module on
// every page, and the delete dialog renders the record's preview — a static
// import here put the entity preview stack on the login screen.
const DeleteEntityDialog = lazyChunk(() => import("../DeleteEntityDialog").then(m => ({ default: m.DeleteEntityDialog })));
import { addRecentId } from "../CollectionViewBinding/utils";
import { navigateToEntity } from "../../util/navigation_utils";
import { callerHoldsScope, callerMayLackScope } from "../../util/caller_scopes";
import { resolveDefaultSelectedView } from "@corabase/app";
import { CreationResultDialog } from "../admin/CreationResultDialog";
import { adminRowOfRow, useAdminUserRequest } from "@corabase/app";
import {
    CollectionRegistryContext,
    NavigationStateContext,
    UrlContext
} from "../../hooks/navigation/contexts";
import { SidePanelControllerContext } from "../../hooks/useSidePanel";
import { SideDialogsControllerContext } from "../../contexts/SideDialogsControllerContext";
import React, { Suspense, useCallback, useContext, useEffect, useRef, useState } from "react";

export const editRowAction: RowAction = {
    icon: <PencilIcon size={iconSize.smallest}/>,
    key: "edit",
    name: "Edit",
    nameKey: "edit",
    collapsed: false,
    isEnabled: ({ row }) => Boolean(row),
    onClick({
        row,
        id,
        collection,
        path,
        context,
        sidePanelController,
        highlightRow,
        unhighlightRow,
        openRowMode
    }): Promise<void> {

        const newFullIdPath = path ?? collection?.slug;
        if (!row || id === undefined || !newFullIdPath) {
            throw new Error("INTERNAL: editRowAction: row, id or path is undefined");
        }

        if (!sidePanelController) {
            throw new Error("INTERNAL: editRowAction: sidePanelController is undefined");
        }

        highlightRow?.(id);

        context?.analyticsController?.onAnalyticsEvent?.("entity_click", {
            path: newFullIdPath,
            entityId: id
        });

        if (collection) {
            addRecentId(collection.slug, id);
        }

        const defaultSelectedView = collection?.defaultRowAction === "view"
            ? "edit"
            : resolveDefaultSelectedView(
                collection ? collection.defaultSelectedView : undefined,
                {
                    status: "existing",
                    id
                }
            );
        if (!context?.urlController) {
            throw new Error("INTERNAL: editRowAction: urlController is undefined");
        }
        // The record opens with the row it was opened from on screen, as a
        // click on the row does.
        populateFetchCache(newFullIdPath, [adminRowOfRow(row, id, newFullIdPath, collection)]);
        navigateToEntity({
            openRowMode,
            collection,
            id,
            path: newFullIdPath,
            sidePanelController,
            onClose: () => unhighlightRow?.(id),
            navigation: context.urlController,
            selectedTab: defaultSelectedView
        });

        return Promise.resolve(undefined);
    }
}

export const copyRowAction: RowAction = {
    icon: <CopyIcon size={iconSize.smallest}/>,
    name: "Copy",
    nameKey: "copy",
    key: "copy",
    isEnabled: ({ row }) => Boolean(row),
    onClick({
        row,
        id,
        collection,
        context,
        path,
        sidePanelController,
        highlightRow,
        unhighlightRow,
        onCollectionChange,
        openRowMode
    }): Promise<void> {
        const usedPath = path ?? collection?.slug;
        if (!row || id === undefined || !usedPath) {
            throw new Error("INTERNAL: copyRowAction: row, id or path is undefined");
        }
        if (!sidePanelController) {
            throw new Error("INTERNAL: copyRowAction: sidePanelController is undefined");
        }
        highlightRow?.(id);
        context?.analyticsController?.onAnalyticsEvent?.("copy_entity_click", {
            path: usedPath,
            entityId: id
        });

        if (!context?.urlController) {
            throw new Error("INTERNAL: copyRowAction: urlController is undefined");
        }
        // The copy's form starts from this row's values.
        populateFetchCache(usedPath, [adminRowOfRow(row, id, usedPath, collection)]);
        navigateToEntity({
            openRowMode,
            collection,
            id,
            path: usedPath,
            copy: true,
            sidePanelController,
            onClose: () => unhighlightRow?.(id),
            // The copy is a new row: saved from a side panel, it changes what
            // the collection counts, the way a delete does.
            onSaved: onCollectionChange,
            navigation: context.urlController
        });

        return Promise.resolve(undefined);
    }
}

/**
 * The controllers an action was run with, for a dialog it opens. The dialogs
 * controller draws at `<Corabase>`, outside the admin, where a relation of the
 * record being deleted found no table ("Collection not found: customers").
 */
function WithControllersOf({ context, children }: { context: CorabaseContext; children: React.ReactNode }) {
    const registry = useContext(CollectionRegistryContext);
    const urls = useContext(UrlContext);
    const navigation = useContext(NavigationStateContext);
    const sidePanel = useContext(SidePanelControllerContext);
    const sideDialogs = useContext(SideDialogsControllerContext);
    return (
        <CollectionRegistryContext.Provider value={context.collectionRegistryController ?? registry}>
            <UrlContext.Provider value={context.urlController ?? urls}>
                <NavigationStateContext.Provider value={context.navigationStateController ?? navigation}>
                    <SideDialogsControllerContext.Provider value={context.sideDialogsController ?? sideDialogs}>
                        <SidePanelControllerContext.Provider value={context.sidePanelController ?? sidePanel}>
                            {children}
                        </SidePanelControllerContext.Provider>
                    </SideDialogsControllerContext.Provider>
                </NavigationStateContext.Provider>
            </UrlContext.Provider>
        </CollectionRegistryContext.Provider>
    );
}

/**
 * The destructive row action, in its two readings.
 *
 * The mechanics are identical — both issue a DELETE at the row's path — but
 * what that *does* is not. On a many-to-many tab the path is
 * `posts/1/tags/5`, and the backend removes the junction row: tag 5 keeps
 * existing, and every other post keeps it. Labelling that "Delete" and warning
 * about permanent removal describes an operation the server will not perform.
 */
function buildRemoveEntityAction({
    key,
    name,
    nameKey,
    icon,
    variant
}: {
    key: string;
    name: string;
    nameKey: string;
    icon: React.ReactElement;
    variant: "delete" | "unlink";
}): RowAction {
    return {
        icon,
        name,
        nameKey,
        key,
        isEnabled: ({ row }) => Boolean(row),
        onClick({
            row,
            id,
            path,
            collection,
            context,
            selectionController,
            onCollectionChange,
            navigateBack,
            openRowMode
        }): Promise<void> {
            if (!row || id === undefined) {
                throw new Error(`INTERNAL: ${key}RowAction: row or id is undefined`);
            }
            if (!context?.dialogsController) {
                throw new Error(`INTERNAL: ${key}RowAction: context.dialogsController is undefined`);
            }
            const { closeDialog } = context.dialogsController.open({
                key: `${key}_entity_dialog_` + id,
                Component: ({ open }) => {
                    if (!collection || !path)
                        throw new Error(`${key}RowAction: Collection is undefined`);
                    const entity = adminRowOfRow(row, id, path, collection);
                    return <Suspense fallback={null}><WithControllersOf context={context}><DeleteEntityDialog
                        target={entity}
                        path={path}
                        collection={collection}
                        variant={variant}
                        open={open}
                        onEntityDelete={() => {
                            context?.analyticsController?.onAnalyticsEvent?.("single_entity_deleted", {
                                path
                            });
                            selectionController?.toggleSelection(row, false);
                            onCollectionChange?.();
                            // In full-screen mode, navigateBack would go to the deleted entity's
                            // detail URL, which no longer exists. Navigate to the parent collection instead.
                            if (openRowMode === "full_screen" && context?.urlController) {
                                const collectionUrl = context.urlController.buildUrlCollectionPath(path);
                                context.urlController.navigate(collectionUrl, { replace: true });
                            } else {
                                navigateBack?.();
                            }
                        }}
                        onClose={closeDialog}/></WithControllersOf></Suspense>;
                }
            });
            return Promise.resolve(undefined);
        }
    };
}

export const deleteRowAction: RowAction = buildRemoveEntityAction({
    key: "delete",
    name: "Delete",
    nameKey: "delete",
    icon: <Trash2Icon size={iconSize.smallest}/>,
    variant: "delete"
});

/**
 * The destructive action on a tab whose rows are shared through a junction.
 * Removes the row from *this* parent; the row itself is untouched.
 */
export const unlinkRowAction: RowAction = buildRemoveEntityAction({
    key: "unlink",
    name: "Remove",
    nameKey: "remove",
    icon: <Unlink2Icon size={iconSize.smallest}/>,
    variant: "unlink"
});

export function ResetPasswordActionDialog({
    user,
    open,
    onClose
}: {
    user: User;
    open: boolean;
    onClose: () => void;
}) {
    const request = useAdminUserRequest();
    const snackbarController = useSnackbarController();
    const { t } = useTranslation();
    const [loading, setLoading] = useState(false);
    const [creationResult, setCreationResult] = useState<UserCreationResult | null>(null);
    const [mode, setMode] = useState<"email" | "manual">("email");
    const [password, setPassword] = useState("");
    const [confirmPassword, setConfirmPassword] = useState("");
    const [error, setError] = useState<string | null>(null);

    // Strength rules are enforced server side, and are overridable through auth
    // hooks, so only the match is checked here; the server's message is surfaced.
    const passwordsMatch = password === confirmPassword;
    const canSubmit = mode === "email" || (password.length > 0 && passwordsMatch);

    const handleConfirm = async () => {
        if (mode === "manual" && !passwordsMatch) {
            setError(t("passwords_dont_match", { defaultValue: "Passwords don't match" }));
            return;
        }
        setLoading(true);
        setError(null);
        try {
            const data = await request<{ invitationSent?: boolean; temporaryPassword?: string; emailDeliveryFailed?: boolean }>(
                `${encodeURIComponent(user.uid)}/reset-password`,
                { method: "POST", body: mode === "manual" ? { password } : {} }
            );
            snackbarController.open({
                type: "success",
                message: t("reset_password_success", { defaultValue: "Password reset successfully" })
            });
            // Setting a password directly returns neither an invitation nor a
            // temporary password, so there is no result to show.
            if (data.invitationSent || data.temporaryPassword) {
                setCreationResult({
                    user,
                    invitationSent: data.invitationSent ?? false,
                    temporaryPassword: data.temporaryPassword,
                    emailDeliveryFailed: data.emailDeliveryFailed ?? false
                });
            } else {
                onClose();
            }
        } catch (e: unknown) {
            setError(e instanceof Error ? e.message : t("error_resetting_password", { defaultValue: "Error resetting password" }));
        } finally {
            setLoading(false);
        }
    };

    if (creationResult) {
        return (
            <CreationResultDialog
                result={creationResult}
                onClose={() => {
                    setCreationResult(null);
                    onClose();
                }}
            />
        );
    }

    return (
        <Dialog open={open} onOpenChange={(o) => !o ? onClose() : undefined} maxWidth="xl">
            <DialogTitle variant="h5" gutterBottom={false}>
                {t("reset_password", { defaultValue: "Reset Password" })}
            </DialogTitle>
            <DialogContent>
                <div className="flex flex-col gap-4 py-2">
                    <Typography variant="body2" color="secondary">
                        {user.email}
                    </Typography>

                    <RadioGroup value={mode} onValueChange={(v) => {
                        setMode(v as "email" | "manual");
                        setError(null);
                    }}>
                        <div className="flex items-center gap-2">
                            <RadioGroupItem value="email" id="reset-password-mode-email"/>
                            <Label htmlFor="reset-password-mode-email">
                                {t("reset_password_send_email", { defaultValue: "Send a password reset email" })}
                            </Label>
                        </div>
                        <div className="flex items-center gap-2">
                            <RadioGroupItem value="manual" id="reset-password-mode-manual"/>
                            <Label htmlFor="reset-password-mode-manual">
                                {t("reset_password_set_manually", { defaultValue: "Set a password manually" })}
                            </Label>
                        </div>
                    </RadioGroup>

                    {mode === "manual" && <>
                        <TextField
                            type="password"
                            value={password}
                            autoFocus
                            autoComplete="new-password"
                            label={t("new_password", { defaultValue: "New Password" })}
                            onChange={(e) => {
                                setPassword(e.target.value);
                                setError(null);
                            }}
                        />
                        <TextField
                            type="password"
                            value={confirmPassword}
                            autoComplete="new-password"
                            error={confirmPassword.length > 0 && !passwordsMatch}
                            label={t("confirm_password", { defaultValue: "Confirm New Password" })}
                            onChange={(e) => {
                                setConfirmPassword(e.target.value);
                                setError(null);
                            }}
                        />
                        <Typography variant="caption" color="secondary">
                            {t("reset_password_set_manually_description", {
                                defaultValue: "The password is updated immediately and no email is sent. Share it with the user securely."
                            })}
                        </Typography>
                    </>}

                    {error && <Alert color="error">
                        <Typography variant="body2">{error}</Typography>
                    </Alert>}
                </div>
            </DialogContent>
            <DialogActions>
                <Button variant="text" onClick={onClose} disabled={loading}>
                    {t("cancel")}
                </Button>
                <LoadingButton variant="filled" onClick={handleConfirm} loading={loading} disabled={!canSubmit}>
                    {t("reset_password", { defaultValue: "Reset Password" })}
                </LoadingButton>
            </DialogActions>
        </Dialog>
    );
}

export const resetPasswordAction: RowAction = {
    icon: <KeyRoundIcon size={iconSize.smallest}/>,
    name: "Reset Password",
    nameKey: "reset_password",
    key: "reset_password",
    collapsed: false,
    showActionsInListView: true,
    // `POST /admin/users/:uid/reset-password` asks for `users:write`.
    isEnabled: ({ row, context }) => Boolean(row) && !callerMayLackScope(context?.authController, "users:write"),
    onClick({
        row,
        id,
        context
    }): Promise<void> {
        if (!row || id === undefined) {
            throw new Error("INTERNAL: resetPasswordAction: row or id is undefined");
        }
        if (!context?.dialogsController) {
            throw new Error("INTERNAL: resetPasswordAction: context.dialogsController is undefined");
        }

        const user: User = {
            uid: String(id),
            email: row.email as string,
            displayName: row.displayName as string || null,
            photoURL: row.photoURL as string || null,
            providerId: row.providerId as string || "custom",
            isAnonymous: row.isAnonymous as boolean || false,
            roles: row.roles as string[] || []
        };

        const { closeDialog } = context!.dialogsController.open({
            key: "reset_password_dialog_" + id,
            Component: ({ open }) => (
                <ResetPasswordActionDialog
                    user={user}
                    open={open}
                    onClose={closeDialog}
                />
            )
        });
        return Promise.resolve(undefined);
    }
};


/** The signed-in caller's uid, if the context names one. */
function callerUid(authController: unknown): string | undefined {
    if (typeof authController !== "object" || authController === null || !("user" in authController)) return undefined;
    const user = authController.user;
    return typeof user === "object" && user !== null && "uid" in user && typeof user.uid === "string" ? user.uid : undefined;
}

/** A user, as the two dialogs below need one. */
interface AdminActionUser {
    uid: string;
    email: string;
}

function adminActionUser(id: string | number, row: Record<string, unknown>): AdminActionUser {
    return { uid: String(id), email: typeof row.email === "string" ? row.email : "" };
}


/**
 * Remove every second factor and recovery code an account has, and end its
 * sessions — for someone who lost their authenticator and their codes.
 */
export function ResetMfaActionDialog({
    user,
    open,
    onClose
}: {
    user: AdminActionUser;
    open: boolean;
    onClose: () => void;
}) {
    const request = useAdminUserRequest();
    const snackbarController = useSnackbarController();
    const { t } = useTranslation();
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const handleConfirm = async () => {
        setLoading(true);
        setError(null);
        try {
            await request<{ removedFactors: number }>(`${encodeURIComponent(user.uid)}/mfa`, { method: "DELETE" });
            snackbarController.open({ type: "success", message: t("reset_mfa_success") });
            onClose();
        } catch (e: unknown) {
            setError(e instanceof Error ? e.message : String(e));
        } finally {
            setLoading(false);
        }
    };

    return (
        <Dialog open={open} onOpenChange={(o) => !o ? onClose() : undefined} maxWidth="md">
            <DialogTitle variant="h5" gutterBottom={false}>
                {t("reset_mfa_title")}
            </DialogTitle>
            <DialogContent>
                <div className="flex flex-col gap-4 py-2">
                    <Typography variant="body2" color="secondary">{user.email}</Typography>
                    <Typography variant="body2">{t("reset_mfa_description")}</Typography>
                    {error && <Alert color="error"><Typography variant="body2">{error}</Typography></Alert>}
                </div>
            </DialogContent>
            <DialogActions>
                <Button variant="text" onClick={onClose} disabled={loading}>{t("cancel")}</Button>
                <LoadingButton variant="filled" color="error" onClick={handleConfirm} loading={loading}>
                    {t("reset_mfa_confirm")}
                </LoadingButton>
            </DialogActions>
        </Dialog>
    );
}

/**
 * Switch an account off, or back on. Off, it signs in nowhere and every session
 * and token it holds ends; the switch reads the account's state first, because
 * the users table does not carry it.
 */
export function AccountAccessDialog({
    user,
    open,
    onClose
}: {
    user: AdminActionUser;
    open: boolean;
    onClose: () => void;
}) {
    const request = useAdminUserRequest();
    const snackbarController = useSnackbarController();
    const { t } = useTranslation();
    const [disabled, setDisabled] = useState<boolean | null>(null);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    // Read once per user, whatever the request helper's identity does between renders.
    const requestRef = useRef(request);
    requestRef.current = request;

    useEffect(() => {
        let current = true;
        requestRef.current<{ user: { disabled?: boolean } }>(encodeURIComponent(user.uid))
            .then(({ user: account }) => { if (current) setDisabled(account.disabled === true); })
            .catch((e: unknown) => { if (current) setError(e instanceof Error ? e.message : String(e)); });
        return () => { current = false; };
    }, [user.uid]);

    const toggle = async (next: boolean) => {
        setSaving(true);
        setError(null);
        try {
            const { user: account } = await request<{ user: { disabled?: boolean } }>(encodeURIComponent(user.uid), {
                method: "PUT",
                body: { disabled: next }
            });
            setDisabled(account.disabled === true);
            snackbarController.open({ type: "success", message: t(next ? "account_disabled_success" : "account_enabled_success") });
        } catch (e: unknown) {
            setError(e instanceof Error ? e.message : String(e));
        } finally {
            setSaving(false);
        }
    };

    return (
        <Dialog open={open} onOpenChange={(o) => !o ? onClose() : undefined} maxWidth="md">
            <DialogTitle variant="h5" gutterBottom={false}>
                {t("account_access_title")}
            </DialogTitle>
            <DialogContent>
                <div className="flex flex-col gap-4 py-2">
                    <Typography variant="body2" color="secondary">{user.email}</Typography>
                    {disabled === null && !error
                        ? <div className="flex justify-center p-4"><CircularProgress size="small"/></div>
                        : disabled !== null && (
                            <div className="flex items-center gap-3">
                                <BooleanSwitch aria-label={t("account_disabled_label")} value={disabled} disabled={saving} onValueChange={(next) => void toggle(next)}/>
                                <Typography variant="body1">{t("account_disabled_label")}</Typography>
                            </div>
                        )}
                    <Typography variant="body2" color="secondary">{t("account_disabled_description")}</Typography>
                    {error && <Alert color="error"><Typography variant="body2">{error}</Typography></Alert>}
                </div>
            </DialogContent>
            <DialogActions>
                <Button variant="text" onClick={onClose}>{t("close")}</Button>
            </DialogActions>
        </Dialog>
    );
}

/**
 * Reset a user's two-step verification. Offered to whoever holds
 * `users:write`, as `DELETE /admin/users/:uid/mfa` is; the route also refuses
 * an account that outranks the caller, and the dialog says so.
 */
export const resetMfaAction: RowAction = {
    icon: <ShieldIcon size={iconSize.smallest}/>,
    name: "Reset two-step verification",
    nameKey: "reset_mfa_title",
    key: "reset_mfa",
    isEnabled: ({ row, context }) => Boolean(row) && callerHoldsScope(context?.authController, "users:write"),
    onClick({ row, id, context }): Promise<void> {
        if (!row || id === undefined) throw new Error("INTERNAL: resetMfaAction: row or id is undefined");
        if (!context?.dialogsController) throw new Error("INTERNAL: resetMfaAction: context.dialogsController is undefined");
        const { closeDialog } = context.dialogsController.open({
            key: "reset_mfa_dialog_" + id,
            Component: ({ open }) => <ResetMfaActionDialog user={adminActionUser(id, row)} open={open} onClose={closeDialog}/>
        });
        return Promise.resolve(undefined);
    }
};

/**
 * Switch an account off or on. Offered to whoever holds `users:write`, as
 * `PUT /admin/users/:uid { disabled }` is, and never on the caller's own
 * account, which the route refuses.
 */
export const accountAccessAction: RowAction = {
    icon: <LockIcon size={iconSize.smallest}/>,
    name: "Disable or enable account",
    nameKey: "account_access_action",
    key: "account_access",
    isEnabled: ({ row, id, context }) => Boolean(row)
        && callerHoldsScope(context?.authController, "users:write")
        && String(id) !== callerUid(context?.authController),
    onClick({ row, id, context }): Promise<void> {
        if (!row || id === undefined) throw new Error("INTERNAL: accountAccessAction: row or id is undefined");
        if (!context?.dialogsController) throw new Error("INTERNAL: accountAccessAction: context.dialogsController is undefined");
        const { closeDialog } = context.dialogsController.open({
            key: "account_access_dialog_" + id,
            Component: ({ open }) => <AccountAccessDialog user={adminActionUser(id, row)} open={open} onClose={closeDialog}/>
        });
        return Promise.resolve(undefined);
    }
};
