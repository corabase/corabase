import { FileUpload, UploadIcon } from "@corabase/ui";
import { convertFileToJson } from "../utils/file_to_json";
import { useSnackbarController, useTranslation } from "@corabase/app";
import { fileRejectionMessages } from "../../util/file_rejections";

export function ImportFileUpload({ onDataAdded }: {
    onDataAdded: (data: object[], propertiesOrder?: string[]) => void
}) {
    const { t } = useTranslation();
    const snackbarController = useSnackbarController();
    return <FileUpload
        accept={{
            "text/*": [".csv", ".xls", ".xlsx"],
            "application/vnd.ms-excel": [".xls", ".xlsx"],
            "application/msexcel": [".xls", ".xlsx"],
            "application/vnd.ms-office": [".xls", ".xlsx"],
            "application/xls": [".xls", ".xlsx"],
            "application/x-xls": [".xls", ".xlsx"],
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": [".xls", ".xlsx"],
            "application/json": [".json"]
        }}
        preventDropOnDocument={true}
        size={"small"}
        maxFiles={1}
        uploadDescription={<><UploadIcon/>{t("drag_and_drop_file")}</>}
        onFilesRejected={(rejections) => {
            for (const message of fileRejectionMessages(rejections, t)) {
                snackbarController.open({ type: "error", message });
            }
        }}
        onFilesAdded={(files: File[]) => {
            if (files.length > 0) {
                convertFileToJson(files[0], t)
                    .then(({
                        data,
                        propertiesOrder
                    }) => {
                        onDataAdded(data, propertiesOrder);
                    })
                    .catch((error) => {
                        console.error("Error parsing file", error);
                        snackbarController.open({
                            type: "error",
                            message: error.message
                        });
                    });
            }
        }}/>
}
