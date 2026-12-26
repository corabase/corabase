import React, { useCallback } from "react";

import { useSnackbarController, useStorageSource, useTranslation } from "@corabase/app";
import { StorageFieldItem } from "@corabase/app";
import { ErrorView } from "@corabase/app";
import type { StorageSource } from "@corabase/types";
import { cls, paperMixin, Skeleton } from "@corabase/ui";
import { useFormUploadTracker } from "../form_uploads";
import { failureText } from "../../util/failure_text";

export interface StorageUploadItemProps {
    storagePath: string;
    metadata?: Record<string, unknown>,
    entry: StorageFieldItem,
    onFileUploadComplete: (value: string,
        entry: StorageFieldItem,
        metadata?: Record<string, unknown>,
        uploadedUrl?: string) => Promise<void>;
    imageSize: number;
    simple: boolean;
    /** Override the storage source for this upload. When provided, this source
     *  is used instead of the default from context — enabling per-property
     *  multi-backend uploads. */
    storageSource?: StorageSource;
}

export function StorageUploadProgress({
    storagePath,
    entry,
    metadata,
    onFileUploadComplete,
    imageSize,
    simple,
    storageSource: storageSourceProp
}: StorageUploadItemProps) {
    const { t } = useTranslation();

    const defaultStorageSource = useStorageSource();
    const storageSource = storageSourceProp ?? defaultStorageSource;

    const snackbarController = useSnackbarController();
    const uploadTracker = useFormUploadTracker();

    const [error, setError] = React.useState<Error | undefined>();
    const [loading, setLoading] = React.useState<boolean>(false);
    const mounted = React.useRef(false);
    const uploading = React.useRef(false);
    // Read when an upload fails. As a dependency of `upload` it would start a
    // failed upload again each time the person changes the language.
    const latestT = React.useRef(t);
    React.useEffect(() => {
        latestT.current = t;
    }, [t]);

    const upload = useCallback((file: File, fileName?: string) => {

        if (uploading.current) return;
        uploading.current = true;
        setError(undefined);
        setLoading(true);

        const key = storagePath && fileName ? `${storagePath}/${fileName}` : fileName || storagePath || "unnamed";
        // The form's Save waits for this, value written and all.
        const inFlight = storageSource.putObject({
            file,
            key,
            metadata
        })
            .then(async ({ key: resultKey, storageUrl }) => {
                console.debug("Upload successful", resultKey);
                await onFileUploadComplete(resultKey, entry, metadata, storageUrl);
                if (mounted.current)
                    setLoading(false);
            })
            .catch((e) => {
                console.warn("Upload error", e);
                if (mounted.current) {
                    const message = failureText(e, latestT.current);
                    setError(new Error(message, { cause: e }));
                    setLoading(false);
                    snackbarController.open({
                        type: "error",
                        message: `${latestT.current("error_uploading_file")}: ${message}`
                    });
                }
            })
            .finally(() => {
                uploading.current = false;
            });
        uploadTracker?.track(inFlight);
    }, [entry, metadata, onFileUploadComplete, storageSource, storagePath, uploadTracker]);

    React.useEffect(() => {
        mounted.current = true;
        if (entry.file)
            upload(entry.file, entry.fileName);
        return () => {
            mounted.current = false;
        };
    }, [entry.file, entry.fileName, upload]);

    if (simple) {
        // `imageSize` is a pixel count, so it has to be sized inline: `w-${n}`
        // is neither a real Tailwind scale value nor a class the JIT can see.
        return <div style={{
            width: imageSize,
            height: imageSize
        }}>

            {loading && <Skeleton width={imageSize}
                height={imageSize}/>}

        </div>
    }
    return (

        <div className={cls(paperMixin,
            "p-4 relative border-box flex items-center justify-center",
            `min-w-[${imageSize}px] min-h-[${imageSize}px]`)}>

            {loading &&
                <Skeleton className="w-full h-full"/>}
            {loading && <span role="status" className="sr-only">
                {t("uploading_file_named", { name: entry.fileName ?? entry.file?.name ?? "" })}
            </span>}

            {error && <ErrorView title={t("error_uploading_file")}
                error={error}/>}

        </div>

    );

}
