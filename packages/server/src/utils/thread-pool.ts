/**
 * libuv's thread pool size: how many password hashes, image encodings, file
 * reads and host name lookups can actually run at once.
 */
export function threadPoolWidth(): number {
    const configured = Number(process.env.UV_THREADPOOL_SIZE);
    return Number.isInteger(configured) && configured > 0 ? configured : 4;
}
