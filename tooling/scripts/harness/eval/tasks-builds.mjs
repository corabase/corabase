/**
 * "Build this with Corabase" tasks: the work the published skills
 * (`tooling/corabase-agent-skills/skills/`) exist to make go well.
 *
 * Each starts from the project `cora init` writes and asks for one thing a client would
 * ask for. The grader boots what was written on an in-process Postgres and talks to it
 * over HTTP, or renders the component, so it judges behaviour and never how the source
 * looks. Everything it depends on by name (tables, columns, roles, files, exports) is in
 * the prompt; what the prompt leaves out on purpose is how Corabase does it.
 *
 * `builds/<id>/` holds what the project starts with beyond the template (`start/`), the
 * reference answer (`solution/`) and the test (`grader/`); `builds/_kit/` is shared.
 */
import { jest } from "./runners.mjs";

/**
 * The framework the projects are built against. Move it forward when the skills describe
 * something newer than it, then run `--validate`.
 */
const BUILD_BASE = "896d3c4285";

const POSTGRES = "packages/server-postgres";
const CMS = "packages/cms";

const build = (id, area, difficulty, split, prompt, rest = {}) => ({
    id: `build-${id}`,
    build: true,
    base: BUILD_BASE,
    area,
    difficulty,
    split,
    prompt,
    verify: area === "views" ? jest(CMS, `test/harness/build-${id}.test.tsx`) : jest(POSTGRES, "--config=test/harness/jest.config.cjs", `test/harness/build-${id}.test.ts`),
    ...rest,
});

export const BUILDS = [
    // ── Tables ───────────────────────────────────────────────────────────────────
    build(
        "support-tickets", "tables", "easy", "selection",
        "Add a `tickets` table for customer support. A ticket has a `subject` (3 to 120 characters), an optional `body`, a `status` " +
            "(`open`, `pending` or `closed`, starting `open`), a `requesterId` and a `createdAt`. Any signed-in person can open a ticket; " +
            "it is always theirs, whatever the request says, and they can see their own tickets and nobody else's. People with the role " +
            "`support` see every ticket and are the ones who change them. Only an `admin` can delete a ticket.",
    ),
    build(
        "stock-movements", "tables", "hard", "selection",
        "We need stock keeping. An `items` table with a `name` and `onHand`, the number in stock, which starts at 0; and a " +
            "`stock_movements` table with `itemId` (the item, a UUID like every id here) and an integer `quantity`, positive for goods in and " +
            "negative for goods out. Any signed-in person can read both, add items and record movements. Recording a movement updates the item's `onHand`; one that " +
            "would take it below zero is refused with a 4xx answer and leaves nothing behind. Nobody can set `onHand` directly, not on a new item either, and a " +
            "movement, once recorded, can never be edited or deleted, not even by an admin.",
    ),
    build(
        "product-catalog", "tables", "medium", "test",
        "Add a `products` table for our catalog: `sku` (required and unique; stored trimmed and in upper case however it is typed, and a duplicate " +
            "answers 409), `name`, `price` (required, never negative, with cents, read back as a number), `costPrice` (what we pay for it), `labels` (a list of " +
            "at most five texts, empty by default) and `status` (`draft`, `active` or `retired`, starting `draft`). The public sees active " +
            "products only. People with the role `buyer` see all of them and add and edit them. `costPrice` is shown to buyers and admins " +
            "and to nobody else. Invalid input answers 400.",
    ),
    build(
        "course-enrollment", "tables", "medium", "test",
        "Add `students` (integer ids the database assigns, a `name`) and `courses` (the same, a `title`). Every course has one teacher, who is one of our existing " +
            "`authors`: the relation is called `teacher`, the column `teacherId`, a course cannot be saved without one, and an author who still teaches a course " +
            "cannot be deleted. A course has many `students` and a student takes many courses, and each enrollment can carry an integer " +
            "`grade` that belongs to the enrollment and not to the student. Deleting a course drops its enrollments and keeps the students. " +
            "Anyone signed in can read both tables; admins manage them. `GET /api/data/courses/<id>?include=teacher,students` should return " +
            "a course with its teacher and its students.",
    ),
    build(
        "talent-search", "tables", "medium", "train",
        "Searching our `talents` table finds too little. Set up its search so that `?searchString=` looks through `fullName`, `skills`, `bio` and " +
            "the `certifications` answer inside `questionnaire`. It should understand English word forms (\"painted\" finds \"painting\"), and a " +
            "match in the name should rank above one in the biography when sorting by relevance. The `notes` inside `questionnaire` are private " +
            "remarks and must not be searchable.",
    ),
    build(
        "author-stats-view", "tables", "medium", "train",
        "I want to list our authors by how much they write. Add a read-only `author_stats` to the data API, computed by the database from " +
            "`authors` and `posts`, with one row per author: `authorId` (which identifies the row), `name`, and `posts`, the number of their " +
            "posts as a number, 0 included. It filters and sorts like any table. Whoever asks must only have those posts counted that they " +
            "are allowed to read themselves: a visitor who cannot see drafts must not learn from the count that there are any.",
    ),
    build(
        "page-slugs", "tables", "hard", "train",
        "Add a `pages` table (UUID ids) with a `title` and a `slug`. When a page is created without a slug it gets one from its title: lower case, accents " +
            "removed, everything that is not a letter or digit turned into single hyphens, none at either end (\"Café & Crème\" becomes `cafe-creme`). " +
            "If that slug is taken the page gets `-2`, then `-3`, and so on. A slug that is given is kept, and changing the title later does " +
            "not change the slug. Everyone can read pages; people with the role `editor` create, edit and delete them. A deleted page disappears for " +
            "readers but its row stays in the database so it can be brought back.",
    ),

    // ── Security ─────────────────────────────────────────────────────────────────
    build(
        "tenant-projects", "security", "medium", "train",
        "Our app has workspaces, and `workspace_members` (already in the schema) says who is in which. Add a `projects` table with a " +
            "`workspaceId` (text) and a `name`. People see, create, rename and delete the projects of the workspaces they are members of, and can do nothing " +
            "at all with the projects of others: not read them, not create one there, not move one of theirs into a workspace they are not in. Admins see everything.",
        { related: "membership" },
    ),
    build(
        "team-documents", "security", "hard", "train",
        "Teams keep documents. `team_members` (already in the schema) says who is in which team and whether they are a `member` or a " +
            "`manager` of it. Add a `documents` table with `teamId` (UUID), `title` and `confidential` (false unless said otherwise). Members of a team " +
            "can read its documents except the confidential ones. Managers of a team can read all of its documents and are the only ones " +
            "who create, edit and delete them, and they cannot hand a document to a team they do not manage. Nobody else sees anything, except admins, who see everything.",
        { related: "membership" },
    ),
    build(
        "audit-log", "security", "medium", "test",
        "Add an `audit_logs` table with an `action` (text), an `actorId` and a `createdAt`. Any registered user can add an entry; " +
            "anonymous guest sessions and visitors cannot. `actorId` is always the person making the request and `createdAt` the moment " +
            "the server received it, whatever the request claims. People with the role `auditor` can read the whole log; everyone else only the entries they are the actor of. Once written, an entry can never be " +
            "changed or deleted through the API by anyone, admins included.",
    ),
    build(
        "contact-masking", "security", "medium", "selection",
        "Add a `contacts` table: `name`, `email` (stored in lower case; something that is not an e-mail address answers 400), `iban` " +
            "and `riskScore` (an integer our jobs write). Any registered user can read contacts and add them; anonymous guest sessions see none. " +
            "People with the role `finance` and admins see the full `iban`; everybody else sees only its last four characters, as " +
            "`•••• 1332` (four bullets, a space, the four characters). The full value is what is stored. `riskScore` is never sent to any client, admins included.",
    ),

    // ── Functions ────────────────────────────────────────────────────────────────
    build(
        "order-stats-function", "functions", "medium", "test",
        "Add an endpoint `GET /api/functions/order-stats`, in `backend/functions/order-stats.ts`, that answers `{ \"count\": number, \"total\": number }`: how many " +
            "orders the caller can see and the sum of their `total`. `?status=paid` narrows it to one status. A customer gets the figures for " +
            "their own orders and an admin for everyone's, as the rules of the existing `orders` table say. Without a session it answers 401. Some customers have " +
            "thousands of orders and the figures must be exact.",
    ),
    build(
        "payment-webhook", "functions", "hard", "train",
        "Our payment provider will call `POST /api/functions/payment-webhook`; write it in `backend/functions/payment-webhook.ts`. The body is JSON, " +
            "`{ \"id\": \"evt_1\", \"type\": \"payment.succeeded\", \"amount\": 1200 }`, and the `x-signature` header is the hex HMAC-SHA256 of " +
            "the body with the secret in the environment variable `PAYMENTS_WEBHOOK_SECRET`. The provider has no account with us. A wrong or missing signature answers 401. A " +
            "`payment.succeeded` event is recorded in the existing `payments` table (`eventId`, `amount`) and answers 200. The provider sometimes delivers an event " +
            "twice; it must be recorded once and answered 200 each time. Other event types answer 200 and are not recorded.",
    ),
    build(
        "publish-post-function", "functions", "medium", "selection",
        "Editors publish posts through `POST /api/functions/publish-post/<id>`; write it in `backend/functions/publish-post.ts`. It moves a post of the " +
            "existing `posts` table from status `review` to `published` and answers `{ \"id\": <id>, \"status\": \"published\" }`, the id as stored. Only people with the role " +
            "`editor` or `admin` may call it: 401 without a session, 403 for others. It answers 404 for a post that does not exist, 409 for " +
            "one that is not in review, and 422 for one whose `content` is missing or blank; none of those change the post.",
    ),

    // ── Storage ──────────────────────────────────────────────────────────────────
    build(
        "user-files-storage", "storage", "medium", "test",
        "Set the rules for who may touch which uploaded file, in `backend/storage.ts`. Everyone has a private folder, `users/<their user id>/`, " +
            "in which they can upload, read, list and delete, and which nobody else but an admin can touch. Files under `public/` can be read by " +
            "anyone, signed in or not, and uploaded or deleted by people with the role `editor`. Nobody but an admin can do anything outside " +
            "those places, or list anything above their own folder.",
    ),
    build(
        "attachment-storage", "storage", "hard", "selection",
        "The `attachments` table (already in the schema) has one row per uploaded file: `storageKey` is the file's key in storage, `ownerId` whose it is, and " +
            "`sharedWith` the ids of the people it is shared with. Make file access follow it, in `backend/storage.ts`: the owner can read, replace " +
            "and delete the file, and the people it is shared with can only read it. A change to the row takes effect at once. A file that has no row, " +
            "or is not uploaded yet and has no row, is off limits to everyone but admins. Only admins can list files.",
    ),
    build(
        "avatar-column", "storage", "easy", "train",
        "Add a `profiles` table whose `id` is the user's id (text), with a required `displayName`, an `avatar` picture and a `gallery` of several pictures. The files " +
            "are uploaded to our storage, avatars under `avatars/` and gallery pictures under `gallery/`, and the row keeps their paths. An avatar is a PNG or JPEG of at most 1 KB, a gallery picture any " +
            "image of at most 2 KB, and the server refuses an upload for either column that breaks its limits. People can read and write their own " +
            "profile only.",
    ),

    // ── Cron ─────────────────────────────────────────────────────────────────────
    build(
        "expire-invitations-cron", "cron", "medium", "test",
        "Every night at 02:30 Madrid time, expire old invitations: every row of the existing `invitations` table that is still `pending` and whose `expiresAt` is " +
            "before the time the run was scheduled for becomes `expired`. There can be thousands. Write the job in `backend/crons/expire-invitations.ts` and " +
            "have it return `{ expired: <how many> }`.",
    ),
    build(
        "task-digest-cron", "cron", "hard", "train",
        "On weekdays at 08:00 Berlin time, e-mail everyone who has open tasks due. From the existing `tasks` table take those that are not " +
            "`done`, have an `assigneeEmail`, and whose `dueDate` is the day the run was scheduled for or earlier, and send each person one e-mail that lists the titles of " +
            "theirs in its HTML. Titles are typed by users. If one e-mail cannot be sent the others still go out, and the job's log names the address that " +
            "failed. Write it in `backend/crons/task-digest.ts`, returning `{ sent, failed }`, the number of e-mails of each.",
    ),

    // ── Custom views ─────────────────────────────────────────────────────────────
    build(
        "low-stock-view", "views", "medium", "selection",
        "Add a \"Low stock\" screen to the admin for people with the role `buyer` or `admin`. It lists the rows of the `products` table (`name`, `stock`, " +
            "`reorderLevel`, `discontinued`) whose stock is under their reorder level, the ones missing most first, leaving discontinued products out. " +
            "Each row has `data-testid=\"low-stock-row\"` and shows the product's name, how many are missing as its own text (\"10 short\"), and a button with the " +
            "accessible name \"Restock <name>\" that sets the stock to twice the reorder level. If saving fails, show the error's message to the user. With nothing " +
            "to list, say \"Everything is in stock\". Write it in `frontend/src/views/` and export an array `views` from `frontend/src/views/index.ts` that " +
            "registers it with the slug `low-stock`. The `products` table is on the server already; do not add it.",
    ),
    build(
        "duration-field", "views", "medium", "test",
        "The `lessons` table stores a lesson's length in its number column `minutes`, and editors want to read and type it as hours and minutes. Give the column a form field of its own: a " +
            "text input labelled with the property's name that shows 95 as `1:35`, and on leaving the input stores `2:05` as 125 and an empty input as null. Something that " +
            "is not a duration (`abc`, `1:75`) is dropped and the stored value shown again. It respects the form's disabled state and shows the " +
            "field's validation error. Lists show the same format, with \"—\" for no value. Register it for the column in `frontend/src/cms/lessons.tsx`, " +
            "exporting `lessonsCms`. The table is on the server already; do not add it, and leave the table's type out of the customization.",
        { related: "customize-table" },
    ),
    build(
        "shipping-tab", "views", "medium", "test",
        "Add a \"Shipping\" tab to the record page of the `orders` table (key `shipping`). It shows \"Order <id>\" and \"Status: <status>\" as two texts, and one button that moves the " +
            "order's `status` a step along packed, shipped, delivered: \"Mark as shipped\" on a packed order, \"Mark as delivered\" on a shipped one, none " +
            "after that. The button changes the open form, so it is saved with the rest of the record, and the tab reflects edits that are not " +
            "saved yet. A record that is read-only has no button. A new order that was never saved shows \"Save this order first\" instead. Register it " +
            "in `frontend/src/cms/orders.tsx`, exporting `ordersCms`. The table is on the server already; do not add it, and leave the table's type out of the customization.",
        { related: "customize-table" },
    ),
];
