import type { DefaultRls } from "@corabase/server/schema";

export { posts } from "./posts";
export { authors } from "./authors";
export { tags } from "./tags";
export { users } from "./users";
export { workspaceMembers } from "./workspace_members";

export const defaultRls: DefaultRls = [
    { operation: "select", access: "public" },
    { operations: ["insert", "update", "delete"], roles: ["admin"] }
];
