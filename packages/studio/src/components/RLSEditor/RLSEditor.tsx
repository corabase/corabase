import { useTableDescriptors } from "@corabase/app";
import React, { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { useSearchParams } from "react-router";
import {
    AlertTriangleIcon,
    Chip,
    CircularProgress,
    cls,
    DatabaseIcon,
    defaultBorderMixin,
    IconButton,
    iconSize,
    LockIcon,
    RefreshCwIcon,
    ShieldIcon,
    Tab,
    Tabs,
    Tooltip,
    Typography
} from "@corabase/ui";
import { useCorabaseContext, ErrorView, useTranslation } from "@corabase/app";
import { CORABASE_INTERNAL_SCHEMAS, JUNCTION_TABLES_SQL } from "@corabase/common";
import { SidebarPanels } from "../SidebarPanels";
import { readPolicyRoles } from "./policyListing";
import { readReachableOwnTables } from "./requestReach";
import { DirectRlsPoliciesPanel } from "./DirectRlsPoliciesPanel";
import { classifyTableClient, mapsTable, servedJunctionsOf, TablePolicies, type TableCategory } from "./TablePolicies";

/** The query parameter that names the selected table, `schema.table`, so another view can link straight to it. */
export const RLS_TABLE_PARAM = "table";

// Re-exported for the components that used to import it from here.
export type { PostgresPolicy } from "@corabase/types";
import { CORABASE_SCHEMA, type PostgresPolicy } from "@corabase/types";
import { adoptLegacyStoredValue } from "@corabase/utils";

interface TableRLSStatus {
    schemaName: string;
    tableName: string;
    rlsEnabled: boolean;
    policies: PostgresPolicy[];
}

// ─── Sidebar helper components ──────────────────────────────────────

function SidebarSection({ title, icon, expanded, onToggle, count, children }: {
    title: string;
    icon: React.ReactNode;
    expanded: boolean;
    onToggle: () => void;
    count?: number;
    children: React.ReactNode;
}) {
    return (
        <div className="mb-2">
            <button
                type="button"
                aria-expanded={expanded}
                className="w-full text-left flex items-center p-1.5 cursor-pointer hover:bg-surface-hover rounded transition-colors"
                onClick={onToggle}
            >
                <svg className={cls("w-3 h-3 mr-1.5 transition-transform text-text-disabled dark:text-text-disabled-dark", expanded ? "rotate-90" : "")} fill="currentColor" viewBox="0 0 20 20"><path d="M7.293 14.707a1 1 0 010-1.414L10.586 10 7.293 6.707a1 1 0 011.414-1.414l4 4a1 1 0 010 1.414l-4 4a1 1 0 01-1.414 0z"/></svg>
                {icon}
                <Typography variant="body2" className="text-text-primary dark:text-text-primary-dark font-medium text-xs truncate flex-grow ml-1.5">{title}</Typography>
                {count !== undefined && (
                    <span className="text-[10px] text-text-disabled dark:text-text-disabled-dark font-medium tabular-nums mr-1">{count}</span>
                )}
            </button>
            {expanded && (
                <div className="ml-3 mt-0.5 space-y-0.5">
                    {children}
                </div>
            )}
        </div>
    );
}

function SidebarTableRow({ table, isSelected, onSelect, badge, dimmed, t }: {
    table: TableRLSStatus;
    isSelected: boolean;
    onSelect: () => void;
    badge?: string;
    dimmed?: boolean;
    t: (key: string) => string;
}) {
    return (
        <button
            type="button"
            aria-current={isSelected || undefined}
            onClick={onSelect}
            className={cls(
                "w-full text-left flex items-center p-1 cursor-pointer rounded transition-colors group relative",
                isSelected
                    ? "bg-surface-active text-text-primary dark:text-text-primary-dark font-medium"
                    : "hover:bg-surface-hover text-text-secondary dark:text-text-secondary-dark",
                dimmed && !isSelected && "opacity-60"
            )}
        >
            <svg className="w-3.5 h-3.5 mr-1 shrink-0 text-text-disabled dark:text-text-disabled-dark" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 10h18M3 14h18m-9-4v8m-7 0h14a2 2 0 002-2V8a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z"/></svg>
            <Typography variant="body2" className="text-xs truncate flex-1 min-w-0">{table.tableName}</Typography>
            <div className="flex items-center gap-1.5 shrink-0 ml-2">
                {badge && (
                    <span className="text-[9px] uppercase tracking-wider font-semibold text-text-disabled dark:text-text-disabled-dark bg-surface-raised rounded px-1 py-px">
                        {badge}
                    </span>
                )}
                {table.rlsEnabled ? (
                    <Tooltip title={t("studio_rls_enabled")}>
                        <div className="w-1.5 h-1.5 rounded-full bg-green-500"/>
                    </Tooltip>
                ) : (
                    <Tooltip title={t("studio_rls_disabled")}>
                        <div className="w-1.5 h-1.5 rounded-full bg-orange-400 opacity-50"/>
                    </Tooltip>
                )}
                <span className="text-[10px] opacity-40 group-hover:opacity-100 min-w-[1.2rem] text-right font-medium">
                    {table.policies.length}
                </span>
            </div>
        </button>
    );
}

export const RLSEditor = ({ apiUrl = "" }: { apiUrl?: string }) => {
    const [mode, setMode] = useState<"inspector" | "direct">("inspector");
    // Both tabs are about one table: the one in the URL.
    const [searchParams, setSearchParams] = useSearchParams();
    const showTable = (table: string) => setSearchParams(prev => {
        const params = new URLSearchParams(prev);
        params.set(RLS_TABLE_PARAM, table);
        return params;
    }, { replace: true });
    const { t } = useTranslation();

    return (
        <div className="flex flex-col h-full w-full overflow-hidden">
            <Tabs
                value={mode}
                onValueChange={(v) => { if (v === "inspector" || v === "direct") setMode(v); }}
                variant="boxy"
                className="border-b border-hairline px-4 bg-surface-sheet shrink-0"
            >
                <Tab value="inspector">{t("studio_rls_tab_inspector")}</Tab>
                <Tab value="direct">{t("studio_rls_tab_direct")}</Tab>
            </Tabs>
            <div className="flex-1 min-h-0 overflow-hidden">
                {mode === "direct" ? <DirectRlsPoliciesPanel initialTable={searchParams.get(RLS_TABLE_PARAM)} onTableChange={showTable}/> : <RLSEditorInspector apiUrl={apiUrl} />}
            </div>
        </div>
    );
};

const RLSEditorInspector = ({ apiUrl: _apiUrl = "" }: { apiUrl?: string }) => {
    const { databaseAdmin } = useCorabaseContext();
    const descriptors = useTableDescriptors();
    const declaredTables = descriptors.tables;
    const { t } = useTranslation();

    const [searchParams, setSearchParams] = useSearchParams();
    const linkedTable = searchParams.get(RLS_TABLE_PARAM);

    const [isLoading, setIsLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [tables, setTables] = useState<TableRLSStatus[]>([]);
    // The selection is the link itself, so another view can open a table here
    // and a selection made here can be shared. Only this view's own parameter
    // is touched: the hosted console keeps its own in the same query string.
    const selectedTable = linkedTable;
    const setSelectedTable = useCallback((next: string | null | ((previous: string | null) => string | null)) => {
        setSearchParams(prev => {
            const current = prev.get(RLS_TABLE_PARAM);
            const value = typeof next === "function" ? next(current) : next;
            if (value === current) return prev;
            const params = new URLSearchParams(prev);
            if (value) params.set(RLS_TABLE_PARAM, value); else params.delete(RLS_TABLE_PARAM);
            return params;
        }, { replace: true });
    }, [setSearchParams]);
    const [junctionTableNames, setJunctionTableNames] = useState<Set<string>>(new Set());
    /** Tables of Corabase's schema a request can reach; `undefined` when unknown. See {@link readReachableOwnTables}. */
    const [reachableOwnTables, setReachableOwnTables] = useState<ReadonlySet<string>>();
    // Read by the catalogue fetch through a ref: react-router hands out a new
    // `setSearchParams` whenever the query changes, and the fetch must not run
    // again because a table was picked.
    const setSelectedTableRef = useRef(setSelectedTable);
    setSelectedTableRef.current = setSelectedTable;

    const [sidebarOpen, setSidebarOpen] = useState(false);
    const pickTable = (key: string) => {
        setSelectedTable(key);
        setSidebarOpen(false);
    };

    const [sidebarSize, setSidebarSize] = useState(() => {
        try {
            adoptLegacyStoredValue("corabase_rls_editor_sidebar_size", localStorage);
            const saved = localStorage.getItem("corabase_rls_editor_sidebar_size");
            return saved !== null ? parseFloat(saved) : 20;
        } catch (e) {
            return 20;
        }
    });

    const [expandedSections, setExpandedSections] = useState<Record<string, boolean>>({
        collection: true,
        other: true,
        internal: false
    });

    // Sidebar tab: "tables" or "info"
    const [sidebarTab, setSidebarTab] = useState<"tables" | "info">("tables");

    useEffect(() => {
        try {
            localStorage.setItem("corabase_rls_editor_sidebar_size", sidebarSize.toString());
        } catch (e) { /* ignore */ }
    }, [sidebarSize]);

    const fetchRLSData = useCallback(async () => {
        if (!databaseAdmin?.executeSql) {
            setError(t("studio_sql_sql_not_supported"));
            setIsLoading(false);
            return;
        }

        setIsLoading(true);
        setError(null);
        try {
            // 1. Fetch tables and whether RLS is enabled
            const tablesSql = `
                SELECT 
                    schemaname, 
                    tablename, 
                    rowsecurity 
                FROM pg_tables 
                WHERE schemaname NOT IN ('information_schema', 'pg_catalog')
                ORDER BY schemaname, tablename;
            `;

            // 2. Fetch all policies
            const policiesSql = `
                SELECT 
                    schemaname,
                    tablename,
                    policyname,
                    permissive,
                    roles,
                    cmd,
                    qual,
                    with_check
                FROM pg_policies
                WHERE schemaname NOT IN ('information_schema', 'pg_catalog');
            `;

            // Asked for together: none of them needs another's answer.
            // Junction detection is best-effort, and so is who reaches our own tables.
            const [tablesResult, policiesResult, junctionResult, reachable] = await Promise.all([
                databaseAdmin.executeSql(tablesSql),
                databaseAdmin.executeSql(policiesSql),
                databaseAdmin.executeSql(JUNCTION_TABLES_SQL).catch(() => undefined),
                readReachableOwnTables(databaseAdmin.executeSql.bind(databaseAdmin))
            ]);

            const extractRows = (result: unknown): Record<string, unknown>[] => {
                if (result && typeof result === "object" && "rows" in result && Array.isArray((result as { rows: Record<string, unknown>[] }).rows)) {
                    return (result as { rows: Record<string, unknown>[] }).rows;
                }
                if (Array.isArray(result)) return result as Record<string, unknown>[];
                return [];
            };

            const tRows = extractRows(tablesResult);
            const pRows = extractRows(policiesResult);

            const tableMap: Record<string, TableRLSStatus> = {};

            tRows.forEach((tRow: Record<string, unknown>) => {
                const t = tRow as { schemaname?: string, SCHEMANAME?: string, tablename?: string, TABLENAME?: string, rowsecurity?: boolean, ROWSECURITY?: boolean };
                const schema = t.schemaname || t.SCHEMANAME || "public";
                const table = t.tablename || t.TABLENAME || "";
                const rlsEnabled = t.rowsecurity || t.ROWSECURITY || false;

                const key = `${schema}.${table}`;
                tableMap[key] = {
                    schemaName: schema,
                    tableName: table,
                    rlsEnabled: rlsEnabled,
                    policies: []
                };
            });

            pRows.forEach((pRow: Record<string, unknown>) => {
                const p = pRow as { schemaname?: string, SCHEMANAME?: string, tablename?: string, TABLENAME?: string, roles?: string | string[], ROLES?: string | string[], policyname?: string, POLICYNAME?: string, permissive?: "PERMISSIVE" | "RESTRICTIVE", PERMISSIVE?: "PERMISSIVE" | "RESTRICTIVE", cmd?: "SELECT" | "INSERT" | "UPDATE" | "DELETE" | "ALL", CMD?: "SELECT" | "INSERT" | "UPDATE" | "DELETE" | "ALL", qual?: string | null, QUAL?: string | null, with_check?: string | null, WITH_CHECK?: string | null };
                const schema = p.schemaname || p.SCHEMANAME || "public";
                const table = p.tablename || p.TABLENAME || "";
                const key = `${schema}.${table}`;

                if (tableMap[key]) {
                    const parsedRoles = readPolicyRoles(p.roles || p.ROLES);

                    tableMap[key].policies.push({
                        policyname: p.policyname || p.POLICYNAME || "",
                        tablename: table,
                        permissive: p.permissive || p.PERMISSIVE || "PERMISSIVE",
                        roles: parsedRoles,
                        cmd: p.cmd || p.CMD || "ALL",
                        qual: p.qual || p.QUAL || null,
                        with_check: p.with_check || p.WITH_CHECK || null
                    });
                }
            });

            const sortedTables = Object.values(tableMap).sort((a, b) => a.tableName.localeCompare(b.tableName));
            setTables(sortedTables);
            setReachableOwnTables(reachable);

            // Detect junction tables (where all columns are FKs)
            if (junctionResult) {
                setJunctionTableNames(new Set(
                    extractRows(junctionResult).map((r: Record<string, unknown>) => r.table_name as string).filter(Boolean)
                ));
            }

            if (sortedTables.length > 0) {
                // Auto-select first public/collection table, skip internal —
                // when nothing is selected yet. Read through the updater, not
                // a dependency: depending on the selection made picking a
                // table re-read the whole catalogue, and the first load (which
                // picks one) run twice.
                const firstUserTable = sortedTables.find(t => !CORABASE_INTERNAL_SCHEMAS.includes(t.schemaName)) ?? sortedTables[0];
                setSelectedTableRef.current(previous => previous ?? `${firstUserTable.schemaName}.${firstUserTable.tableName}`);
            }

        } catch (e: unknown) {
            console.error("RLS fetch error:", e);
            setError(t("studio_rls_fetch_failed", { error: e instanceof Error ? e.message : String(e) }));
        } finally {
            setIsLoading(false);
        }
    }, [databaseAdmin, t]);

    useEffect(() => {
        fetchRLSData();
    }, [fetchRLSData]);

    const activeTableData = useMemo(() => {
        if (!selectedTable) return null;
        return tables.find(t => `${t.schemaName}.${t.tableName}` === selectedTable) || null;
    }, [selectedTable, tables]);

    const servedJunctions = useMemo(() => servedJunctionsOf(declaredTables), [declaredTables]);

    /** Categorize tables into 4 buckets for the sidebar. */
    const categorizedTables = useMemo(() => {
        const groups: Record<TableCategory, TableRLSStatus[]> = {
            collection: [],
            junction: [],
            internal: [],
            other: []
        };
        tables.forEach(table => {
            const isMapped = declaredTables.some(descriptor => mapsTable(descriptor, table));
            const isJunction = junctionTableNames.has(table.tableName) || servedJunctions.has(`${table.schemaName}.${table.tableName}`);
            groups[classifyTableClient(table.tableName, table.schemaName, isJunction, isMapped)].push(table);
        });
        return groups;
    }, [tables, junctionTableNames, servedJunctions, declaredTables]);

    // Stats for the info tab
    const rlsStats = useMemo(() => {
        const total = tables.length;
        const enabled = tables.filter(t => t.rlsEnabled).length;
        const withPolicies = tables.filter(t => t.policies.length > 0).length;
        const totalPolicies = tables.reduce((sum, t) => sum + t.policies.length, 0);
        // In Corabase's own schema, only those a request can reach: on the rest
        // RLS has nothing to protect.
        const exposed = tables.filter(t => !t.rlsEnabled
            && (t.schemaName !== CORABASE_SCHEMA || !reachableOwnTables || reachableOwnTables.has(t.tableName))).length;
        return { total, enabled, withPolicies, totalPolicies, exposed };
    }, [tables, reachableOwnTables]);

    return (
        <div className="flex h-full w-full bg-surface-card overflow-hidden text-text-primary dark:text-text-primary-dark">
            <SidebarPanels
                sidebarLabel={t("studio_rls_sidebar_tables")}
                sidebarOpen={sidebarOpen}
                onSidebarOpenChange={setSidebarOpen}
                sizePercent={sidebarSize}
                onSizeChange={setSidebarSize}
                minSizePx={220}
                sidebar={
                    <div className={cls("flex flex-col h-full w-full bg-surface-card border-r", defaultBorderMixin)}>
                        <div className={cls("flex items-center justify-between pl-2 pr-2 border-b bg-surface-sheet shrink-0", defaultBorderMixin)}>
                            <Tabs value={sidebarTab} onValueChange={(v) => setSidebarTab(v as "tables" | "info")} variant="boxy" className="w-[unset] flex-shrink-0">
                                <Tab value="tables">{t("studio_rls_sidebar_tables")}</Tab>
                                <Tab value="info">{t("studio_rls_sidebar_info")}</Tab>
                            </Tabs>
                            <IconButton aria-label={t("refresh")} size="small" onClick={fetchRLSData} title={t("refresh")}>
                                <RefreshCwIcon size={iconSize.smallest}/>
                            </IconButton>
                        </div>

                        <div className="flex-grow overflow-hidden relative">
                            {sidebarTab === "tables" && (
                                <div className="flex flex-col h-full">
                                    <div className="flex-grow overflow-y-auto no-scrollbar p-1">
                                        {isLoading && tables.length === 0 ? (
                                            <div className="flex justify-center p-4"><CircularProgress size="small"/></div>
                                        ) : tables.length === 0 ? (
                                            <div className="p-4 text-center">
                                                <Typography variant="caption" className="text-text-disabled dark:text-text-disabled-dark italic">{t("studio_rls_no_tables")}</Typography>
                                            </div>
                                        ) : (
                                            <>
                                            {/* ── Served tables: what the API serves, and the junction
                                                tables its relations read through. Declared or read
                                                from the database, the server's answer is the same. ── */}
                                            {(categorizedTables.collection.length > 0 || categorizedTables.junction.length > 0) && (
                                                <SidebarSection
                                                    title={t("studio_rls_served_tables")}
                                                    icon={<DatabaseIcon size={12} className="text-primary dark:text-primary-light"/>}
                                                    expanded={expandedSections.collection ?? true}
                                                    onToggle={() => setExpandedSections(prev => ({ ...prev, collection: !(prev.collection ?? true) }))}
                                                >
                                                    {categorizedTables.collection.map(table => (
                                                        <SidebarTableRow
                                                            key={`${table.schemaName}.${table.tableName}`}
                                                            table={table}
                                                            isSelected={selectedTable === `${table.schemaName}.${table.tableName}`}
                                                            onSelect={() => pickTable(`${table.schemaName}.${table.tableName}`)}
                                                            t={t}
                                                        />
                                                    ))}
                                                    {categorizedTables.junction.map(table => (
                                                        <SidebarTableRow
                                                            key={`${table.schemaName}.${table.tableName}`}
                                                            table={table}
                                                            isSelected={selectedTable === `${table.schemaName}.${table.tableName}`}
                                                            onSelect={() => pickTable(`${table.schemaName}.${table.tableName}`)}
                                                            badge="Junction"
                                                            dimmed
                                                            t={t}
                                                        />
                                                    ))}
                                                </SidebarSection>
                                            )}

                                            {/* ── Not served: in the database, but the API does not serve
                                                them (no row-level security, or not declared). The one
                                                section that warrants the warning. ── */}
                                            {categorizedTables.other.length > 0 && (
                                                <SidebarSection
                                                    title={t("studio_rls_not_served")}
                                                    icon={<AlertTriangleIcon size={12} className="text-yellow-500 dark:text-yellow-400"/>}
                                                    expanded={expandedSections.other ?? true}
                                                    onToggle={() => setExpandedSections(prev => ({ ...prev, other: !(prev.other ?? true) }))}
                                                >
                                                    {categorizedTables.other.map(table => (
                                                        <SidebarTableRow
                                                            key={`${table.schemaName}.${table.tableName}`}
                                                            table={table}
                                                            isSelected={selectedTable === `${table.schemaName}.${table.tableName}`}
                                                            onSelect={() => pickTable(`${table.schemaName}.${table.tableName}`)}
                                                            t={t}
                                                        />
                                                    ))}
                                                </SidebarSection>
                                            )}

                                            {/* ── Corabase Internal ── */}
                                            {categorizedTables.internal.length > 0 && (
                                                <SidebarSection
                                                    title={t("studio_rls_internal")}
                                                    icon={<LockIcon size={12} className="text-text-disabled dark:text-text-disabled-dark"/>}
                                                    expanded={expandedSections.internal ?? false}
                                                    onToggle={() => setExpandedSections(prev => ({ ...prev, internal: !(prev.internal ?? false) }))}
                                                    count={categorizedTables.internal.length}
                                                >
                                                    {categorizedTables.internal.map(table => (
                                                        <SidebarTableRow
                                                            key={`${table.schemaName}.${table.tableName}`}
                                                            table={table}
                                                            isSelected={selectedTable === `${table.schemaName}.${table.tableName}`}
                                                            onSelect={() => pickTable(`${table.schemaName}.${table.tableName}`)}
                                                            dimmed
                                                            t={t}
                                                        />
                                                    ))}
                                                </SidebarSection>
                                            )}
                                            </>
                                        )}
                                    </div>
                                </div>
                            )}

                            {sidebarTab === "info" && (
                                <div className="flex flex-col h-full">
                                    <div className="flex-grow overflow-y-auto p-3 space-y-3 no-scrollbar">
                                        <div className={cls("p-3 rounded-lg border bg-surface-card", defaultBorderMixin)}>
                                            <div className="flex items-center gap-2 mb-2">
                                                <ShieldIcon size={iconSize.smallest} className="text-primary"/>
                                                <Typography variant="body2" className="font-semibold text-[13px]">{t("studio_rls_info_title")}</Typography>
                                            </div>
                                            <Typography variant="caption" className="text-text-secondary dark:text-text-secondary-dark text-xs leading-relaxed block">
                                                {t("studio_rls_info_body")}
                                            </Typography>
                                        </div>

                                        <div className="space-y-2">
                                            <div className={cls("p-2.5 rounded border bg-surface-card flex items-center justify-between", defaultBorderMixin)}>
                                                <Typography variant="caption" className="text-text-secondary dark:text-text-secondary-dark text-xs">{t("studio_rls_total_tables")}</Typography>
                                                <Typography variant="body2" className="font-mono text-[13px] font-medium">{rlsStats.total}</Typography>
                                            </div>
                                            <div className={cls("p-2.5 rounded border bg-surface-card flex items-center justify-between", defaultBorderMixin)}>
                                                <Typography variant="caption" className="text-text-secondary dark:text-text-secondary-dark text-xs">{t("studio_rls_enabled")}</Typography>
                                                <div className="flex items-center gap-1.5">
                                                    <div className="w-1.5 h-1.5 rounded-full bg-green-500"/>
                                                    <Typography variant="body2" className="font-mono text-[13px] font-medium">{rlsStats.enabled}</Typography>
                                                </div>
                                            </div>
                                            <div className={cls("p-2.5 rounded border bg-surface-card flex items-center justify-between", defaultBorderMixin)}>
                                                <Typography variant="caption" className="text-text-secondary dark:text-text-secondary-dark text-xs">{t("studio_rls_with_policies")}</Typography>
                                                <Typography variant="body2" className="font-mono text-[13px] font-medium">{rlsStats.withPolicies}</Typography>
                                            </div>
                                            <div className={cls("p-2.5 rounded border bg-surface-card flex items-center justify-between", defaultBorderMixin)}>
                                                <Typography variant="caption" className="text-text-secondary dark:text-text-secondary-dark text-xs">{t("studio_rls_total_policies")}</Typography>
                                                <Typography variant="body2" className="font-mono text-[13px] font-medium">{rlsStats.totalPolicies}</Typography>
                                            </div>
                                        </div>

                                        {/* Security health indicators */}
                                        {rlsStats.exposed > 0 && (
                                            <div className={cls("p-2.5 rounded border border-yellow-200 dark:border-yellow-900/50 bg-yellow-50 dark:bg-yellow-900/20 flex items-start gap-2", defaultBorderMixin)}>
                                                <AlertTriangleIcon size={14} className="text-yellow-600 dark:text-yellow-500 mt-0.5 shrink-0"/>
                                                <div>
                                                    <Typography variant="caption" className="text-yellow-800 dark:text-yellow-400 text-xs font-semibold block">
                                                        {t("studio_rls_without_rls", { count: rlsStats.exposed })}
                                                    </Typography>
                                                    <Typography variant="caption" className="text-yellow-700 dark:text-yellow-600 text-xs block mt-0.5">
                                                        {t("studio_rls_without_rls_body")}
                                                    </Typography>
                                                </div>
                                            </div>
                                        )}

                                        {rlsStats.enabled > 0 && rlsStats.enabled - rlsStats.withPolicies > 0 && (
                                            <div className={cls("p-2.5 rounded border border-blue-200 dark:border-blue-900/50 bg-blue-50 dark:bg-blue-900/20 flex items-start gap-2", defaultBorderMixin)}>
                                                <ShieldIcon size={14} className="text-blue-600 dark:text-blue-400 mt-0.5 shrink-0"/>
                                                <div>
                                                    <Typography variant="caption" className="text-blue-800 dark:text-blue-300 text-xs font-semibold block">
                                                        {t("studio_rls_no_policy_tables", { count: rlsStats.enabled - rlsStats.withPolicies })}
                                                    </Typography>
                                                    <Typography variant="caption" className="text-blue-700 dark:text-blue-500 text-xs block mt-0.5">
                                                        {t("studio_rls_no_policy_tables_body")}
                                                    </Typography>
                                                </div>
                                            </div>
                                        )}
                                    </div>
                                </div>
                            )}
                        </div>
                    </div>
                }
                content={
                    <div className="flex-grow flex flex-col min-w-0 h-full w-full bg-surface-card">
                        <div className={cls("flex items-center justify-between pr-2 border-b bg-surface-sheet h-[42px] shrink-0", defaultBorderMixin)}>
                            <div className="flex items-center flex-grow overflow-hidden px-4 gap-3">
                                <Typography variant="subtitle2" className="font-mono text-text-secondary dark:text-text-secondary-dark truncate">
                                    {activeTableData ? `${activeTableData.schemaName}.${activeTableData.tableName}` : t("studio_rls_select_table")}
                                </Typography>
                                {activeTableData && (
                                    <Chip size="smallest" colorScheme={activeTableData.rlsEnabled ? "greenLight" : "orangeLight"}>
                                        {activeTableData.rlsEnabled ? t("studio_rls_enabled") : t("studio_rls_disabled")}
                                    </Chip>
                                )}
                            </div>
                            <IconButton aria-label={t("refresh")} size="small" onClick={fetchRLSData}>
                                <RefreshCwIcon size={iconSize.smallest}/>
                            </IconButton>
                        </div>

                        {isLoading && !activeTableData ? (
                            <div className="flex-grow flex items-center justify-center h-full">
                                <CircularProgress size="small"/>
                            </div>
                        ) : error ? (
                            <div className="p-6 h-full flex items-center justify-center">
                                <ErrorView title={t("studio_rls_error")} error={error} onRetry={fetchRLSData}/>
                            </div>
                        ) : !activeTableData ? (
                            <div className="flex-grow flex items-center justify-center text-text-disabled dark:text-text-disabled-dark h-full">
                                <Typography variant="body2">{t("studio_rls_select_table")}</Typography>
                            </div>
                        ) : (
                            <div className="p-6 pt-4 flex-grow overflow-auto bg-surface-sheet">
                                <div className="max-w-4xl mx-auto">
                                    <TablePolicies
                                        key={`${activeTableData.schemaName}.${activeTableData.tableName}`}
                                        schemaName={activeTableData.schemaName}
                                        tableName={activeTableData.tableName}
                                        rlsEnabled={activeTableData.rlsEnabled}
                                        policies={activeTableData.policies}
                                        isJunction={junctionTableNames.has(activeTableData.tableName)}
                                        onChanged={fetchRLSData}
                                    />
                                </div>
                            </div>
                        )}
                    </div>
                }
            />
        </div>
    );
};
