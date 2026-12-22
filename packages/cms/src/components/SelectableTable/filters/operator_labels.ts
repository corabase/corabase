import type { VirtualTableWhereFilterOp } from "@corabase/ui";

const LABEL_KEYS: Partial<Record<VirtualTableWhereFilterOp, string>> = {
    in: "filter_op_in",
    "not-in": "filter_op_not_in",
    "array-contains": "filter_op_contains",
    "array-contains-any": "filter_op_contains_any",
    "ilike": "filter_op_contains",
    "not-ilike": "filter_op_not_contains",
    "is-null": "filter_op_is_null",
    "is-not-null": "filter_op_is_not_null"
};

/** An operator as a filter's menu writes it; a comparison is its sign in every language. */
export function filterOperatorLabel(
    op: string,
    t: (key: string) => string,
    keys: Partial<Record<VirtualTableWhereFilterOp, string>> = {}
): string {
    const key = Object.entries({ ...LABEL_KEYS, ...keys }).find(([name]) => name === op)?.[1];
    return key ? t(key) : op;
}
