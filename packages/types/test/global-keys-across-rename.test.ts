/**
 * Copies of this package from either side of the rename share their
 * process-wide state.
 *
 * The `globalThis` keys were renamed with the package: `@rebasepro/types.*` up
 * to 0.38, `@corabase/types.*` since 0.39, and the unsupported-method tag
 * `rebase.unsupportedMethod` up to 0.41. A driver or plugin built against an
 * older copy inlines it, so what it registers lands under the old key. A copy
 * that reads only its own spelling sees an empty registry and nothing explains
 * it. Every copy reads every spelling, and one store sits under all of them,
 * whichever copy loads first.
 */
import type { DataSourceCapabilities } from "../src/types/data_source";
import type { QueueConsumer } from "../src/types/resource_kinds";
import type { ResourceDeclaration, ResourceKindSpec } from "../src/types/resources";

type Copy = typeof import("../src/types/resources")
    & typeof import("../src/types/resource_kinds")
    & typeof import("../src/types/data_source")
    & typeof import("../src/errors");

function loadCopy(): Copy {
    let copy: Copy | undefined;
    jest.isolateModules(() => {
        /* eslint-disable @typescript-eslint/no-require-imports */
        copy = {
            ...(require("../src/types/resources") as typeof import("../src/types/resources")),
            ...(require("../src/types/resource_kinds") as typeof import("../src/types/resource_kinds")),
            ...(require("../src/types/data_source") as typeof import("../src/types/data_source")),
            ...(require("../src/errors") as typeof import("../src/errors"))
        };
        /* eslint-enable @typescript-eslint/no-require-imports */
    });
    if (!copy) throw new Error("isolateModules did not load the module");
    return copy;
}

const KEYS = {
    registry: ["@rebasepro/types.resourceRegistry", "@corabase/types.resourceRegistry"],
    kinds: ["@rebasepro/types.resourceKinds.v2", "@corabase/types.resourceKinds.v2"],
    work: ["@rebasepro/types.workRegistry.v1", "@corabase/types.workRegistry.v1"],
    capabilities: ["@rebasepro/types.dataSourceCapabilities.v1", "@corabase/types.dataSourceCapabilities.v1"]
} as const;

const slot = (name: string): unknown => Reflect.get(globalThis, Symbol.for(name));
const setSlot = (name: string, value: unknown): void => { Reflect.set(globalThis, Symbol.for(name), value); };

beforeEach(() => {
    for (const names of Object.values(KEYS)) for (const name of names) Reflect.deleteProperty(globalThis, Symbol.for(name));
});

describe("state an older copy wrote under the pre-rename keys is read", () => {
    it("lists a resource declared through a @rebasepro/types copy", () => {
        const declaration: ResourceDeclaration = { kind: "database", key: "legacy", engine: "postgres", transport: "server", options: {} };
        setSlot(KEYS.registry[0], { kinds: new Map(), declarations: new Map([["database:legacy", declaration]]) });
        const copy = loadCopy();
        expect(copy.declaredResources().map(d => d.key)).toContain("legacy");
    });

    it("sees a kind registered by a @rebasepro/types copy", () => {
        const spec: ResourceKindSpec = { kind: "legacy-kind", engines: ["x"], defaultEngine: "x", envBases: [], optionKeys: [] };
        setSlot(KEYS.kinds[0], new Map([["legacy-kind", spec]]));
        const copy = loadCopy();
        expect(copy.resourceKind("legacy-kind")?.kind).toBe("legacy-kind");
    });

    it("wires a queue handler declared through a @rebasepro/types copy", () => {
        const consumer: QueueConsumer = { queue: "thumbnails", handler: async () => undefined };
        setSlot(KEYS.work[0], { topicRuntime: null, subscriptions: [], queueRuntime: null, queueConsumers: new Map([["thumbnails", consumer]]) });
        const copy = loadCopy();
        expect(copy.declaredQueueConsumers().map(c => c.queue)).toEqual(["thumbnails"]);
    });

    it("uses data-source capabilities a @rebasepro/types copy registered", () => {
        const capabilities: DataSourceCapabilities = { ...loadCopy().getDataSourceCapabilities("postgres"), key: "legacy-engine", label: "Legacy" };
        for (const names of Object.values(KEYS)) for (const name of names) Reflect.deleteProperty(globalThis, Symbol.for(name));
        setSlot(KEYS.capabilities[0], new Map([["legacy-engine", capabilities]]));
        const copy = loadCopy();
        expect(copy.getDataSourceCapabilities("legacy-engine").label).toBe("Legacy");
    });

    it("recognises a method an older copy tagged unsupported, and a handle it branded", () => {
        const copy = loadCopy();
        const stub = Object.assign(() => undefined, { [Symbol.for("rebase.unsupportedMethod")]: true });
        expect(copy.isUnsupported(stub)).toBe(true);
        expect(copy.isUnsupported(() => undefined)).toBe(false);
        expect(copy.isResourceHandle({ key: "x", [Symbol.for("@rebasepro/types.resource")]: true })).toBe(true);
    });
});

describe("this copy writes the current keys only", () => {
    it("puts its store under the current key and leaves the old one empty", () => {
        const copy = loadCopy();
        copy.declaredResources();
        copy.declaredQueueConsumers();
        copy.getDataSourceCapabilities("anything");
        for (const [current, legacy] of Object.values(KEYS).map(names => [names[1], names[0]] as const)) {
            expect(slot(current)).toBeDefined();
            expect(slot(legacy)).toBeUndefined();
        }
    });

    it("tags an unsupported method and brands a handle under the current symbols only", () => {
        const copy = loadCopy();
        const stub = copy.unsupportedMethod<() => void>("no realtime here");
        expect(Reflect.get(stub, Symbol.for("rebase.unsupportedMethod"))).toBeUndefined();
        expect(copy.isUnsupported(stub)).toBe(true);
        copy.resetDeclaredResources();
        const handle = copy.database("legacy-brand");
        expect(Symbol.for("@rebasepro/types.resource") in handle).toBe(false);
        expect(copy.isResourceHandle(handle)).toBe(true);
    });
});
