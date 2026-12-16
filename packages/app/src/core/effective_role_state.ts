import type { EffectiveRoleController } from "@corabase/cms-types";
import { useCallback, useState, useMemo } from "react";
import { readStoredString, removeStoredString, writeStoredString } from "../util/local_storage";

/**
 * The effective role controller `<Corabase>` falls back to when the host passes
 * none. It is out of the hooks barrel, so it is not a public export.
 */
export function useEffectiveRoleState(): EffectiveRoleController {

    const savedRole = readStoredString("corabase-effective-role");
    const [effectiveRole, setEffectiveRole] = useState<string | null>(savedRole ?? null);

    const setRoleInternal = useCallback((newRole: string | null) => {
        if (newRole) {
            writeStoredString("corabase-effective-role", newRole);
        } else {
            removeStoredString("corabase-effective-role");
        }
        setEffectiveRole(newRole);
    }, []);

    return useMemo(() => ({
        effectiveRole,
        setEffectiveRole: setRoleInternal
    }), [effectiveRole, setRoleInternal]);
}
