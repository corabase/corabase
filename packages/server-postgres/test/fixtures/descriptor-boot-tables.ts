/**
 * Tables written with `defineTable` that between them say everything a
 * descriptor carries: every supported column kind, every relation kind, a
 * plain and a materialized view, the auth table with roles, scopes and
 * lifecycle hooks, tenancy, soft delete, history, search, a vector index,
 * storage columns, validation, column access and a read mask, a rollup, a
 * table-level check, stamps, declared indexes — and a
 * table with hooks and transforms (on a column and inside its JSON value), so
 * the guard can say what happens to code when only the descriptors cross.
 *
 * Read by `descriptor-boot-guard.test.ts`. Plan them with
 * `databaseExtensions: DESCRIPTOR_BOOT_EXTENSIONS` (the vector index needs it).
 */
import { col, defineAuthTable, defineTable, defineView, json, policy, rel, sql, type AnyTableDef, type AnyViewDef } from "@corabase/types";

export const DESCRIPTOR_BOOT_EXTENSIONS = ["vector"] as const;

export const accounts = defineAuthTable("accounts", {
    columns: {
        id: col.uuid().primaryKey().defaultRandom(),
        email: col.text().notNull().unique(),
        displayName: col.text(),
        roles: col.text().array(),
        passwordHash: col.text().private(),
        orgId: col.text()
    },
    rls: [{ operation: "select", access: "public" }],
    auth: {
        roles: {
            editor: { name: "Editor", description: "Edits content.", scopes: ["data:read", "data:write"] },
            viewer: { scopes: ["data:read"] }
        },
        scopes: { "reports:run": { label: "Run reports", description: "Runs the monthly reports." } },
        personalKeys: true,
        onCreateUser: async values => ({ values }),
        onResetPassword: async () => ({})
    }
});

export const orgs = defineTable("orgs", {
    columns: {
        id: col.text().primaryKey(),
        name: col.varchar({ length: 120 }).notNull()
    },
    relations: {
        projects: rel.hasMany(() => projects, { orderBy: [["title", "asc"]] }),
        settings: rel.hasOne(() => orgSettings, { foreignKey: "org_id" })
    },
    rls: "admin-only"
});

export const orgSettings = defineTable("org_settings", {
    columns: {
        id: col.integer().primaryKey().generatedByDefaultAsIdentity(),
        orgId: col.text(),
        theme: col.enum(["light", "dark"]).default("light")
    },
    rls: "admin-only"
});

export const labels = defineTable("labels", {
    columns: {
        id: col.serial().primaryKey(),
        name: col.char({ length: 12 }),
        rank: col.smallserial()
    },
    rls: [{ operation: "select", access: "public" }, { operations: ["insert", "update", "delete"], roles: ["admin", "editor"] }]
});

/** Every column kind the table model supports, and the column options. */
export const projects = defineTable("projects", {
    columns: {
        id: col.uuid().primaryKey().defaultRandom(),
        title: col.text().notNull().validate({ min: 2, max: 200 }).describe("What the project is called."),
        code: col.varchar({ length: 16 }).unique(),
        initials: col.char({ length: 2 }),
        stage: col.enum(["draft", "active", "done"]).notNull().default("draft"),
        priority: col.smallint().oneOf([1, 2, 3]),
        seats: col.integer().validate({ min: 0 }),
        views: col.bigint({ mode: "number" }),
        tally: col.bigserial({ mode: "number" }),
        ratio: col.real(),
        score: col.doublePrecision(),
        budget: col.numeric({ precision: 12, scale: 2 }),
        cost: col.decimal({ precision: 8, scale: 2 }),
        public: col.boolean().default(false),
        startsOn: col.date(),
        opensAt: col.time(),
        createdAt: col.timestamp({ withTimezone: true }).onCreateNow(),
        updatedAt: col.timestamp({ withTimezone: true }).onUpdateNow(),
        createdBy: col.text().onCreateUser(),
        owner: col.uuid().userId(),
        meta: col.jsonb(json.object({ color: json.string(), size: json.number(), when: json.date() })).default({}),
        loose: col.json(),
        keywords: col.text().validate({ max: 30 }).array(),
        watchers: col.text().userId().array(),
        location: col.geopoint(),
        thumbnail: col.bytea(),
        embedding: col.vector({ dimensions: 3, index: { method: "hnsw", metric: "cosine" } }),
        cover: col.storage({ path: "projects/covers/", accept: ["image/*"] }),
        attachments: col.storage({ path: "projects/files/" }).multiple(),
        secretNote: col.text().private(),
        internalNote: col.text().access({ read: ["admin"], write: ["admin"] }),
        contactEmail: col.text().access({ read: ["admin"], mask: { kind: "email-domain" } }),
        taskCount: col.integer().notNull().rollup("tasks", { count: true, where: { done: false } }),
        slugLower: col.text().generatedAlwaysAs(sql`lower(title)`),
        ciText: col.custom({ dataType: "citext" }),
        deletedAt: col.timestamp({ withTimezone: true }),
        orgId: col.text()
    },
    relations: {
        org: rel.belongsTo(() => orgs, { localKey: "org_id", onDelete: "cascade" }),
        lead: rel.belongsTo(() => accounts, { localKey: "lead_id", constraint: false }),
        labels: rel.manyToMany(() => labels, { pivot: { addedAt: col.timestamp({ withTimezone: true }).onCreateNow() } }),
        tasks: rel.hasMany(() => tasks),
        orgLabels: rel.via(() => labels, {
            steps: [
                { table: "projects_labels", on: { from: "id", to: "projects_id" } },
                { table: "labels", on: { from: "labels_id", to: "id" } }
            ]
        })
    },
    tenant: { field: "orgId", from: { claim: "org_id" }, bypassRoles: ["admin"] },
    softDelete: { field: "deletedAt" },
    history: true,
    checks: [{
        name: "seats_within_views",
        condition: policy.compare(policy.field("seats"), "lte", policy.field("views")),
        message: "A project seats no more people than have viewed it."
    }],
    search: { language: "english", fields: [{ path: "title", weight: "A" }, { path: "code", weight: "B" }] },
    indexes: [
        { columns: ["stage", { column: "createdAt", direction: "desc" }] },
        { columns: ["code"], unique: true, where: { column: "deletedAt", op: "is null" }, reason: "codes are unique among live projects" }
    ],
    rls: [
        { operation: "select", access: "public" },
        { operations: ["insert", "update", "delete"], ownerField: "owner" }
    ],
    description: "Projects, with every column kind."
});

/** Hooks and transforms: code, which only the definition carries. */
export const tasks = defineTable("tasks", {
    columns: {
        id: col.integer().primaryKey().generatedByDefaultAsIdentity(),
        title: col.text().transform({ beforeSave: ({ value }) => value?.trim() ?? null }),
        body: col.jsonb(json.object({
            text: json.string().transform({ afterRead: ({ value }) => value })
        })),
        done: col.boolean().default(false)
    },
    relations: { project: rel.belongsTo(() => projects) },
    hooks: {
        beforeSave: async ({ values }) => values,
        afterSave: async () => undefined,
        afterRead: ({ values }) => values
    },
    rls: "inherit"
});

export const activeProjects = defineView("active_projects", {
    columns: { id: col.uuid().primaryKey(), title: col.text() },
    query: "SELECT id, title FROM projects WHERE stage = 'active'"
});

export const projectTotals = defineView("project_totals", {
    columns: { stage: col.text().primaryKey(), total: col.bigint({ mode: "number" }) },
    query: "SELECT stage::text AS stage, count(*)::bigint AS total FROM projects GROUP BY stage",
    materialized: true,
    roles: ["admin", "editor"]
});

export const DESCRIPTOR_BOOT_TABLES: (AnyTableDef | AnyViewDef)[] = [
    accounts, orgs, orgSettings, labels, projects, tasks, activeProjects, projectTotals
];

export const DESCRIPTOR_BOOT_DEFAULT_RLS = [{ operation: "all", access: "public" }] as const;
