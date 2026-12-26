import { assertViewsSupported } from "../src/schema/server-version";
import { diagnoseAtlasFailure } from "../src/cli-errors";

const server = (number: number, version: string) => ({ query: async <T>() => ({ rows: [{ number, version }] as T[] }) });
const plain = { qualified: "public.totals", materialized: false };
const stored = { qualified: "public.stored", materialized: true };

it("refuses a plain view on a server before 15, naming the version, the view and the way out", async () => {
    await expect(assertViewsSupported(server(140012, "14.12"), [plain, stored])).rejects.toThrow(/PostgreSQL 15 or later[\s\S]*materialized: true[\s\S]*14\.12[\s\S]*public\.totals\.$/);
    await expect(assertViewsSupported(server(140012, "14.12"), [stored])).resolves.toBeUndefined();
    await expect(assertViewsSupported(server(150000, "15.0"), [plain])).resolves.toBeUndefined();
});

it("says the same of a migration such a server refused", async () => {
    const said = await diagnoseAtlasFailure({ domain: "migrate", args: ["apply"], stderr: `pq: unrecognized parameter "security_invoker"` });
    expect(said).toContain("PostgreSQL 15 or later");
});
