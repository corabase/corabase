/**
 * Node has Web Locks of its own since version 24, and they are the process's:
 * the tabs and devices a test plays in one process would share them, and one it
 * closes in the middle of its work would hold its lock for ever. A test that
 * wants locks brings its own, so the suite says the same on every Node.
 */
const node = (globalThis as { navigator?: object }).navigator;
if (node && "locks" in node) {
    Object.defineProperty(node, "locks", { value: undefined, configurable: true, writable: true });
}
