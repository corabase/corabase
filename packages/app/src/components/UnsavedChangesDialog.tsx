import React from "react";
import { Button, Dialog, DialogActions, DialogContent, DialogTitle, Typography } from "@corabase/ui";
import { useTranslation } from "../hooks/useTranslation";

export interface UnsavedChangesDialogProps {
    open: boolean;
    body?: React.ReactNode;
    title?: string;
    handleOk: () => void;
    handleCancel: () => void;
}

export function UnsavedChangesDialog({
    open,
    handleOk,
    handleCancel,
    body,
    title
}: UnsavedChangesDialogProps) {

    const { t } = useTranslation();

    return (
        <Dialog
            onEscapeKeyDown={() => {
                handleCancel();
            }}
            open={open}
        >
            <DialogTitle variant={"h6"} hidden={!title}>{title || t("there_are_unsaved_changes")}</DialogTitle>
            <DialogContent>

                <Typography>
                    {body ?? t("unsaved_changes_in_entity")}
                </Typography>

            </DialogContent>
            <DialogActions>
                <Button variant="text"
                    onClick={handleCancel} autoFocus> {t("keep_editing")} </Button>
                <Button
                    onClick={handleOk}> {t("leave_without_saving")} </Button>
            </DialogActions>
        </Dialog>
    );
}
