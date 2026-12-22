/**
 * The three things `supabase/config.toml` says that a migration needs: which
 * schemas the API serves, whether new tables are exposed, and the buckets.
 *
 * Reads the TOML the Supabase CLI writes (tables, strings, booleans, numbers,
 * arrays of strings), not all of TOML.
 */

/** What was read. */
export interface SupabaseConfig {
    /** `[api] schemas`; `[]` when the API is off, `undefined` when it does not say. */
    exposedSchemas?: string[];
    /** `[api] auto_expose_new_tables = false`. */
    exposeNewTables: boolean;
    /** `[storage.buckets.<id>]`. */
    buckets: { id: string; public: boolean; allowedMimeTypes: string[] | null }[];
}

type TomlValue = string | boolean | string[];

/** A line without its comment, a `#` inside a string left alone. */
function withoutComment(line: string): string {
    let quote: string | undefined;
    for (let i = 0; i < line.length; i++) {
        const char = line[i];
        if (quote) {
            if (char === "\\" && quote === "\"") i++;
            else if (char === quote) quote = undefined;
        } else if (char === "\"" || char === "'") quote = char;
        else if (char === "#") return line.slice(0, i);
    }
    return line;
}

const strings = (text: string): string[] => [...text.matchAll(/"((?:[^"\\]|\\.)*)"|'([^']*)'/g)].map(match => match[1] ?? match[2] ?? "");

function valueOf(text: string): TomlValue {
    const value = text.trim();
    if (value.startsWith("[")) return strings(value);
    if (value === "true" || value === "false") return value === "true";
    return strings(value)[0] ?? value;
}

/** Every `section.key`, sections as written with their quotes dropped. */
function readToml(text: string): Map<string, Map<string, TomlValue>> {
    const sections = new Map<string, Map<string, TomlValue>>();
    let section = "";
    let pending: { key: string; text: string } | undefined;
    const set = (key: string, value: string): void => {
        const entries = sections.get(section) ?? new Map<string, TomlValue>();
        entries.set(key, valueOf(value));
        sections.set(section, entries);
    };
    for (const raw of text.split(/\r?\n/)) {
        const line = withoutComment(raw).trim();
        if (pending) {
            pending.text += line;
            if (line.endsWith("]")) {
                set(pending.key, pending.text);
                pending = undefined;
            }
            continue;
        }
        const header = /^\[([^[\]]+)\]$/.exec(line);
        if (header) {
            section = header[1].replace(/["']/g, "").trim();
            if (!sections.has(section)) sections.set(section, new Map());
            continue;
        }
        const entry = /^["']?([\w-]+)["']?\s*=\s*(.*)$/.exec(line);
        if (!entry) continue;
        if (entry[2].startsWith("[") && !entry[2].endsWith("]")) pending = { key: entry[1], text: entry[2] };
        else set(entry[1], entry[2]);
    }
    return sections;
}

/** Read `config.toml`. */
export function readSupabaseConfig(text: string): SupabaseConfig {
    const sections = readToml(text);
    const api = sections.get("api");
    const schemas = api?.get("schemas");
    const exposed = api?.get("enabled") === false ? [] : Array.isArray(schemas) ? schemas : undefined;
    const buckets: SupabaseConfig["buckets"] = [];
    for (const [name, entries] of sections) {
        const id = /^storage\.buckets\.(.+)$/.exec(name)?.[1];
        if (id === undefined) continue;
        const types = entries.get("allowed_mime_types");
        buckets.push({ id, public: entries.get("public") === true, allowedMimeTypes: Array.isArray(types) && types.length > 0 ? types : null });
    }
    return { ...(exposed ? { exposedSchemas: exposed } : {}), exposeNewTables: api?.get("auto_expose_new_tables") !== false, buckets };
}
