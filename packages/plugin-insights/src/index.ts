// ── Data ──────────────────────────────────────────────────────────────
// Figures for the metric blocks in `@corabase/ui` (`KpiTile`, `TimeSeriesChart`,
// `BarChart`), loaded once per key and signed-in user.
export { useInsightData, clearInsightData, DEFAULT_INSIGHT_TTL } from "./blocks/useInsightData";
export type { InsightData } from "./blocks/useInsightData";
