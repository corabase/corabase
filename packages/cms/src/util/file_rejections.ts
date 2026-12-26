import { humanSize } from "../form/field_bindings/BinaryFieldBinding";

type FileRejection = { errors: readonly { code: string }[] };

/**
 * What to tell the user about the files a drop zone refused, each reason once:
 * several files on a zone for one are refused together, one error per file.
 */
export function fileRejectionMessages(
    rejections: readonly FileRejection[],
    t: (key: string, vars?: Record<string, string>) => string,
    maxSize?: number
): string[] {
    const codes = new Set(rejections.flatMap(rejection => rejection.errors.map(error => error.code)));
    const messages: string[] = [];
    // `maxSize`, in bytes, is for an app whose own words name it.
    if (codes.has("file-too-large")) messages.push(t("error_uploading_file_size", { size: humanSize(maxSize ?? 0).replace(".0 ", " "), maxSize: String(maxSize) }));
    if (codes.has("file-invalid-type")) messages.push(t("error_uploading_file_type"));
    if (codes.has("too-many-files")) messages.push(t("error_uploading_one_file"));
    return messages;
}
