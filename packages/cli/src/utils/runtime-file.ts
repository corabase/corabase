import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

/**
 * A file of this package's `runtime/` directory, or null when it is not there.
 *
 * Published as files rather than compiled into `dist/`, because Node runs them
 * from disk. Found by walking up from wherever this module ended up (`src/` in
 * development, `dist/` in an install) to the directory that holds `runtime/`.
 */
export function resolveRuntimeFile(name: string): string | null {
    let dir = path.dirname(fileURLToPath(import.meta.url));
    for (let i = 0; i < 5; i++) {
        const candidate = path.join(dir, "runtime", name);
        if (fs.existsSync(candidate)) return candidate;
        const parent = path.dirname(dir);
        if (parent === dir) break;
        dir = parent;
    }
    return null;
}
