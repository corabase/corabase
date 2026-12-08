/**
 * The agent skills' URIs from before the rename to Corabase.
 *
 * The skills were `rebase-<name>` and are `corabase-<name>`; the changelog
 * promises `skill://rebase-<name>/…` still resolves. The hosted `/mcp` maps it
 * in its own catalog (`currentSkillUri` in `@corabase/server`'s
 * `mcp/mcp-skills.ts`, the same rule as here). This server serves the SDK's
 * catalog, which answers only the URIs it lists, so the old ones are read
 * here: through the same storage, checked against the same published digest,
 * and never listed.
 *
 * `skills/get` under an old URI is not served: the SDK refuses an entry whose
 * URI differs from the one asked for, and the entry is the current one.
 */
import { createHash } from "node:crypto";
import { McpServer, ResourceNotFoundError, ResourceTemplate } from "@modelcontextprotocol/server";
import type { SkillCatalog, SkillFiles, SkillResourceEntry } from "@modelcontextprotocol/server/ext/skills";

const BASE_URI = "skill://";
const LEGACY_PREFIX = `${BASE_URI}rebase-`;
const CURRENT_PREFIX = `${BASE_URI}corabase-`;

/** `skill://rebase-basics/…` as the skill is named now, `skill://corabase-basics/…`; any other URI unchanged. */
export function currentSkillUri(uri: string): string {
    return uri.startsWith(LEGACY_PREFIX) ? `${CURRENT_PREFIX}${uri.slice(LEGACY_PREFIX.length)}` : uri;
}

/** The storage each catalog was built from, so an old URI reads the same files. */
const catalogFiles = new WeakMap<SkillCatalog, SkillFiles>();

/** Record the storage `catalog` reads, for {@link registerLegacySkillUris}. */
export function rememberSkillFiles(catalog: SkillCatalog, files: SkillFiles): void {
    catalogFiles.set(catalog, files);
}

/** The SDK's MIME types for skill files (`mimeTypeFor` in its catalog), so an old URI answers the same type. */
const MIME_BY_EXTENSION: Readonly<Record<string, string>> = {
    md: "text/markdown",
    markdown: "text/markdown",
    txt: "text/plain",
    json: "application/json",
    yaml: "application/yaml",
    yml: "application/yaml",
    py: "text/x-python",
    sh: "application/x-sh",
    bash: "application/x-sh",
    js: "text/javascript",
    mjs: "text/javascript",
    ts: "text/typescript",
    html: "text/html",
    css: "text/css",
    csv: "text/csv",
    xml: "application/xml",
    svg: "image/svg+xml",
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    gif: "image/gif",
    webp: "image/webp",
    pdf: "application/pdf"
};

function mimeTypeOf(path: string): string {
    const name = path.slice(path.lastIndexOf("/") + 1);
    const dot = name.lastIndexOf(".");
    if (dot <= 0) return "application/octet-stream";
    return MIME_BY_EXTENSION[name.slice(dot + 1).toLowerCase()] ?? "application/octet-stream";
}

function publishedFile(catalog: SkillCatalog, uri: string): SkillResourceEntry | undefined {
    for (const skill of catalog.entries) {
        if (!Array.isArray(skill.resources)) continue;
        const found = skill.resources.find((resource) => resource.uri === uri);
        if (found) return found;
    }
    return undefined;
}

/**
 * Serve `skill://rebase-<name>/…` on `mcp` as the file the catalog publishes
 * at `skill://corabase-<name>/…`. Registered before the catalog attaches, so
 * this template is matched ahead of the catalog's `skill://{+path}`. Only a
 * URI the catalog publishes is read, so nothing outside its files is reachable.
 */
export function registerLegacySkillUris(mcp: McpServer, catalog: SkillCatalog): void {
    const files = catalogFiles.get(catalog);
    if (!files) return;
    mcp.registerResource(
        "skills-legacy",
        new ResourceTemplate(`${LEGACY_PREFIX}{+path}`, { list: undefined }),
        { description: "Pre-rename name of skill://corabase-{path}" },
        async (uri) => {
            const requested = uri.href;
            const current = currentSkillUri(requested);
            const entry = publishedFile(catalog, current);
            if (!entry) throw new ResourceNotFoundError(requested);
            const path = current.slice(BASE_URI.length);
            const bytes = await files.read(path);
            const digest = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
            if (bytes.byteLength !== entry.size || digest !== entry.digest) {
                throw new Error(`${requested} changed since the skills catalog was loaded`);
            }
            const mimeType = mimeTypeOf(path);
            let text: string | undefined;
            try {
                text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
            } catch {
                text = undefined;
            }
            return {
                contents: [text !== undefined
                    ? { uri: requested, mimeType, text }
                    : { uri: requested, mimeType, blob: Buffer.from(bytes).toString("base64") }]
            };
        }
    );
}
