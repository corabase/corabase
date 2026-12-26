import dagre from "dagre";

/**
 * What the layout reads, as plain data: each table's id and box, each
 * relation's ends. Plain so it can cross into the layout worker unchanged.
 */
export interface LayoutInput {
    nodes: { id: string; width: number; height: number }[];
    edges: { source: string; target: string }[];
}

/** Each table's top-left corner, by node id. */
export type LayoutPositions = Record<string, { x: number; y: number }>;

/** What dagre leaves around a graph, and what is left between two of them. */
const MARGIN = 60;

/** Width over height of the canvas the tables are gathered for. */
const CANVAS_SHAPE = 1.6;

/**
 * Place the graph with dagre, top to bottom, each group of related tables by
 * itself, and gather the groups in rows.
 *
 * Laid out as one graph, every table with no relation, and every group, stood
 * in a single line: with thirty of them the diagram was wider than the
 * furthest zoom out, so "Fit view" left tables off the screen.
 * Deterministic: the same input always gives the same positions.
 *
 * The cost is in dagre's ordering phase and grows fast with cross-linked
 * graphs — 5 s at 200 tables with two relations each, 90 s at 500 — which is
 * why the visualizer runs this in a worker (`dagre-layout.worker.ts`).
 */
export function runDagre(input: LayoutInput): LayoutPositions {
    const groups = relatedGroups(input).map(placeGroup);
    const area = groups.reduce((sum, group) => sum + group.width * group.height, 0);
    const rowWidth = Math.max(Math.sqrt(area * CANVAS_SHAPE), ...groups.map(group => group.width));

    const positions: LayoutPositions = {};
    let x = 0;
    let y = 0;
    let rowHeight = 0;
    // The tallest first, so that a row holds groups of about one height.
    for (const group of [...groups].sort((a, b) => b.height - a.height)) {
        if (x > 0 && x + group.width > rowWidth) {
            x = 0;
            y += rowHeight;
            rowHeight = 0;
        }
        for (const [id, corner] of Object.entries(group.positions)) {
            positions[id] = { x: x + corner.x, y: y + corner.y };
        }
        x += group.width;
        rowHeight = Math.max(rowHeight, group.height);
    }
    return positions;
}

/** The tables that reach each other through relations, group by group. */
function relatedGroups(input: LayoutInput): LayoutInput[] {
    const neighbours = new Map<string, string[]>(input.nodes.map(node => [node.id, []]));
    for (const { source, target } of input.edges) {
        neighbours.get(source)?.push(target);
        neighbours.get(target)?.push(source);
    }
    const groupOf = new Map<string, LayoutInput>();
    const groups: LayoutInput[] = [];
    for (const { id: first } of input.nodes) {
        if (groupOf.has(first)) continue;
        const group: LayoutInput = { nodes: [], edges: [] };
        groups.push(group);
        const waiting = [first];
        for (let id = waiting.pop(); id !== undefined; id = waiting.pop()) {
            if (groupOf.has(id)) continue;
            groupOf.set(id, group);
            waiting.push(...neighbours.get(id) ?? []);
        }
    }
    // In the order they were given, which dagre's result depends on.
    for (const node of input.nodes) groupOf.get(node.id)?.nodes.push(node);
    for (const edge of input.edges) groupOf.get(edge.source)?.edges.push(edge);
    return groups;
}

/** One group's corners, and the box they take with the margin around them. */
function placeGroup(input: LayoutInput): { positions: LayoutPositions; width: number; height: number } {
    const g = new dagre.graphlib.Graph();
    g.setGraph({
        rankdir: "TB",
        nodesep: 100,
        ranksep: 180,
        edgesep: 60,
        marginx: MARGIN,
        marginy: MARGIN
    });
    g.setDefaultEdgeLabel(() => ({}));

    for (const node of input.nodes) {
        g.setNode(node.id, {
            width: node.width,
            height: node.height
        });
    }
    for (const edge of input.edges) {
        g.setEdge(edge.source, edge.target);
    }

    dagre.layout(g);

    const positions: LayoutPositions = {};
    let width = 0;
    let height = 0;
    for (const node of input.nodes) {
        const placed = g.node(node.id);
        const corner = {
            x: placed.x - node.width / 2,
            y: placed.y - node.height / 2
        };
        positions[node.id] = corner;
        width = Math.max(width, corner.x + node.width + MARGIN);
        height = Math.max(height, corner.y + node.height + MARGIN);
    }
    return { positions, width, height };
}
