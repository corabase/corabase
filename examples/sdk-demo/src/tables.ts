/**
 * The tables the demo browses, from `app/backend/schema`, and the columns it
 * lists and edits. Named here, not read off the rows: an empty table has none,
 * and its first row has to be created from this form.
 */
export const TABLES = [
  { slug: "authors", label: "Authors", icon: "👤", fields: ["name", "email", "bio", "twitter", "github", "website"] },
  { slug: "posts", label: "Posts", icon: "📝", fields: ["title", "slug", "excerpt", "status"] },
  { slug: "tags", label: "Tags", icon: "🏷️", fields: ["name"] }
];
