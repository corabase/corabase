import type { Property, PropertyBuilderProps } from "@corabase/cms-types";
import { resolveProperty } from "@corabase/cms-types";

/** A `dynamicProps` builder is handed the record's id as `id`. */
describe("resolveProperty: what a dynamicProps builder is handed", () => {
    it("names the record's id `id`", () => {
        const seen: PropertyBuilderProps[] = [];
        const property: Property = {
            type: "string",
            name: "Slug",
            dynamicProps: (props: PropertyBuilderProps) => {
                seen.push(props);
                return { name: props.id !== undefined ? "Slug (saved)" : "Slug" };
            }
        };

        const resolved = resolveProperty({
            property,
            propertyKey: "slug",
            values: { slug: "a" },
            path: "posts",
            entityId: "p1",
            authController: { user: null }
        });

        expect(seen[0].id).toBe("p1");
        expect(Object.keys(seen[0])).not.toContain("entityId");
        expect(resolved).toMatchObject({ name: "Slug (saved)" });
    });
});
