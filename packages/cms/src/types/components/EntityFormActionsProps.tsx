import { AdminRow } from "@corabase/cms-types";

import { FormContext } from "../fields";
import { FormexController } from "./formex";
import type { AdminCollection } from "@corabase/cms-types";

export interface RowFormActionsProps {
    path: string;
    collection: AdminCollection;
    /** The record as the admin holds it, `{ id, path, values }`, not the row the server sends. */
    adminRow?: AdminRow;
    /** @deprecated Use `adminRow` instead. */
    entity?: AdminRow;
    savingError?: Error;
    formex: FormexController<Record<string, unknown>>;
    disabled: boolean;
    status: "new" | "existing" | "copy";
    pluginActions: React.ReactNode[];
    openRowMode?: "side_panel" | "full_screen" | "split" | "dialog";
    showDefaultActions?: boolean;
    navigateBack: () => void;
    formContext: FormContext
}
