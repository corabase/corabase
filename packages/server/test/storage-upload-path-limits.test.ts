import { describe, it, expect, beforeEach, afterEach } from "@jest/globals";
/**
 * A property's `maxSize` and `acceptedFiles` hold for every upload into its
 * storage path — not only for an upload that names the property.
 *
 * The server checked a property's limits only when the request said which
 * property the file was for (`collection` + `property`). The panel never said,
 * and a direct caller simply leaves the fields out — so the rule the docs call
 * "enforced by the server" was enforced for nobody. A property's `storagePath`
 * is where its files go; it is now also the server-side rule that carries its
 * limits, whichever door the upload comes through.
 */
import * as fs from "fs";
import * as path from "path";
import * as os from "os";
import { Hono } from "hono";
import { col, defineTable, json } from "@corabase/types";
import { compileTables } from "@corabase/common";
import { HonoEnv } from "../src/api/types";
import { errorHandler } from "../src/api/errors";
import { fakeBootstrapper, idleServer } from "./helpers/server-b-fakes";
import { signedInEditor } from "./helpers/server-b-g3-auth";
import { LocalStorageController } from "../src/storage/LocalStorageController";
import { DefaultStorageRegistry } from "../src/storage/storage-registry";
import { createStorageRoutes } from "../src/storage/routes";
import {
    createUploadConstraintResolver,
    createUploadPathResolver
} from "../src/storage/column-limits";

const postsDef = defineTable("posts", {
    columns: {
        id: col.serial().primaryKey(),
        cover: col.storage({ path: "covers", maxBytes: 1024, accept: ["image/*"] }),
        avatar: col.storage({ path: "users/{entityId}/avatar", accept: ["image/*"] }),
        badge: col.storage({ path: "badges/{id}", accept: ["image/*"] }),
        gallery: col.storage({ path: "shared", accept: ["image/*"] }).multiple(),
        attachment: col.storage({ path: "shared", accept: [".pdf"] }),
        logo: col.storage({ path: "logos", public: true, accept: ["image/*"] }),
        clip: col.storage({ path: "clips", source: "media", accept: ["video/*"] }),
        nested: col.jsonb(json.object({ scan: json.storage({ path: "{path}/scans", accept: [".pdf"] }) })),
        loose: col.storage({ path: "loose" }),
        photo: col.storage({ path: "mixed", accept: ["image/*"], maxBytes: 1024 }),
        anything: col.storage({ path: "mixed" }),
        // Limitless too, and its path could be read as any folder at all.
        document: col.storage({ path: "{path}" })
    },
    rls: "admin-only"
});
const [posts] = compileTables([postsDef]);

describe("createUploadPathResolver", () => {
    const rules = createUploadPathResolver([posts]);
    const sources = (storageId: string, key: string) => rules(storageId, key).map(c => c.source).sort();

    it("matches a file directly under a property's storage path", () => {
        expect(sources("(default)", "covers/abc_a.png")).toEqual(["posts.cover"]);
    });

    it("does not match the path itself, a deeper key, or a sibling", () => {
        expect(sources("(default)", "covers")).toEqual([]);
        expect(sources("(default)", "covers/x/a.png")).toEqual([]);
        expect(sources("(default)", "coversheet/a.png")).toEqual([]);
    });

    it("reads a placeholder as one segment, and {path} as one or more of them", () => {
        expect(sources("(default)", "users/42/avatar/a.png")).toEqual(["posts.avatar"]);
        expect(sources("(default)", "users/42/other/a.png")).toEqual([]);
        // `{id}`, the record's id, as the panel fills it in — `{entityId}` too.
        expect(sources("(default)", "badges/42/a.png")).toEqual(["posts.badge"]);
        expect(sources("(default)", "posts/7/comments/scans/a.pdf")).toEqual(["posts.nested.scan"]);
    });

    it("returns every property sharing a path", () => {
        expect(sources("(default)", "shared/a.pdf")).toEqual(["posts.attachment", "posts.gallery"]);
    });

    it("puts a public property's rule under the public prefix", () => {
        expect(sources("(default)", "public/logos/a.png")).toEqual(["posts.logo"]);
        expect(sources("(default)", "logos/a.png")).toEqual([]);
    });

    it("applies a property's rule on its own storage source only", () => {
        expect(sources("media", "clips/a.mp4")).toEqual(["posts.clip"]);
        expect(sources("(default)", "clips/a.mp4")).toEqual([]);
        expect(sources("media", "covers/a.png")).toEqual([]);
    });

    it("has no rule for a column with no limits", () => {
        expect(sources("(default)", "loose/a.exe")).toEqual([]);
    });

    it("has no rule for a path a column with no limits shares", () => {
        expect(sources("(default)", "mixed/a.exe")).toEqual([]);
        // On its own source only.
        expect(sources("media", "mixed/a.exe")).toEqual([]);
    });
});

describe("a column's claim on a key is weighed by how well its path names it", () => {
    const image = { accept: ["image/*"] };
    const claimed = (columns: Parameters<typeof defineTable>[1]["columns"], ...others: ReturnType<typeof defineTable>[]) => {
        const users = defineTable("users", { columns: { id: col.serial().primaryKey(), ...columns }, rls: "admin-only" });
        const rules = createUploadPathResolver(compileTables([users, ...others]));
        return (key: string) => rules("(default)", key).map(c => c.source).sort();
    };

    it("puts the column's own key in {propertyKey}", () => {
        const at = claimed({
            avatar: col.storage({ path: "users/{id}/{propertyKey}", ...image }),
            badge: col.storage({ path: "users/{id}/{propertyKey}", accept: ["image/*", ".pdf"] }),
            anything: col.storage({ path: "users/{id}/{propertyKey}" })
        });
        expect(at("users/1/avatar/a.exe")).toEqual(["users.avatar"]);
        expect(at("users/1/badge/a.exe")).toEqual(["users.badge"]);
        expect(at("users/1/anything/a.exe")).toEqual([]);
    });

    it("reads {propertyKey} of an item, a field and a block as the panel writes it", () => {
        const at = claimed({
            gallery: col.storage({ path: "u/{propertyKey}", ...image }).multiple(),
            seo: col.jsonb(json.object({
                image: json.storage({ path: "u/{propertyKey}", ...image }),
                file: json.storage({ path: "u/{propertyKey}" })
            })),
            blocks: col.jsonb(json.array(json.oneOf({ picture: json.storage({ path: "u/{propertyKey}", ...image }), text: json.string() })))
        });
        expect(at("u/gallery/a.exe")).toEqual(["users.gallery"]);
        expect(at("u/gallery.0/a.exe")).toEqual(["users.gallery"]);
        expect(at("u/seo.image/a.exe")).toEqual(["users.seo.image"]);
        expect(at("u/seo.file/a.exe")).toEqual([]);
        expect(at("u/blocks.2.value/a.exe")).toHaveLength(1);
        expect(at("u/blocks[2].value/a.exe")).toHaveLength(1);
    });

    it.each(["users/{id}/{rand}", "users/{id}/{entityId}", "users/{id}/{file.name}", "users/{id}/{file.ext}", "users/{file.type}", "{id}/{rand}/{rand}"])(
        "does not let a column with no limits at %s lift those of a folder named outright", (path) => {
            const at = claimed({ avatar: col.storage({ path: "users/{id}/avatar", ...image }), anything: col.storage({ path }) });
            expect(at("users/1/avatar/a.exe")).toEqual(["users.avatar"]);
            expect(at("users/1/other/a.exe")).toEqual([]);
        });

    it("does not let one placeholder's looser limits stand in for a folder named outright", () => {
        const at = claimed({
            avatar: col.storage({ path: "users/{id}/avatar", ...image }),
            document: col.storage({ path: "users/{id}/{rand}", accept: [".exe"] })
        });
        expect(at("users/1/avatar/a.exe")).toEqual(["users.avatar"]);
        expect(at("users/1/x7f3a/a.exe")).toEqual(["users.document"]);
    });

    it("keeps a table's {path} limits from another table's looser ones", () => {
        const at = claimed(
            { avatar: col.storage({ path: "{path}/images", ...image }) },
            defineTable("files", { columns: { id: col.serial().primaryKey(), any: col.storage({ path: "{path}/images", accept: [".exe"] }) }, rls: "admin-only" })
        );
        expect(at("users/images/a.exe")).toEqual(["users.avatar"]);
        expect(at("files/images/a.exe")).toEqual(["files.any"]);
        // A relation may go by any name, so a path no table's own slug ends keeps both.
        expect(at("teams/1/members/images/a.exe")).toEqual(["files.any", "users.avatar"]);
    });

    it("keeps the limits when neither path names the key better", () => {
        const at = claimed({ avatar: col.storage({ path: "{id}/avatar", ...image }), anything: col.storage({ path: "shared/{id}" }) });
        expect(at("shared/avatar/a.exe")).toEqual(["users.avatar"]);
    });

    it("lifts them where two columns' paths come to the same", () => {
        const at = claimed({ avatar: col.storage({ path: "users/{id}", ...image }), anything: col.storage({ path: "users/{entityId}" }) });
        expect(at("users/1/a.exe")).toEqual([]);
    });
});

describe("every upload door holds a file to the rule of the path it lands in", () => {
    let app: Hono<HonoEnv>;
    let root: string;

    beforeEach(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), "corabase-storage-path-limits-"));
        app = new Hono<HonoEnv>();
        app.onError(errorHandler);
        app.route("/api/storage", createStorageRoutes({
            registry: DefaultStorageRegistry.create({
                "(default)": new LocalStorageController({ type: "local", basePath: path.join(root, "a") }),
                media: new LocalStorageController({ type: "local", basePath: path.join(root, "b") })
            }),
            requireAuth: false,
            uploadConstraints: createUploadConstraintResolver([posts]),
            uploadPathConstraints: createUploadPathResolver([posts])
        }));
    });

    afterEach(() => {
        fs.rmSync(root, { recursive: true, force: true });
    });

    const upload = (key: string, body: Blob, extra: Record<string, string> = {}) => {
        const form = new FormData();
        form.append("file", body, key.split("/").pop()!);
        form.append("key", key);
        for (const [k, v] of Object.entries(extra)) form.append(k, v);
        return app.request("/api/storage/upload", { method: "POST", body: form });
    };
    const exe = () => new Blob(["MZ"], { type: "application/x-msdownload" });
    const png = (size = 10) => new Blob(["x".repeat(size)], { type: "image/png" });

    it("refuses a file a property would not accept, with no property named", async () => {
        const refused = await upload("covers/abc_payload.exe", exe());
        expect(refused.status).toBe(400);
        expect(await refused.json()).toMatchObject({ error: { code: "STORAGE_FILE_TYPE_REFUSED" } });

        const tooBig = await upload("covers/abc_big.png", png(2048));
        expect(tooBig.status).toBe(413);
        expect(await tooBig.json()).toMatchObject({ error: { code: "STORAGE_FILE_TOO_LARGE" } });

        expect((await upload("covers/abc_ok.png", png())).status).toBe(201);
    });

    it("leaves a path no property claims to the global cap", async () => {
        expect((await upload("elsewhere/payload.exe", exe())).status).toBe(201);
    });

    it("accepts a file any of the properties sharing a path would take", async () => {
        expect((await upload("shared/a.pdf", new Blob(["%PDF"], { type: "application/pdf" }))).status).toBe(201);
        expect((await upload("shared/a.png", png())).status).toBe(201);
        expect((await upload("shared/a.exe", exe())).status).toBe(400);
    });

    it("accepts any file where a column with no limits puts its own", async () => {
        const pdf = () => new Blob(["%PDF".repeat(1024)], { type: "application/pdf" });
        expect((await upload("mixed/a.pdf", pdf(), { collection: "posts", property: "anything" })).status).toBe(201);
        expect((await upload("mixed/b.pdf", pdf())).status).toBe(201);
        // An upload that says it is for the column with limits is held to them.
        expect((await upload("mixed/c.pdf", pdf(), { collection: "posts", property: "photo" })).status).toBe(413);
    });

    it("is not widened by naming a looser property", async () => {
        // `loose` declares no limits. Naming it must not unlock the cover path.
        const res = await upload("covers/abc_payload.exe", exe(), { collection: "posts", property: "loose" });
        expect(res.status).toBe(400);
    });

    it("holds a named source's property to its source", async () => {
        const toMedia = await upload("clips/a.exe", exe(), { storageId: "media" });
        expect(toMedia.status).toBe(400);
        // The same key on the default source is not the clip property's path.
        expect((await upload("clips/a.exe", exe())).status).toBe(201);
    });

    it("refuses the resumable upload at creation, before the first chunk", async () => {
        const b64 = (s: string) => Buffer.from(s).toString("base64");
        const create = (key: string, type: string) => app.request("/api/storage/tus", {
            method: "POST",
            headers: {
                "Tus-Resumable": "1.0.0",
                "Upload-Length": "10",
                "Upload-Metadata": `key ${b64(key)},filetype ${b64(type)}`
            }
        });

        expect((await create("covers/abc_payload.exe", "application/x-msdownload")).status).toBe(400);
        expect((await create("covers/abc_ok.png", "image/png")).status).toBe(201);
    });
});

describe("a booted backend", () => {
    it("holds uploads to the storage paths of the collections it serves", async () => {
        const { initializeCorabaseBackend } = await import("../src/init");
        const root = fs.mkdtempSync(path.join(os.tmpdir(), "corabase-storage-path-limits-boot-"));
        const originalNodeEnv = process.env.NODE_ENV;
        process.env.NODE_ENV = "development";
        try {
            const app = new Hono<HonoEnv>();
            await initializeCorabaseBackend({
                app,
                server: idleServer(),
                tables: [postsDef],
                bootstrappers: [fakeBootstrapper()],
                auth: signedInEditor(),
                storage: { type: "local", basePath: root }
            });

            const form = new FormData();
            form.append("file", new Blob(["MZ"], { type: "application/x-msdownload" }), "payload.exe");
            form.append("key", "covers/abc_payload.exe");
            const res = await app.request("/api/storage/upload", { method: "POST", body: form });

            expect(res.status).toBe(400);
            expect(await res.json()).toMatchObject({ error: { code: "STORAGE_FILE_TYPE_REFUSED" } });
        } finally {
            process.env.NODE_ENV = originalNodeEnv;
            fs.rmSync(root, { recursive: true, force: true });
        }
    });
});
