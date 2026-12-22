/** What `supabase/config.toml` decides: which schemas requests reached, and the buckets. */
import { describe, expect, it } from "vitest";

import { readSupabaseConfig } from "./config-toml";

describe("readSupabaseConfig", () => {
    it("reads the served schemas, over several lines and past comments", () => {
        expect(readSupabaseConfig("[api]\nenabled = true\nschemas = [\n  \"public\", # \"private\"\n  'graphql_public',\n]\n").exposedSchemas).toEqual(["public", "graphql_public"]);
    });

    it("serves nothing when the API is off, whatever the list says", () => {
        expect(readSupabaseConfig("[api]\nenabled = false\nschemas = [\"public\"]\n").exposedSchemas).toEqual([]);
    });

    it("says nothing when the file does not", () => {
        expect(readSupabaseConfig("project_id = \"x\"\n")).toEqual({ exposeNewTables: true, buckets: [] });
    });

    it("reads that new tables are not exposed, and the buckets", () => {
        const config = readSupabaseConfig("[api]\nauto_expose_new_tables = false\n[storage.buckets.images]\npublic = true\nallowed_mime_types = [\"image/png\"]\n[storage.buckets.\"my docs\"]\n");
        expect(config.exposeNewTables).toBe(false);
        expect(config.buckets).toEqual([
            { id: "images", public: true, allowedMimeTypes: ["image/png"] },
            { id: "my docs", public: false, allowedMimeTypes: null }
        ]);
    });
});
