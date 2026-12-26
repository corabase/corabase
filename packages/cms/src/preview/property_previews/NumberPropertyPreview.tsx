import type { NumberProperty } from "@corabase/cms-types";
import React from "react";

import { EnumValuesChip } from "../components/EnumValuesChip";
import type { PropertyPreviewProps } from "../../types/components/PropertyPreviewProps";
import { enumToObjectEntries } from "@corabase/cms-types";
import { useCustomizationController } from "@corabase/app";
import { cls } from "@corabase/ui";
import { formatNumber } from "../../util/number_format";

/**
 * @group Preview components
 */
export function NumberPropertyPreview({
    value,
    property,
    size
}: PropertyPreviewProps<NumberProperty>): React.ReactElement {

    const customizationController = useCustomizationController();
    // The digits of an integer past 2^53 are text, and stay it.
    const numValue = value as number | string;
    // A number too long for its cell ends in an ellipsis. Cut at the start, as
    // right-aligned text is, it read as another number.
    const className = cls("font-mono tabular-nums min-w-0 truncate", size === "small" && "text-sm");

    if (property.enum) {
        const enumKey = numValue;
        const enumValues = enumToObjectEntries(property.enum);
        if (!enumValues)
            return <span className={className}>{numValue}</span>;
        return <EnumValuesChip
            enumKey={enumKey}
            enumValues={enumValues}
            size={size !== "medium" ? "small" : "medium"}/>;
    } else {
        // `admin.format` only — an undeclared number renders as the number that
        // is in the database, which is the only thing we can honestly claim to
        // know about it.
        return <span className={className}>
            {formatNumber(numValue, property.admin?.format, customizationController?.locale)}
        </span>;
    }
}
