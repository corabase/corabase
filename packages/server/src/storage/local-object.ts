/**
 * The two files local storage keeps for an object, its bytes and the metadata
 * beside them, read and replaced as one version.
 *
 * Each is replaced by a rename, and there is no rename of two files at once. A
 * reader in between had the bytes of one version and the type of the other.
 */
import type { Stats } from "node:fs";
import fsp, { type FileHandle } from "node:fs/promises";

/** What the metadata kept beside an object is named: `<key>.metadata.json`. */
export const METADATA_SUFFIX = ".metadata.json";

export interface LocalObjectVersion {
    stat: Stats;
    /** What the metadata file holds; empty for a file put there without one. */
    metadata: Record<string, unknown>;
}

/**
 * How long after a file arrived its metadata may still be on its way. Older
 * than that, it is a file somebody edited or copied in, and is read as it is.
 */
const ARRIVING_MS = 2_000;
const MAX_LOOKS = 10;

async function readMetadata(fullPath: string): Promise<Record<string, unknown> | undefined> {
    try {
        const parsed: unknown = JSON.parse(await fsp.readFile(`${fullPath}${METADATA_SUFFIX}`, "utf-8"));
        return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? { ...parsed } : {};
    } catch {
        return undefined;
    }
}

/** Whether `metadata` may be from before the file: an upload writes it last. */
function isBehind(metadata: Record<string, unknown> | undefined, stat: Stats): boolean {
    if (Math.abs(Date.now() - stat.ctimeMs) > ARRIVING_MS) return false;
    if (!metadata) return true;
    if (typeof metadata.size === "number" && metadata.size !== stat.size) return true;
    const written = typeof metadata.uploadedAt === "string" ? Date.parse(metadata.uploadedAt) : NaN;
    return Math.floor(stat.mtimeMs) > written;
}

/** Look at a file and its metadata until both are of the file that is there now. */
async function lookUntilSettled<T extends { stat: Stats }>(
    fullPath: string,
    look: () => Promise<T>,
    drop: (seen: T) => Promise<void>
): Promise<T & LocalObjectVersion> {
    for (let looks = 1; ; looks++) {
        const seen = await look();
        try {
            if (!seen.stat.isFile()) return { ...seen, metadata: {} };
            const metadata = await readMetadata(fullPath);
            const now = await fsp.stat(fullPath).catch(() => undefined);
            const settled = now?.ino === seen.stat.ino && now.mtimeMs === seen.stat.mtimeMs && !isBehind(metadata, seen.stat);
            if (settled || looks === MAX_LOOKS) return { ...seen, metadata: metadata ?? {} };
        } catch (error) {
            await drop(seen);
            throw error;
        }
        await drop(seen);
        await new Promise(resolve => setTimeout(resolve, looks));
    }
}

/** A file's size, times and metadata, of one version. Rejects as `stat` does. */
export function statLocalObject(fullPath: string): Promise<LocalObjectVersion> {
    return lookUntilSettled(fullPath, async () => ({ stat: await fsp.stat(fullPath) }), async () => undefined);
}

/**
 * The same for one of the many files of a listing: a file that has been there
 * a while costs a look at each of the two files and no second one.
 */
export async function listedLocalObject(fullPath: string): Promise<LocalObjectVersion> {
    const stat = await fsp.stat(fullPath);
    const metadata = await readMetadata(fullPath);
    return isBehind(metadata, stat) ? statLocalObject(fullPath) : { stat, metadata: metadata ?? {} };
}

/**
 * {@link statLocalObject} with the file open, for its bytes to be those described whatever is
 * uploaded meanwhile. The caller closes it. Rejects as `open` does.
 */
export function openLocalObject(fullPath: string): Promise<LocalObjectVersion & { file: FileHandle }> {
    return lookUntilSettled(fullPath, async () => {
        const file = await fsp.open(fullPath);
        try {
            return { file, stat: await file.stat() };
        } catch (error) {
            await file.close();
            throw error;
        }
    }, ({ file }) => file.close());
}

/** The stored type, or the default for a file without one. */
export function contentTypeOf({ metadata }: LocalObjectVersion): string {
    return typeof metadata.contentType === "string" && metadata.contentType !== "" ? metadata.contentType : "application/octet-stream";
}

/** The replacement each path is going through in this process. */
const changing = new Map<string, Promise<unknown>>();

/**
 * Run a change of both files alone among this process's changes of that path:
 * two uploads at once left the bytes of one with the type of the other, and a
 * delete took the metadata of the upload after it.
 */
export async function changeLocalObject<T>(fullPath: string, change: () => Promise<T>): Promise<T> {
    const before = changing.get(fullPath);
    const mine = before ? before.then(change, change) : change();
    changing.set(fullPath, mine);
    try {
        return await mine;
    } finally {
        if (changing.get(fullPath) === mine) changing.delete(fullPath);
    }
}
