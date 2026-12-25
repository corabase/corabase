/**
 * Somebody else's database, adopted: hand-written DDL run on an in-process
 * Postgres (PGlite), read and written out as `cora schema introspect` does,
 * and what it wrote evaluated, compiled and planned.
 */
import { PGlite } from "@electric-sql/pglite";
import { compileSchema, type CompiledSchema } from "@corabase/common";

import { parseCheckConstraints } from "../../src/schema/introspect-db-constraints";
import { buildTablesMap, generateSchemaModules, type SchemaGeneration, type SchemaMetadata } from "../../src/schema/introspect-db-logic";
import { readSchemaMetadata } from "../../src/schema/introspect-db-queries";
import { classifyTables } from "../../src/schema/introspect-db-structure";
import { planSchema } from "../../src/schema/plan/plan-schema";
import type { SchemaPlan } from "../../src/schema/plan/types";
import { evaluateSchemaModules } from "./introspect-generation";

export const queryable = (db: PGlite) => ({
    query: async <T = unknown>(sql: string, params?: unknown[]) => ({ rows: (await db.query<T>(sql, params)).rows })
});

export interface AdoptedDatabase {
    metadata: SchemaMetadata;
    generation: SchemaGeneration;
    /** The file written for a table; throws when there is none. */
    file: (table: string) => string;
    /** The files compiled, as `db push` and the boot read them. */
    compiled: CompiledSchema;
    plan: SchemaPlan;
}

/** Introspect what `db` holds, and compile and plan what was written. */
export async function introspectAndPlan(db: PGlite, schema = "public"): Promise<AdoptedDatabase> {
    const metadata = await readSchemaMetadata(queryable(db), schema, { forGeneration: true });
    const generation = generateSchemaModules({
        metadata,
        classifications: classifyTables(metadata, buildTablesMap(metadata.tables, metadata.columns, metadata.pks, metadata.fks)),
        checkFacts: parseCheckConstraints(metadata.checks)
    });
    const compiled = compileSchema(evaluateSchemaModules(generation.tables.map(table => table.schemaModule)));
    return {
        metadata,
        generation,
        file: name => {
            const found = generation.tables.find(table => table.table === name);
            if (!found) throw new Error(`introspection wrote no file for "${name}"`);
            return found.schemaModule;
        },
        compiled,
        plan: planSchema(compiled, { databaseExtensions: [] })
    };
}
