---
name: corabase-dashboards
description: How to add KPIs, charts and dashboards to a Corabase admin — headline figures with their change on the previous period, revenue over time, counts by status, top-N rankings — the same way in every project. Covers the SQL route that computes each number, `useInsightData`, the `KpiTile` / `TimeSeriesChart` / `BarChart` blocks from `@corabase/ui`, where to put them (home page, above a collection, a page of its own), and linking a chart to the records it counts. Use it whenever someone asks for metrics, analytics, a chart or a dashboard in the admin.
---

# Dashboards in the Corabase admin

A dashboard is three small pieces, written in the project, every time the same
way:

1. **A route that computes the numbers** — SQL in a backend function, run as
   the signed-in user. One route per figure record or per series.
2. **A component that loads the route and draws it**: `useInsightData` from
   `@corabase/plugin-insights` loads it, and the metric blocks from
   `@corabase/ui` draw it — `KpiTile`, `KpiReadout`, `KpiGrid`, `ChartCard`,
   `TimeSeriesChart`, `BarChart`.
3. **A place** for the component: `<Corabase slots>` or a page in
   `<CorabaseCMS views>`.

There is no configuration object and no chart library to choose. Read the
installed packages for the props — they match the version in the project,
this skill may not: `useInsightData` in
`node_modules/@corabase/plugin-insights/README.md`, the blocks' props in their
types under `node_modules/@corabase/ui` (the "Metrics and charts" section of
the UI reference shows each one).

`@corabase/plugin-insights` is not in a new project. Add it to the frontend at
the version the other `@corabase/*` packages there have:
`pnpm --filter ./frontend add @corabase/plugin-insights@<version>`.

## 1. Compute in SQL, on the server

Never pull rows into the browser to count them: a page of rows is not the
table, and the number is wrong past it. Write a backend function (see the
`corabase-custom-functions` skill) that runs the query with **`getSql(c)`**, so
row-level security decides which rows each caller's figures count.
**Never `corabase.sql()` here**: it runs as the database owner, and behind
`requireAuth` it gives every signed-in user the totals of everybody's rows. If
the figures are for staff only, guard with `requireAdmin` or `requireScope`.

```ts
// backend/functions/insights.ts
import { defineFunction, getSql, requireAuth } from "@corabase/server/functions";

const MAX_WINDOW_MS = 366 * 86_400_000;

function readWindow(query: (name: string) => string | undefined) {
    const [previousFrom, from, to] = ["previousFrom", "from", "to"].map((name) => new Date(query(name) ?? ""));
    // An invalid date fails every comparison.
    if (!(previousFrom < from && from < to && to.getTime() - previousFrom.getTime() <= 2 * MAX_WINDOW_MS)) return null;
    return { previousFrom: previousFrom.toISOString(), from: from.toISOString(), to: to.toISOString() };
}

const BAD_WINDOW = { error: "Pass previousFrom, from and to as ISO dates, in order, at most two years in all." };

export default defineFunction((app) => {
    app.use("/*", requireAuth);

    // GET /api/functions/insights/orders?previousFrom=…&from=…&to=…
    app.get("/orders", async (c) => {
        const range = readWindow((name) => c.req.query(name));
        if (!range) return c.json(BAD_WINDOW, 400);
        const [row] = await getSql(c)(`
            SELECT
                COALESCE(SUM(total) FILTER (WHERE created_at >= $2::timestamptz), 0) AS revenue,
                COALESCE(SUM(total) FILTER (WHERE created_at <  $2::timestamptz), 0) AS previous_revenue
            FROM orders
            WHERE created_at >= $1::timestamptz AND created_at < $3::timestamptz
        `, { params: [range.previousFrom, range.from, range.to] });
        return c.json({ revenue: Number(row.revenue), previousRevenue: Number(row.previous_revenue) });
    });

    // Every UTC day of the window is present; the first and last are cut to it.
    app.get("/orders/daily", async (c) => {
        const range = readWindow((name) => c.req.query(name));
        if (!range) return c.json(BAD_WINDOW, 400);
        const rows = await getSql(c)(`
            SELECT to_char(days.day, 'YYYY-MM-DD') AS day, COALESCE(SUM(o.total), 0) AS revenue
            FROM generate_series(
                date_trunc('day', $1::timestamptz AT TIME ZONE 'UTC'),
                date_trunc('day', $2::timestamptz AT TIME ZONE 'UTC'),
                interval '1 day'
            ) AS days(day)
            LEFT JOIN orders o
                ON o.created_at >= GREATEST(days.day AT TIME ZONE 'UTC', $1::timestamptz)
               AND o.created_at <  LEAST((days.day + interval '1 day') AT TIME ZONE 'UTC', $2::timestamptz)
            GROUP BY days.day
            ORDER BY days.day
        `, { params: [range.from, range.to] });
        return c.json(rows.map((row) => ({ day: String(row.day), revenue: Number(row.revenue) })));
    });
});
```

Answer each request with exactly what a block draws:

- **A KPI record** — `{ revenue, previousRevenue, orders, previousOrders }`.
  Take the window from the request (`previousFrom`, `from`, `to` as ISO
  instants) rather than computing it on the server, so the figures describe
  the window the page labels. Compute the current and previous window in one
  query with `FILTER (WHERE …)`, and return each figure beside its
  `previous*` twin. Cap the window's length so one request cannot scan the
  table.
- **A series over time** — `[{ day: "2026-11-07", revenue, orders }]`, every
  day present: `generate_series` the days and `LEFT JOIN` the rows, so an
  empty day is zero rather than missing. Clip the first and last day to the
  window, so the days add up to the KPI.
- **Counts by category** — `{ pending: 6, shipped: 12 }` from a `GROUP BY`.
  Order and label them in the browser from the collection's enum.
- **A top N** — `[{ id, name, revenue }]`, `ORDER BY … DESC LIMIT 5`, with the
  record's id so a bar can open it.

Convert `numeric` and `COUNT` results with `Number(…)` before answering.

## 2. Load once, draw with the blocks

```tsx
// frontend/src/views/RevenueView.tsx
import { useCorabaseClient } from "@corabase/app";
import type { createCorabaseClient } from "@corabase/client";
import { useInsightData } from "@corabase/plugin-insights";
import { ChartCard, Container, KpiGrid, KpiTile, TimeSeriesChart } from "@corabase/ui";

type CorabaseClient = ReturnType<typeof createCorabaseClient>;
type Totals = { revenue: number; previousRevenue: number };
type DailyRow = { day: string; revenue: number };

/** The window the routes read: the last 30 days and the 30 before them. */
function windowQuery(): string {
    const to = Date.now();
    const from = to - 30 * 86_400_000;
    return new URLSearchParams({
        previousFrom: new Date(from - 30 * 86_400_000).toISOString(),
        from: new Date(from).toISOString(),
        to: new Date(to).toISOString()
    }).toString();
}

function useInsight<T>(path: string) {
    const client = useCorabaseClient<CorabaseClient>();
    return useInsightData(path, () => {
        if (!client) throw new Error("No Corabase client");
        return client.functions.invoke<T>("insights", undefined, { method: "GET", path: `${path}?${windowQuery()}` });
    });
}

const USD: Intl.NumberFormatOptions = { style: "currency", currency: "USD" };

export function RevenueView() {
    const totals = useInsight<Totals>("orders");
    const daily = useInsight<DailyRow[]>("orders/daily");
    return (
        <Container maxWidth="6xl" className="py-8 flex flex-col gap-4">
            <KpiGrid periodDays={30}>
                <KpiTile label="Revenue" icon="DollarSign" format={USD}
                    value={totals.data?.revenue} previous={totals.data?.previousRevenue}
                    loading={totals.loading} error={totals.error}/>
            </KpiGrid>
            <ChartCard title="Revenue per day">
                <TimeSeriesChart variant="area" format={USD}
                    series={[{ id: "revenue", label: "Revenue", points: (daily.data ?? []).map((d) => ({ at: d.day, value: d.revenue })) }]}
                    loading={daily.loading} error={daily.error}/>
            </ChartCard>
        </Container>
    );
}
```

`useInsightData(key, load)` loads once per key and signed-in user and shares
the result with every component reading that key, so the home page and a
collection showing the same figure make one request and agree. Name the key
after what the loader returns.

Pick the block by the job the number does:

| The reader needs | Block |
|---|---|
| One headline figure, maybe against the previous period | `KpiTile` (a card) or `KpiReadout` (one line, for a home-page card), in a `KpiGrid` with `periodDays` |
| How a measure moved over time | `TimeSeriesChart`, `variant="area"` for one series, `"line"` for several |
| Categories compared by size | `BarChart` — sorted when the ranking is the point, in the enum's order when the order means something (low → urgent) |
| Two measures of different scale | Two charts. Never a second y-axis. |
| More than eight series | Fold the tail into "Other", or a table |

Import the blocks from `@corabase/ui`. Wrap each chart in a `ChartCard` with a short title. Pass `loading` and
`error` from `useInsightData` to every block: they draw their own pulse, error
and "no data" states, so nothing jumps when the numbers land. Pass number
formats as `Intl.NumberFormatOptions` (`{ style: "currency", currency: "USD" }`).

`KpiGrid` lays its tiles out by its own width, not the window's, so it is
right inside a split panel or a narrow frame. A child that spans columns says
so with container variants: `className="col-span-2 @4xl:col-span-3"`, never
`lg:`.

## 3. Put it in a place

| Where | Place | Notes |
|---|---|---|
| Top of the home page | `{ slot: "home.children.start", Component }` | |
| Above a collection's list | `{ slot: "collection.widgets", Component }` | Shown in list view. The component receives `collection`, `path` and `parentRowIds`: check `collection.slug`, and return `null` when `parentRowIds` is not empty — a figure for the whole table above one record's tab reads as that record's. |
| On a collection's home card | `{ slot: "home.card.widget", Component }` | Receives `slug`. Use `KpiReadout`. |
| A page of its own | `cora generate view revenue`, then replace the generated component | For a dashboard bigger than a row. It registers the page in `<CorabaseCMS views>`. |

Pass the slots as one module-level array, `<Corabase slots={insightSlots}>`, so
its identity is stable.

## 4. Link a chart or a figure to its records

A chart or a figure that counts records should open them. `BarChart`'s
`onBarClick` makes each row a button; `KpiTile`'s `onClick` makes the tile one,
and its `href` makes it a link that a modified click opens in a new tab while a
plain click goes to `onClick` (navigate there). Never wrap a tile in a
`<button>` or `<a>` of your own:

- **Open the list filtered to the bar**: navigate to the collection's URL with
  its filter in the query, `?<field>_op=%3D%3D&<field>_value=<value>` (repeat
  the pair per field; a date with `>=` keeps the window), via
  `useUrlController().buildUrlCollectionPath(path)` and `.navigate(url)`.
- **Open one record**: `useSidePanel().open({ path, id })`.

## Check it

- Every number on screen is computed by SQL on the server, with `getSql(c)`:
  sign in as a user who may see fewer rows, and the figures are smaller.
- The KPI and the series that explains it add up (sum the days).
- The bar counts equal the list each bar opens.
- Look at it in both themes and at phone width, and hover the chart.
