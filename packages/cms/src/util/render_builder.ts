import type React from "react";
import { jsx } from "react/jsx-runtime";
import { withOldNames } from "@corabase/cms-types";
import { PARENT_ROW_IDS } from "./old_names";

/**
 * An app's own view, rendered: a `Builder` of a row view, a form view or a
 * collection view, handed its props under the names they had before as well.
 * Written `<Builder …/>`, React would copy them and the old names could not warn.
 */
export function renderBuilder<P extends { parentRowIds?: string[] }>(Builder: React.ComponentType<P>, props: P): React.ReactElement {
    return jsx(Builder, withOldNames("Builder", props, PARENT_ROW_IDS));
}
