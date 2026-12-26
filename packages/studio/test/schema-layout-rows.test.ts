import { describe, expect, it } from "@jest/globals";
import { runDagre } from "../src/components/SchemaVisualizer/dagre-layout";

const table = (id: string) => ({ id, width: 280, height: 200 });

function extentOf(nodes: ReturnType<typeof table>[], positions: ReturnType<typeof runDagre>) {
    const corners = nodes.map(node => positions[node.id]!);
    return {
        width: Math.max(...corners.map(c => c.x)) + 280 - Math.min(...corners.map(c => c.x)),
        height: Math.max(...corners.map(c => c.y)) + 200 - Math.min(...corners.map(c => c.y))
    };
}

describe("the schema diagram's layout", () => {
    // At the diagram's furthest zoom out, 0.1, a 1440 px canvas shows 13,000 px.
    it("gathers unrelated tables in rows that fit the canvas, none on another", () => {
        const nodes = Array.from({ length: 60 }, (_, i) => table(`t${i}`));
        const edges = [{ source: "t1", target: "t0" }, { source: "t2", target: "t0" }];
        const positions = runDagre({ nodes, edges });

        const { width, height } = extentOf(nodes, positions);
        expect(width).toBeLessThan(6000);
        expect(width / height).toBeGreaterThan(0.8);
        for (const a of nodes) {
            for (const b of nodes) {
                if (a.id >= b.id) continue;
                const [p, q] = [positions[a.id]!, positions[b.id]!];
                const apart = p.x + 280 <= q.x || q.x + 280 <= p.x || p.y + 200 <= q.y || q.y + 200 <= p.y;
                expect(apart).toBe(true);
            }
        }
        expect(runDagre({ nodes, edges })).toEqual(positions);
    });

    it("keeps related tables above and below one another", () => {
        const nodes = ["posts", "authors", "notes"].map(table);
        const positions = runDagre({ nodes, edges: [{ source: "posts", target: "authors" }] });
        expect(positions.posts!.y).toBeLessThan(positions.authors!.y);
    });
});
