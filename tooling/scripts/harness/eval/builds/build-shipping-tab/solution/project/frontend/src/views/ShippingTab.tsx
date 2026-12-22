import type { EntityCustomViewParams } from "@corabase/cms-types";
import { Button, Typography } from "@corabase/ui";

const STEPS = ["packed", "shipped", "delivered"];

export function ShippingTab({ row, id, modifiedValues, formContext }: EntityCustomViewParams) {
    if (!row) return <Typography className="p-6" color="secondary">Save this order first</Typography>;
    const status = String((modifiedValues ?? row).status ?? "");
    const next = STEPS[STEPS.indexOf(status) + 1];
    return (
        <div className="p-6 flex flex-col gap-4">
            <Typography variant="h6">{`Order ${id}`}</Typography>
            <Typography>{`Status: ${status}`}</Typography>
            {next && !formContext.readOnly && (
                <Button disabled={formContext.disabled} onClick={() => formContext.setFieldValue("status", next)}>{`Mark as ${next}`}</Button>
            )}
        </div>
    );
}
