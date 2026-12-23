import { useData, useTranslation } from "@corabase/app";
import { Button, CenteredView, CircularProgress, Typography } from "@corabase/ui";
import { useEffect, useRef, useState } from "react";
import { ImportConfig } from "../types";
import type { AdminCollection } from "@corabase/cms-types";
import { IMPORT_BATCH_SIZE, ImportSaveError, saveImportedRows } from "../utils/save_entities";

export function ImportSaveInProgress<C extends AdminCollection<any>>
    ({
        path,
        importConfig,
        collection,
        onImportSuccess
    }:
        {
            path: string,
            importConfig: ImportConfig,
            collection: C,
            onImportSuccess: (collection: C) => void
        }) {
    const { t } = useTranslation();

    const [errorSaving, setErrorSaving] = useState<ImportSaveError | undefined>(undefined);
    const dataClient = useData();

    const savingRef = useRef<boolean>(false);

    // Rows confirmed as written. A retry resumes here rather than re-sending
    // rows that now exist and conflicting on its first batch, forever.
    const committedRef = useRef<number>(0);
    const bulkUnsupportedRef = useRef<{ current: boolean }>({ current: false });

    const [processedEntities, setProcessedEntities] = useState<number>(0);

    function save() {

        if (savingRef.current)
            return;

        savingRef.current = true;
        setErrorSaving(undefined);

        saveImportedRows(
            dataClient,
            path,
            importConfig.entities,
            {
                offset: committedRef.current,
                batchSize: IMPORT_BATCH_SIZE,
                onBatchCommitted: (written) => {
                    committedRef.current = written;
                    setProcessedEntities(written);
                },
                bulkUnsupported: bulkUnsupportedRef.current,
                collection,
                splitColumns: Object.values(importConfig.headersMapping).filter((path): path is string => !!path?.includes("."))
            }
        ).then(() => {
            onImportSuccess(collection);
            savingRef.current = false;
        }).catch((e) => {
            const error = e as ImportSaveError;
            committedRef.current = error.committed ?? committedRef.current;
            setProcessedEntities(committedRef.current);
            setErrorSaving(error);
            savingRef.current = false;
        });
    }

    useEffect(() => {
        save();
    }, []);

    if (errorSaving) {
        const total = importConfig.entities.length;
        const stopped = errorSaving.failedTo - errorSaving.failedFrom > 1
            ? t("import_stopped_at_rows", { from: errorSaving.failedFrom + 1, to: errorSaving.failedTo })
            : t("import_stopped_at_row", { row: errorSaving.failedFrom + 1 });
        // A batch is written whole or not at all, so the server's naming of
        // the one row that failed is what says what to fix.
        const causeRow = errorSaving.failedRow !== undefined
            ? ` ${t("import_failed_row", { row: errorSaving.failedRow + 1 })}`
            : "";
        return (
            <CenteredView className={"flex flex-col gap-4 items-center"}>
                <Typography variant={"h6"}>
                    {t("error_saving_data")}
                </Typography>

                <Typography variant={"body2"} color={"error"}>
                    {errorSaving.message}
                </Typography>

                <Typography variant={"body2"}>
                    {t("import_rows_done", { done: errorSaving.committed, total })} {stopped}{causeRow}
                </Typography>

                <Button
                    onClick={save}
                >
                    {errorSaving.committed > 0
                        ? t("import_retry_from_row", { row: errorSaving.committed + 1 })
                        : t("retry")}
                </Button>
            </CenteredView>
        );
    }

    return (
        <div className={"flex flex-col gap-4 items-center"}>
            <CircularProgress/>

            <Typography variant={"h6"}>
                {t("saving_data")}
            </Typography>

            <Typography variant={"body2"}>
                {processedEntities}/{importConfig.entities.length} {t("entities_saved")}
            </Typography>

            <Typography variant={"caption"}>
                {t("do_not_close_tab")}.
            </Typography>

        </div>
    );

}
