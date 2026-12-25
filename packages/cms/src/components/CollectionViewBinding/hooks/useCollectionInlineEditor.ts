import { useCallback, useMemo, useRef } from "react";
import { getIn, setIn } from "@corabase/forms";
import { CorabaseContext, AdminCollection, CorabaseData } from "@corabase/cms-types";
import { OnCellValueChange, saveRowWithCallbacks, SaveRowWithCallbacksProps, UniqueFieldValidator } from "@corabase/app";

interface ColumnSave {
    /** The row as this save leaves it. */
    row: Promise<Record<string, unknown>>;
    /** It sends the whole column as it was edited: nothing before it is needed. */
    whole: boolean;
}

export interface UseCollectionInlineEditorParams<M extends Record<string, unknown>> {
    path: string;
    collection: AdminCollection<M>;
    dataClient: CorabaseData;
    context: CorabaseContext;
}

export function useCollectionInlineEditor<M extends Record<string, unknown>>({
    path,
    collection,
    dataClient,
    context
}: UseCollectionInlineEditorParams<M>) {

    // Unique field validator (ported from CollectionViewBinding)
    const uniqueFieldValidator: UniqueFieldValidator = useCallback(
        async ({ name, value, property, rowId: entityId }: Parameters<UniqueFieldValidator>[0]) => {
            const accessor = dataClient.table(path);
            const res = await accessor.find({
                where: { [name]: ["==", value] }
            });

            const conflictingEntities = res.data;
            const isUnique = conflictingEntities.length === 0 ||
                (conflictingEntities.length === 1 && conflictingEntities[0].id === entityId);

            return isUnique;
        },
        [path, dataClient]
    );

    /** The last save of each column that has not landed. */
    const saves = useRef(new Map<string, ColumnSave>());

    /**
     * Each map or list as it was last stored, and the row it was edited in. The
     * row is read again only a while after a save has landed.
     */
    const landed = useRef(new Map<string, { row: unknown; column: unknown }>());

    // Partial update payload builder: the edited column, whole.
    //
    // A cell can address a key *inside* a column — `address.street` for a map
    // with `spreadChildren`, `tags[1]` for an array item — but the column is
    // what the database stores and what an update replaces. Sending
    // `{ address: { street } }` erased every other key of the map, so the edit
    // is applied to the row's current value and the whole top-level value is
    // sent.
    //
    // The saves of one column go one after another. Two of them on their way at
    // once could be stored in the other order, and the later one was built from
    // the row as it was before the first. One still waiting when a newer one
    // replaces it is not sent.
    const onValueChange: OnCellValueChange<any, any> = useCallback(({
        value,
        propertyKey,
        onValueUpdated,
        setError,
        data: entity
    }) => {
        if (!entity) return;

        const column = propertyKey.split(/[.[]/)[0];
        const key = JSON.stringify([entity.path ?? path, entity.id, column]);

        const save = async (row: Record<string, unknown>): Promise<Record<string, unknown>> => {
            const columnValue = getIn(setIn(row, propertyKey, value), column);
            const saveProps: SaveRowWithCallbacksProps<Record<string, unknown>> = {
                path: entity.path ?? path,
                entityId: entity.id,
                values: { [column]: columnValue },
                previousValues: entity.values,
                collection,
                status: "existing"
            };

            let storedColumn = columnValue;
            await saveRowWithCallbacks({
                ...saveProps,
                collection,
                data: dataClient,
                context,
                afterSave: (saved) => {
                    setError(undefined);
                    storedColumn = getIn(saved.values, column) ?? columnValue;
                    onValueUpdated(getIn(saved.values, propertyKey));
                },
                afterSaveError: (e: Error) => {
                    console.error("Save failure");
                    console.error(e);
                    setError(e);
                }
            });
            if (typeof storedColumn === "object" && storedColumn !== null) landed.current.set(key, { row: entity.values, column: storedColumn });
            else landed.current.delete(key);
            return { ...row, [column]: storedColumn };
        };

        const last = landed.current.get(key);
        const stored: Record<string, unknown> = last && last.row === entity.values
            ? { ...entity.values, [column]: last.column }
            : entity.values ?? {};
        const before = saves.current.get(key);
        const entry: ColumnSave = {
            whole: column === propertyKey,
            // After one that failed, from the row again: what it held is not stored.
            row: before
                ? before.row.catch(() => stored).then(row => {
                    const newest = saves.current.get(key);
                    return newest !== entry && newest?.whole ? row : save(row);
                })
                : save(stored)
        };
        saves.current.set(key, entry);
        return entry.row.then(() => undefined).finally(() => {
            if (saves.current.get(key) === entry) saves.current.delete(key);
        });

    }, [path, collection, dataClient, context]);

    /** The saves of a row on their way have ended, stored or refused. */
    const whenStored = useCallback(async (rowId: string | number): Promise<void> => {
        const ofRow = [...saves.current].filter(([key]) => String(JSON.parse(key)[1]) === String(rowId));
        await Promise.allSettled(ofRow.map(([, save]) => save.row));
    }, []);

    return useMemo(() => ({
        onValueChange,
        uniqueFieldValidator,
        whenStored
    }), [onValueChange, uniqueFieldValidator, whenStored]);
}
