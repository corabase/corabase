import React from "react";
import { Checkbox, Label } from "@corabase/ui";
import { ReactNodeViewProps } from "./ReactNodeView";

export const TaskItemComponent: React.FC<ReactNodeViewProps> = ({ node, view, getPos }) => {
    const checked = node.attrs.checked;

    const handleCheckedChange = (isChecked: boolean) => {
        // The view stops typing in a read-only field, not a dispatch from here.
        if (!view.editable) return;
        const pos = getPos();
        if (typeof pos !== "number") return;

        view.dispatch(
            view.state.tr.setNodeMarkup(pos, undefined, {
                ...node.attrs,
                checked: isChecked
            })
        );
    };

    return (
        <Label contentEditable={false} className="flex items-start select-none px-1 cursor-pointer">
            <Checkbox
                checked={checked}
                disabled={!view.editable}
                onCheckedChange={handleCheckedChange}
                padding={false}
                size="small"
            />
        </Label>
    );
};
