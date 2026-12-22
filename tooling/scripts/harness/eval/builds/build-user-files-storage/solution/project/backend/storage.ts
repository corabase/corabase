import type { StorageAuthorize } from "@corabase/types";

export const storageAuthorize: StorageAuthorize = ({ key, user, operation }) => {
    if (operation === "read" && key.startsWith("public/")) return true;
    if (!user) return false;
    const roles = user.roles ?? [];
    if (roles.includes("admin")) return true;
    if (key.startsWith("public/")) return operation !== "list" && roles.includes("editor");
    // Compared with its slash: `users/ana` is a prefix of `users/anabel/…` too.
    return `${key.replace(/\/$/, "")}/`.startsWith(`users/${user.uid}/`);
};
