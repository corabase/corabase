/**
 * The half-written files a server killed in the middle of an upload leaves in
 * local storage. No listing shows them, and they keep a folder from being
 * removed.
 */
import fsp from "node:fs/promises";
import path from "node:path";
import { logger } from "../utils/logger";

/** How a write in progress ends, `.upload.<uuid>.partial`, beside its target. */
export const PARTIAL_SUFFIX = ".partial";

/** Whether a name is a write in progress: ours, before 0.43 too (`.<name>.<uuid>.partial`), and refused as a key. */
export const isPartialWrite = (name: string): boolean => /^\..+\.[0-9a-f-]{36}\.partial$/.test(name);

/**
 * How long nothing was written to one before it is taken for abandoned. An
 * upload that is running writes to its file, whichever server on the folder is
 * receiving it.
 */
const ABANDONED_AFTER_MS = 24 * 60 * 60 * 1000;

/** Remove them under `root`, a folder at a time. Nothing here fails the upload that started it. */
async function removeAbandonedWrites(root: string): Promise<void> {
    const folders = [root];
    let removed = 0;
    for (let folder = folders.pop(); folder !== undefined; folder = folders.pop()) {
        try {
            for await (const entry of await fsp.opendir(folder)) {
                const full = path.join(folder, entry.name);
                if (entry.isDirectory()) {
                    folders.push(full);
                } else if (entry.isFile() && isPartialWrite(entry.name)
                    && Date.now() - (await fsp.stat(full)).mtimeMs > ABANDONED_AFTER_MS) {
                    await fsp.unlink(full);
                    removed++;
                }
            }
        } catch {
            // The folder or the file went meanwhile, or is not ours to read.
        }
    }
    if (removed > 0) logger.info(`[storage] Removed ${removed} half-written file(s) an interrupted upload had left`, { root });
}

const lastLooked = new Map<string, number>();

/** Look for them under `root` in the background, once a day at most, and not at all on a server nobody uploads to. */
export function sweepAbandonedWrites(root: string): void {
    const last = lastLooked.get(root);
    if (last !== undefined && Date.now() - last < ABANDONED_AFTER_MS) return;
    lastLooked.set(root, Date.now());
    void removeAbandonedWrites(root);
}
