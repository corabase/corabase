import type { StorageAuthorize } from "@corabase/types";

export const storageAuthorize: StorageAuthorize = async ({ key, user, operation, data }) => {
    if (!user) return false;
    if ((user.roles ?? []).includes("admin")) return true;
    if (operation === "list" || !data) return false;
    const found = await data.table("attachments").find({ where: { storageKey: ["==", key] }, limit: 1 });
    const attachment = found.data[0];
    // A new key belongs to nobody yet, so an upload needs its row first.
    if (!attachment) return false;
    if (attachment.ownerId === user.uid) return true;
    return operation === "read" && Array.isArray(attachment.sharedWith) && attachment.sharedWith.includes(user.uid);
};
