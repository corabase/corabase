/**
 * `@corabase/plugin-review/server` — the review function and the store it
 * keeps proposals in.
 *
 * Register the function under the name your configuration uses (`review` by
 * default), and agents propose through it while reviewers decide in the admin
 * panel:
 *
 * ```ts
 * // functions/review.ts
 * import { reviewFunction } from "@corabase/plugin-review/server";
 * import { review } from "../review";
 *
 * export default reviewFunction(review);
 * ```
 *
 * @module
 */
export { reviewFunction } from "./function";
export type { ReviewFunctionOptions, ReviewToolsOptions } from "./function";
export type { RowReader } from "./service";
export { reviewTools } from "./mcp";
export { createStagedChangeStore, isStagedChangeId } from "./store";
export type { NewStagedChange, SqlExecutor, StagedChangeFilter, StagedChangeStore, StoredChange } from "./store";
export * from "../config";
