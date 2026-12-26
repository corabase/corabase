/** @jest-environment node */
/**
 * A disk with no room left. Every write path of local storage and of the
 * resumable uploads answers `507 STORAGE_FULL` and leaves nothing half-made.
 */
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { jest } from "@jest/globals";
import { LocalStorageController } from "../src/storage/LocalStorageController";
import { createStorageRoutes } from "../src/storage/routes";

let scratch: string;
let app: ReturnType<typeof createStorageRoutes>;
let controller: LocalStorageController;

const noRoom = () => Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" });

beforeEach(() => {
    scratch = fs.mkdtempSync(path.join(os.tmpdir(), "disk-full-"));
    controller = new LocalStorageController({ type: "local", basePath: scratch });
    app = createStorageRoutes({ controller, requireAuth: false });
});

afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(scratch, { recursive: true, force: true });
});

const stored = () => fs.readdirSync(path.join(scratch, "default")).sort();

async function expectFull(res: Response): Promise<void> {
    const body = await res.text();
    expect(res.status).toBe(507);
    expect(JSON.parse(body)).toMatchObject({ error: { code: "STORAGE_FULL" } });
    expect(body).not.toMatch(/ENOSPC|disk-full-/);
}

describe("local storage", () => {
    it("answers 507 STORAGE_FULL for an upload the disk has no room for", async () => {
        const createWriteStream = fs.createWriteStream;
        jest.spyOn(fs, "createWriteStream").mockImplementation((file, options) => {
            const stream = createWriteStream(file, options);
            stream._write = (_chunk, _encoding, done) => done(noRoom());
            return stream;
        });
        const form = new FormData();
        form.set("file", new File(["hello"], "a.txt"));
        form.set("key", "a.txt");

        await expectFull(await app.request("/upload", { method: "POST", body: form }));

        expect(stored()).toEqual([]);
    });

    it("leaves no object behind when its metadata cannot be written", async () => {
        // JSON has no BigInt: the object's bytes are written, its metadata is not.
        const refused = controller.putObject({ file: new File(["new"], "a.txt"), key: "a.txt", metadata: { n: 1n } });

        await expect(refused).rejects.toThrow();
        expect(stored()).toEqual([]);
    });

    it("keeps the object it would have replaced, with its metadata", async () => {
        await controller.putObject({ file: new File(["old"], "a.txt", { type: "text/plain" }), key: "a.txt" });

        await expect(controller.putObject({ file: new File(["new"], "a.txt"), key: "a.txt", metadata: { n: 1n } })).rejects.toThrow();

        const kept = await controller.getObject("a.txt");
        expect(await kept!.text()).toBe("old");
        expect(kept!.type).toBe("text/plain");
        expect(stored()).toEqual(["a.txt", "a.txt.metadata.json"]);
    });
});

describe("a resumable upload", () => {
    const create = () => app.request("/tus", {
        method: "POST",
        headers: { "Upload-Length": "8", "Upload-Metadata": `key ${Buffer.from("film").toString("base64")}` }
    });
    const patch = (at: string, offset: number, body: string) => app.request(at, {
        method: "PATCH", body, headers: { "Upload-Offset": String(offset), "Content-Type": "application/offset+octet-stream" }
    });

    /** The next chunk is written `fits` bytes long, and then the disk is full — as Linux does it. */
    function diskTakes(fits: number): void {
        const open = fsp.open;
        jest.spyOn(fsp, "open").mockImplementation(async (...args) => {
            const handle = await open(...args);
            const write = handle.write.bind(handle);
            let room = fits;
            Object.defineProperty(handle, "write", {
                value: async (bytes: Uint8Array, from: number, length: number, position: number) => {
                    if (room === 0) throw noRoom();
                    const taken = Math.min(room, length);
                    room -= taken;
                    return write(bytes, from, taken, position);
                }
            });
            return handle;
        });
    }

    it("resumes after the bytes that fitted, and stores the client's file, not zeros", async () => {
        const at = (await create()).headers.get("location")!;
        diskTakes(3);

        await expectFull(await patch(at, 0, "abcdefgh"));
        const asked = await app.request(at, { method: "HEAD" });
        expect(asked.headers.get("upload-offset")).toBe("3");

        jest.restoreAllMocks();
        expect((await patch(at, 3, "defgh")).status).toBe(204);
        expect(await (await controller.getObject("film"))!.text()).toBe("abcdefgh");
    });

    it("is refused at creation, with nothing left of it, when there is no room for its record", async () => {
        const writeFile = fsp.writeFile;
        jest.spyOn(fsp, "writeFile").mockImplementation(async (file, ...rest) => {
            if (String(file).endsWith(".json")) throw noRoom();
            return writeFile(file, ...rest);
        });

        await expectFull(await create());

        expect(fs.readdirSync(path.join(scratch, ".tus-uploads"))).toEqual([]);
    });
});
