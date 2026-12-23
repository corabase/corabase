/**
 * @jest-environment jsdom
 */
import React from "react";
import { expect, it } from "@jest/globals";
import { render } from "@testing-library/react";
import type { GivenSlotProps, SlotComponentProps } from "@corabase/cms-types";
import "../../src/types/slots";

/**
 * Components written for a slot in 0.43. Each reads the name a required prop
 * had then, and has to compile as it is, without a check for `undefined`. That
 * the value is there is `slot_old_names.test.tsx` in `@corabase/app`.
 */
const Detail = ({ entityId, parentEntityIds }: SlotComponentProps<"row.detail">) => <i>{entityId.toString()} {parentEntityIds.join()}</i>;
const Card = ({ entity }: SlotComponentProps<"collection.card">) => <i>{entity.id}</i>;
const Preview = ({ entity }: SlotComponentProps<"row.preview">) => <i>{entity.id}</i>;
const Bar = ({ parentEntityIds }: SlotComponentProps<"collection.action-bar">) => <i>{parentEntityIds.length}</i>;

/** What draws the slot fills in the names of today alone. */
const drawn: GivenSlotProps<"row.detail"> = { path: "posts", collection: { slug: "posts", name: "Posts", properties: {} }, rowId: 7, parentCollectionSlugs: [], parentRowIds: ["1"] };

it("a slot component of 0.43 reads the props it was written for", () => {
    const { container } = render(<Detail {...drawn} entityId={drawn.rowId} parentEntityIds={drawn.parentRowIds} OriginalComponent={() => null}/>);
    expect(container.innerHTML).toBe("<i>7 1</i>");
    expect([Card, Preview, Bar]).toHaveLength(3);
});
