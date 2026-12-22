import type { AdminRow } from "@corabase/cms-types";

/**
 * The value a multi-select picker's records stand for, where a record the
 * field already held keeps the reference or relation it was held by. The
 * picker knows a held row it could not read by its id alone, so one built
 * from it would lose what the held value says about the row.
 */
export function keepHeld<T extends { id: string | number }>(
    held: readonly T[],
    entities: readonly AdminRow<Record<string, unknown>>[],
    build: (entity: AdminRow<Record<string, unknown>>) => T
): T[] {
    const heldById = new Map(held.map(value => [String(value.id), value]));
    return entities.map(entity => heldById.get(String(entity.id)) ?? build(entity));
}
