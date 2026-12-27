/**
 * Loaded with `node --import` into the driver's CLI, which reads Drizzle's two
 * hundred files on every command and every schema save. See `spawnDriverCli`.
 */
import { installEsmResolveCache } from "@corabase/server/esm-resolve-cache";

installEsmResolveCache();
