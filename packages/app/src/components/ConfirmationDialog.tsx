import React from "react";

import { Button, Dialog, DialogActions, DialogContent, DialogTitle, LoadingButton } from "@corabase/ui";
import { useTranslation } from "../hooks";

export function ConfirmationDialog({
    open,
    onAccept,
    onCancel,
    title,
    loading,
    body,
    acceptLabel
}: {
    open: boolean,
    onAccept: () => void,
    onCancel: () => void,
    loading?: boolean,
    title: React.ReactNode,
    body?: React.ReactNode,
    /** What accepting does, in a word or two ("Delete"). "Ok" when left out. */
    acceptLabel?: string
}) {
    const { t } = useTranslation();
    return (
        <Dialog
            open={open}
            onOpenChange={(open) => !open ? onCancel() : undefined}
        >
            <DialogTitle variant={"h6"} className={"mb-2"}>{title}</DialogTitle>
            <DialogContent>
                {body}
            </DialogContent>

            <DialogActions>
                {/* The focus opens on Cancel: Enter, pressed by habit, must not confirm. */}
                <Button
                    variant={"text"}
                    onClick={onCancel}
                    autoFocus>{t("cancel")}</Button>

                <LoadingButton
                    type="submit"
                    loading={loading}
                    onClick={onAccept}>
                    {acceptLabel ?? t("ok")}
                </LoadingButton>
            </DialogActions>
        </Dialog>
    );
}
