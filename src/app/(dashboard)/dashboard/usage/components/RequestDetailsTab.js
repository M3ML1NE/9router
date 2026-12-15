"use client";

import { useState, useEffect, useCallback, useRef, useMemo } from "react";
import Card from "@/shared/components/Card";
import Button from "@/shared/components/Button";
import Drawer from "@/shared/components/Drawer";
import Pagination from "@/shared/components/Pagination";
import { cn } from "@/shared/utils/cn";
import { AI_PROVIDERS, getProviderByAlias } from "@/shared/constants/providers";
import { getInputTokens, getOutputTokens, getCachedTokens, getCacheCreationTokens } from "./tokenDisplay";

let providerNameCacheGlobal = null;
let providerNodesCacheGlobal = null;

async function fetchProviderNames() {
  if (providerNameCacheGlobal && providerNodesCacheGlobal) {
    return { providerNameCache: providerNameCacheGlobal, providerNodesCache: providerNodesCacheGlobal };
  }

  const nodesRes = await fetch("/api/provider-nodes");
  const nodesData = await nodesRes.json();
  const nodes = nodesData.nodes || [];
  providerNodesCacheGlobal = {};

  for (const node of nodes) {
    providerNodesCacheGlobal[node.id] = node.name;
  }

  providerNameCacheGlobal = {
    ...AI_PROVIDERS,
    ...providerNodesCacheGlobal,
  };

  return { providerNameCache: providerNameCacheGlobal, providerNodesCache: providerNodesCacheGlobal };
}

function getProviderName(providerId, cache) {
  if (!providerId) return "—";
  if (typeof providerId === "object") {
    return providerId.name || providerId.id || "—";
  }
  if (cache) {
    const cached = cache[providerId];
    if (typeof cached === "string") return cached;
    if (cached?.name) return cached.name;
  }
  const providerConfig = getProviderByAlias(providerId) || AI_PROVIDERS[providerId];
  return providerConfig?.name || String(providerId);
}

function formatDuration(ms) {
  if (!ms || ms <= 0) return "—";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(2)}s`;
  const mins = Math.floor(ms / 60000);
  const secs = Math.round((ms % 60000) / 1000);
  return `${mins}m ${secs}s`;
}

function formatCompactTokens(num) {
  if (!num || num <= 0) return "0";
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(2)}M`;
  if (num >= 1_000) return `${(num / 1_000).toFixed(1)}K`;
  return num.toLocaleString();
}

function formatCost(cost) {
  const n = Number(cost || 0);
  if (!Number.isFinite(n) || n <= 0) return "$0.00";
  if (n < 0.0001) return "<$0.0001";
  if (n < 0.01) return `$${n.toFixed(4)}`;
  return `$${n.toFixed(2)}`;
}

function formatRelativeTime(timestamp, nowMs) {
  if (!timestamp) return "—";
  const ts = new Date(timestamp).getTime();
  if (Number.isNaN(ts)) return "—";
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 5) return "just now";
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return `${Math.floor(diffHr / 24)}d ago`;
}

function formatClock(timestamp) {
  if (!timestamp) return "—";
  const d = new Date(timestamp);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function formatFullTimestamp(timestamp) {
  if (!timestamp) return "—";
  const d = new Date(timestamp);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString();
}

function getStatusMeta(detail) {
  const rawStatus = (detail?.status || "").toLowerCase();
  const httpCode =
    detail?.response?.status ||
    detail?.response?.statusCode ||
    detail?.providerResponse?.status ||
    null;

  if (rawStatus === "error" || rawStatus === "failed" || detail?.response?.error || (httpCode && httpCode >= 400)) {
    return {
      key: "error",
      label: httpCode ? `ERR ${httpCode}` : "ERROR",
      className: "bg-red-500/15 text-red-600 dark:text-red-400 border-red-500/25",
      dotClass: "bg-red-500",
    };
  }
  if (rawStatus === "streaming" || rawStatus === "pending" || rawStatus === "in_progress") {
    return {
      key: "streaming",
      label: "LIVE",
      className: "bg-amber-500/15 text-amber-600 dark:text-amber-400 border-amber-500/25",
      dotClass: "bg-amber-500 animate-pulse",
    };
  }
  return {
    key: "success",
    label: httpCode ? `${httpCode}` : "200",
    className: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/25",
    dotClass: "bg-emerald-500",
  };
}

function CollapsibleSection({ title, children, defaultOpen = false, icon = null }) {
  const [isOpen, setIsOpen] = useState(defaultOpen);

  return (
    <div className="border border-black/5 dark:border-white/10 rounded-lg overflow-hidden">
      <button
        type="button"
        onClick={() => setIsOpen(!isOpen)}
        className="w-full flex items-center justify-between p-3 bg-black/[0.02] dark:bg-white/[0.03] hover:bg-black/[0.04] dark:hover:bg-white/[0.06] transition-colors"
      >
        <div className="flex items-center gap-2">
          {icon && <span className="material-symbols-outlined text-[18px] text-text-muted">{icon}</span>}
          <span className="font-semibold text-sm text-text-main">{title}</span>
        </div>
        <span
          className={cn(
            "material-symbols-outlined text-[20px] text-text-muted transition-transform duration-200",
            isOpen ? "rotate-90" : ""
          )}
        >
          chevron_right
        </span>
      </button>

      {isOpen && (
        <div className="p-4 border-t border-black/5 dark:border-white/10">
          {children}
        </div>
      )}
    </div>
  );
}

export default function RequestDetailsTab() {
  const [details, setDetails] = useState([]);
  const [pagination, setPagination] = useState({
    page: 1,
    pageSize: 20,
    totalItems: 0,
    totalPages: 0,
  });
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [liveEnabled, setLiveEnabled] = useState(true);
  const [lastUpdated, setLastUpdated] = useState(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [newIds, setNewIds] = useState(() => new Set());
  const [selectedDetail, setSelectedDetail] = useState(null);
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const [providers, setProviders] = useState([]);
  const [apiKeys, setApiKeys] = useState([]);
  const [providerNameCache, setProviderNameCache] = useState(null);
  const [searchInput, setSearchInput] = useState("");
  const [filters, setFilters] = useState({
    search: "",
    status: "",
    provider: "",
    apiKeyId: "",
    startDate: "",
    endDate: "",
  });

  const knownIdsRef = useRef(new Set());
  const initialLoadedRef = useRef(false);
  const inFlightRef = useRef(false);

  // Debounce search input -> filters.search
  useEffect(() => {
    const timer = setTimeout(() => {
      setFilters((prev) => {
        if (prev.search === searchInput.trim()) return prev;
        return { ...prev, search: searchInput.trim() };
      });
      setPagination((prev) => (prev.page === 1 ? prev : { ...prev, page: 1 }));
    }, 300);
    return () => clearTimeout(timer);
  }, [searchInput]);

  // Tick relative clock every 5s so "just now / 15s ago" stays fresh
  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 5000);
    return () => clearInterval(timer);
  }, []);

  const fetchProviders = useCallback(async () => {
    try {
      const [provRes, keysRes] = await Promise.all([
        fetch("/api/usage/providers"),
        fetch("/api/keys"),
      ]);
      if (provRes.ok) {
        const data = await provRes.json();
        setProviders(data.providers || []);
      }
      if (keysRes.ok) {
        const data = await keysRes.json();
        setApiKeys(data.keys || []);
      }
    } catch (error) {
      console.error("Failed to fetch providers/keys:", error);
    }
  }, []);

  const fetchDetails = useCallback(
    async ({ silent = false } = {}) => {
      if (inFlightRef.current && silent) return;
      inFlightRef.current = true;
      if (silent) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      try {
        const params = new URLSearchParams({
          page: pagination.page.toString(),
          pageSize: pagination.pageSize.toString(),
        });

        if (filters.search) params.append("search", filters.search);
        if (filters.status) params.append("status", filters.status);
        if (filters.provider) params.append("provider", filters.provider);
        if (filters.apiKeyId) params.append("apiKeyId", filters.apiKeyId);
        if (filters.startDate) params.append("startDate", filters.startDate);
        if (filters.endDate) params.append("endDate", filters.endDate);

        const response = await fetch(`/api/usage/request-details?${params.toString()}`, {
          cache: "no-store",
        });
        if (response.ok) {
          const data = await response.json();
          const incoming = data.details || [];

          if (initialLoadedRef.current && silent) {
            const arrived = incoming
              .map((d) => d.id)
              .filter((id) => id && !knownIdsRef.current.has(id));
            if (arrived.length > 0) {
              setNewIds((prev) => {
                const next = new Set(prev);
                for (const id of arrived) next.add(id);
                return next;
              });
              setTimeout(() => {
                setNewIds((prev) => {
                  const next = new Set(prev);
                  for (const id of arrived) next.delete(id);
                  return next;
                });
              }, 2600);
            }
          }

          knownIdsRef.current = new Set(incoming.map((d) => d.id).filter(Boolean));
          initialLoadedRef.current = true;

          setDetails(incoming);
          setPagination((prev) => ({
            ...prev,
            totalItems: data.pagination?.totalItems || 0,
            totalPages: data.pagination?.totalPages || 0,
          }));
          setLastUpdated(data.serverTime || new Date().toISOString());
          setNowMs(Date.now());
        }
      } catch (error) {
        console.error("Failed to fetch request details:", error);
      } finally {
        inFlightRef.current = false;
        setLoading(false);
        setRefreshing(false);
      }
    },
    [pagination.page, pagination.pageSize, filters]
  );

  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (!cancelled) await fetchProviders();
      const { providerNameCache: cache } = await fetchProviderNames();
      if (!cancelled) setProviderNameCache(cache);
    })();
    return () => {
      cancelled = true;
    };
  }, [fetchProviders]);

  useEffect(() => {
    const timer = setTimeout(() => {
      fetchDetails({ silent: false });
    }, 0);
    return () => clearTimeout(timer);
  }, [fetchDetails]);

  // Live streaming via SSE (/api/usage/stream) + 3s fallback poll when on page 1
  const isLiveActive = liveEnabled && pagination.page === 1;

  useEffect(() => {
    if (!isLiveActive) return undefined;

    let debounceTimer = null;
    const triggerSilentRefresh = () => {
      if (typeof document !== "undefined" && document.hidden) return;
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        fetchDetails({ silent: true });
      }, 450);
    };

    let eventSource = null;
    try {
      eventSource = new EventSource("/api/usage/stream");
      eventSource.onmessage = triggerSilentRefresh;
      eventSource.onerror = () => {
        // Fallback polling keeps live updates flowing even if SSE drops
      };
    } catch {
      // EventSource not available
    }

    const pollInterval = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      fetchDetails({ silent: true });
    }, 3000);

    const handleVisibility = () => {
      if (!document.hidden) fetchDetails({ silent: true });
    };
    document.addEventListener("visibilitychange", handleVisibility);

    return () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      if (eventSource) eventSource.close();
      clearInterval(pollInterval);
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, [isLiveActive, fetchDetails]);

  const handleFilterChange = (key, value) => {
    setFilters((prev) => ({ ...prev, [key]: value }));
    setPagination((prev) => ({ ...prev, page: 1 }));
  };

  const handleClearFilters = () => {
    setSearchInput("");
    setFilters({
      search: "",
      status: "",
      provider: "",
      apiKeyId: "",
      startDate: "",
      endDate: "",
    });
    setPagination((prev) => ({ ...prev, page: 1 }));
  };

  const handleViewDetail = async (id) => {
    try {
      const response = await fetch(`/api/usage/request-details/${id}`, { cache: "no-store" });
      if (response.ok) {
        const data = await response.json();
        const rowMatch = details.find((d) => d.id === id);
        setSelectedDetail({
          ...data,
          cost: data.cost ?? rowMatch?.cost ?? 0,
          tps: data.tps ?? rowMatch?.tps ?? null,
          accountName: data.accountName ?? rowMatch?.accountName ?? null,
        });
        setIsDrawerOpen(true);
      }
    } catch (error) {
      console.error("Failed to fetch request detail:", error);
    }
  };

  const hasActiveFilters = Boolean(
    filters.search || filters.status || filters.provider || filters.apiKeyId || filters.startDate || filters.endDate
  );

  // Page-level KPI summary
  const summary = useMemo(() => {
    let successCount = 0;
    let errorCount = 0;
    let totalIn = 0;
    let totalOut = 0;
    let totalCached = 0;
    let totalCost = 0;
    let latencySum = 0;
    let latencyCount = 0;
    let ttftSum = 0;
    let ttftCount = 0;
    let tpsSum = 0;
    let tpsCount = 0;

    for (const item of details) {
      const st = getStatusMeta(item).key;
      if (st === "error") errorCount += 1;
      else successCount += 1;

      totalIn += getInputTokens(item.tokens);
      totalOut += getOutputTokens(item.tokens);
      totalCached += getCachedTokens(item.tokens);
      totalCost += Number(item.cost || 0);

      if (item.latency?.total > 0) {
        latencySum += item.latency.total;
        latencyCount += 1;
      }
      if (item.latency?.ttft > 0) {
        ttftSum += item.latency.ttft;
        ttftCount += 1;
      }
      if (item.tps && item.tps > 0) {
        tpsSum += item.tps;
        tpsCount += 1;
      }
    }

    const count = details.length;
    const successRate = count > 0 ? Math.round((successCount / count) * 1000) / 10 : 100;
    const cacheHitPct = totalIn > 0 ? Math.round((totalCached / totalIn) * 100) : 0;

    return {
      count,
      successRate,
      errorCount,
      totalTokens: totalIn + totalOut,
      totalIn,
      totalOut,
      totalCached,
      cacheHitPct,
      totalCost,
      avgLatency: latencyCount > 0 ? latencySum / latencyCount : 0,
      avgTtft: ttftCount > 0 ? ttftSum / ttftCount : 0,
      avgTps: tpsCount > 0 ? Math.round((tpsSum / tpsCount) * 10) / 10 : 0,
    };
  }, [details]);

  const selectedStatus = selectedDetail ? getStatusMeta(selectedDetail) : null;
  const selectedErrorText =
    selectedDetail?.response?.error?.message ||
    (typeof selectedDetail?.response?.error === "string" ? selectedDetail.response.error : null) ||
    (selectedDetail?.response?.error ? JSON.stringify(selectedDetail.response.error) : null);

  return (
    <div className="space-y-4">
      {/* Live Status Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => {
              if (!liveEnabled && pagination.page !== 1) {
                setPagination((prev) => ({ ...prev, page: 1 }));
              }
              setLiveEnabled((v) => !v);
            }}
            className={cn(
              "inline-flex items-center gap-2 px-3 py-1.5 rounded-full text-xs font-semibold border transition-all",
              isLiveActive
                ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/30 hover:bg-emerald-500/15"
                : "bg-surface text-text-muted border-border hover:text-text-main"
            )}
            title={
              pagination.page > 1 && liveEnabled
                ? "Auto-refresh pauses on page > 1. Click to pause or go to page 1."
                : "Toggle real-time log updates"
            }
          >
            <span className="relative flex h-2 w-2">
              {isLiveActive && (
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
              )}
              <span
                className={cn(
                  "relative inline-flex rounded-full h-2 w-2",
                  isLiveActive ? "bg-emerald-500" : "bg-text-muted/50"
                )}
              />
            </span>
            {isLiveActive
              ? "Live"
              : liveEnabled && pagination.page > 1
              ? `Paused (Page ${pagination.page})`
              : "Paused"}
          </button>

          {lastUpdated && (
            <span className="text-xs text-text-muted font-mono">
              Updated {formatClock(lastUpdated)}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          <select
            value={pagination.pageSize}
            onChange={(e) =>
              setPagination((prev) => ({ ...prev, pageSize: Number(e.target.value), page: 1 }))
            }
            aria-label="Rows per page"
            className="h-8 px-2.5 rounded-lg bg-surface border border-border text-xs text-text-main focus:outline-none focus:ring-2 focus:ring-primary/50"
          >
            <option value={25}>25 / page</option>
            <option value={50}>50 / page</option>
            <option value={100}>100 / page</option>
          </select>

          <Button
            variant="outline"
            size="sm"
            onClick={() => fetchDetails({ silent: true })}
            disabled={refreshing}
          >
            <span
              className={cn(
                "material-symbols-outlined text-[16px] mr-1",
                refreshing ? "animate-spin" : ""
              )}
            >
              refresh
            </span>
            Refresh
          </Button>
        </div>
      </div>

      {/* KPI Summary Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
        <Card className="p-3.5">
          <div className="flex items-center justify-between text-xs text-text-muted mb-1">
            <span>Total Requests</span>
            <span className="material-symbols-outlined text-[16px] text-primary">receipt_long</span>
          </div>
          <div className="text-xl font-bold text-text-main font-mono">
            {pagination.totalItems.toLocaleString()}
          </div>
          <div className="text-[11px] text-text-muted mt-0.5">
            Showing {summary.count} on page {pagination.page}
          </div>
        </Card>

        <Card className="p-3.5">
          <div className="flex items-center justify-between text-xs text-text-muted mb-1">
            <span>Success Rate</span>
            <span className="material-symbols-outlined text-[16px] text-emerald-500">check_circle</span>
          </div>
          <div className="flex items-baseline gap-2">
            <span
              className={cn(
                "text-xl font-bold font-mono",
                summary.errorCount > 0 ? "text-amber-500" : "text-emerald-500"
              )}
            >
              {summary.successRate}%
            </span>
            {summary.errorCount > 0 && (
              <span className="text-[11px] px-1.5 py-0.5 rounded bg-red-500/15 text-red-500 font-semibold">
                {summary.errorCount} err
              </span>
            )}
          </div>
          <div className="text-[11px] text-text-muted mt-0.5">Current page</div>
        </Card>

        <Card className="p-3.5">
          <div className="flex items-center justify-between text-xs text-text-muted mb-1">
            <span>Tokens (Page)</span>
            <span className="material-symbols-outlined text-[16px] text-indigo-500">token</span>
          </div>
          <div className="text-xl font-bold text-text-main font-mono">
            {formatCompactTokens(summary.totalTokens)}
          </div>
          <div className="text-[11px] text-text-muted mt-0.5 flex items-center gap-1.5">
            <span>In {formatCompactTokens(summary.totalIn)}</span>
            <span>·</span>
            <span>Out {formatCompactTokens(summary.totalOut)}</span>
            {summary.cacheHitPct > 0 && (
              <span className="text-cyan-600 dark:text-cyan-400 font-medium">
                ({summary.cacheHitPct}% cache)
              </span>
            )}
          </div>
        </Card>

        <Card className="p-3.5">
          <div className="flex items-center justify-between text-xs text-text-muted mb-1">
            <span>Cost (Page)</span>
            <span className="material-symbols-outlined text-[16px] text-amber-500">payments</span>
          </div>
          <div className="text-xl font-bold text-amber-500 font-mono">
            {formatCost(summary.totalCost)}
          </div>
          <div className="text-[11px] text-text-muted mt-0.5">
            Avg {summary.count > 0 ? formatCost(summary.totalCost / summary.count) : "$0.00"} / req
          </div>
        </Card>

        <Card className="p-3.5 col-span-2 sm:col-span-1">
          <div className="flex items-center justify-between text-xs text-text-muted mb-1">
            <span>Avg Latency</span>
            <span className="material-symbols-outlined text-[16px] text-cyan-500">speed</span>
          </div>
          <div className="text-xl font-bold text-text-main font-mono">
            {formatDuration(summary.avgLatency)}
          </div>
          <div className="text-[11px] text-text-muted mt-0.5">
            TTFT {formatDuration(summary.avgTtft)}
            {summary.avgTps > 0 ? ` · ${summary.avgTps} t/s` : ""}
          </div>
        </Card>
      </div>

      {/* Filters */}
      <Card className="p-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 items-end">
          <div className="lg:col-span-2">
            <label className="block text-xs font-medium text-text-muted mb-1">Search Model / Provider</label>
            <div className="relative">
              <span className="material-symbols-outlined absolute left-2.5 top-1/2 -translate-y-1/2 text-[16px] text-text-muted pointer-events-none">
                search
              </span>
              <input
                type="text"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="gpt-6.3, muse-ember, openrouter..."
                className="w-full h-9 pl-8 pr-7 rounded-lg bg-surface border border-border text-sm text-text-main placeholder:text-text-muted/60 focus:outline-none focus:ring-2 focus:ring-primary/50"
              />
              {searchInput && (
                <button
                  type="button"
                  onClick={() => setSearchInput("")}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-text-muted hover:text-text-main"
                  aria-label="Clear search"
                >
                  <span className="material-symbols-outlined text-[16px]">close</span>
                </button>
              )}
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-text-muted mb-1">Status</label>
            <select
              value={filters.status}
              onChange={(e) => handleFilterChange("status", e.target.value)}
              className="w-full h-9 px-2.5 rounded-lg bg-surface border border-border text-sm text-text-main focus:outline-none focus:ring-2 focus:ring-primary/50"
            >
              <option value="">All Statuses</option>
              <option value="success">Success</option>
              <option value="error">Error</option>
              <option value="streaming">Streaming</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-text-muted mb-1">Provider</label>
            <select
              value={filters.provider}
              onChange={(e) => handleFilterChange("provider", e.target.value)}
              className="w-full h-9 px-2.5 rounded-lg bg-surface border border-border text-sm text-text-main focus:outline-none focus:ring-2 focus:ring-primary/50"
            >
              <option value="">All Providers</option>
              {providers.map((provider) => {
                const id = typeof provider === "object" ? provider.id : provider;
                const label =
                  typeof provider === "object"
                    ? provider.name || getProviderName(provider.id, providerNameCache)
                    : getProviderName(provider, providerNameCache);
                return (
                  <option key={id} value={id}>
                    {label}
                  </option>
                );
              })}
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-text-muted mb-1">API Key</label>
            <select
              value={filters.apiKeyId}
              onChange={(e) => handleFilterChange("apiKeyId", e.target.value)}
              className="w-full h-9 px-2.5 rounded-lg bg-surface border border-border text-sm text-text-main focus:outline-none focus:ring-2 focus:ring-primary/50"
            >
              <option value="">All API Keys</option>
              {apiKeys.map((k) => (
                <option key={k.id} value={k.id}>
                  {k.name}
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-end gap-2">
            <Button
              variant="ghost"
              size="sm"
              onClick={handleClearFilters}
              disabled={!hasActiveFilters}
              className="w-full h-9"
            >
              <span className="material-symbols-outlined text-[16px] mr-1">filter_alt_off</span>
              Reset
            </Button>
          </div>

          <div className="sm:col-span-1 lg:col-span-3">
            <label className="block text-xs font-medium text-text-muted mb-1">Start Date</label>
            <input
              type="datetime-local"
              value={filters.startDate}
              onChange={(e) => handleFilterChange("startDate", e.target.value)}
              className="w-full h-9 px-2.5 rounded-lg bg-surface border border-border text-sm text-text-main focus:outline-none focus:ring-2 focus:ring-primary/50"
            />
          </div>

          <div className="sm:col-span-1 lg:col-span-3">
            <label className="block text-xs font-medium text-text-muted mb-1">End Date</label>
            <input
              type="datetime-local"
              value={filters.endDate}
              onChange={(e) => handleFilterChange("endDate", e.target.value)}
              className="w-full h-9 px-2.5 rounded-lg bg-surface border border-border text-sm text-text-main focus:outline-none focus:ring-2 focus:ring-primary/50"
            />
          </div>
        </div>
      </Card>

      {/* Request Details Table */}
      <Card className="overflow-hidden">
        {loading ? (
          <div className="p-8 text-center text-text-muted">Loading request logs...</div>
        ) : details.length === 0 ? (
          <div className="p-10 text-center text-text-muted">
            <span className="material-symbols-outlined text-4xl opacity-40 block mb-2">receipt_long</span>
            No requests found matching the current filters.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="border-b border-black/5 dark:border-white/10 bg-black/[0.02] dark:bg-white/[0.02]">
                <tr className="text-left text-[11px] font-semibold uppercase tracking-wider text-text-muted">
                  <th className="py-3 px-4 whitespace-nowrap">Time</th>
                  <th className="py-3 px-3 whitespace-nowrap">Status</th>
                  <th className="py-3 px-4">Model / Provider</th>
                  <th className="py-3 px-3 whitespace-nowrap">API Key</th>
                  <th className="py-3 px-4 text-right whitespace-nowrap">Tokens</th>
                  <th className="py-3 px-3 text-right whitespace-nowrap">Cost</th>
                  <th className="py-3 px-4 text-right whitespace-nowrap">Latency / Speed</th>
                  <th className="py-3 px-3 text-right whitespace-nowrap">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-black/5 dark:divide-white/5">
                {details.map((detail) => {
                  const statusMeta = getStatusMeta(detail);
                  const inTok = getInputTokens(detail.tokens);
                  const outTok = getOutputTokens(detail.tokens);
                  const cachedTok = getCachedTokens(detail.tokens);
                  const cacheCreateTok = getCacheCreationTokens(detail.tokens);
                  const cachePct = inTok > 0 && cachedTok > 0 ? Math.round((cachedTok / inTok) * 100) : 0;
                  const isNew = newIds.has(detail.id);
                  const providerLabel = getProviderName(detail.provider, providerNameCache);

                  return (
                    <tr
                      key={detail.id}
                      onClick={() => handleViewDetail(detail.id)}
                      className={cn(
                        "cursor-pointer transition-colors hover:bg-black/[0.025] dark:hover:bg-white/[0.03]",
                        isNew ? "bg-emerald-500/[0.08] dark:bg-emerald-500/[0.12]" : ""
                      )}
                    >
                      {/* Time */}
                      <td className="py-3 px-4 whitespace-nowrap" title={formatFullTimestamp(detail.timestamp)}>
                        <div className="text-xs font-medium text-text-main">
                          {formatRelativeTime(detail.timestamp, nowMs)}
                        </div>
                        <div className="text-[11px] font-mono text-text-muted">
                          {formatClock(detail.timestamp)}
                        </div>
                      </td>

                      {/* Status */}
                      <td className="py-3 px-3 whitespace-nowrap">
                        <span
                          className={cn(
                            "inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-semibold border",
                            statusMeta.className
                          )}
                        >
                          <span className={cn("h-1.5 w-1.5 rounded-full", statusMeta.dotClass)} />
                          {statusMeta.label}
                        </span>
                      </td>

                      {/* Model / Provider */}
                      <td className="py-3 px-4 max-w-[300px]">
                        <div
                          className="font-mono text-xs font-semibold text-text-main truncate"
                          title={detail.model || "—"}
                        >
                          {detail.model || "—"}
                        </div>
                        <div className="flex items-center gap-1.5 mt-1 flex-wrap">
                          <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium bg-black/5 dark:bg-white/10 text-text-muted">
                            {providerLabel}
                          </span>
                          {detail.accountName && (
                            <span
                              className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] bg-primary/10 text-primary truncate max-w-[140px]"
                              title={`Account: ${detail.accountName}`}
                            >
                              {detail.accountName}
                            </span>
                          )}
                        </div>
                      </td>

                      {/* API Key */}
                      <td className="py-3 px-3 whitespace-nowrap">
                        {detail.apiKeyName || detail.apiKeyMasked ? (
                          <div className="max-w-[150px]">
                            <div
                              className="text-xs font-medium text-text-main truncate"
                              title={detail.apiKeyName || "Unknown Key"}
                            >
                              {detail.apiKeyName || "Unknown Key"}
                            </div>
                            {detail.apiKeyMasked && (
                              <div className="text-[10px] font-mono text-text-muted truncate">
                                {detail.apiKeyMasked}
                              </div>
                            )}
                          </div>
                        ) : (
                          <span className="text-xs text-text-muted">—</span>
                        )}
                      </td>

                      {/* Tokens */}
                      <td className="py-3 px-4 text-right whitespace-nowrap font-mono">
                        <div className="text-xs text-text-main">
                          <span className="text-text-muted text-[10px] mr-1">IN</span>
                          <span>{inTok.toLocaleString()}</span>
                          <span className="text-text-muted mx-1.5">/</span>
                          <span className="text-text-muted text-[10px] mr-1">OUT</span>
                          <span className="font-semibold">{outTok.toLocaleString()}</span>
                        </div>
                        {(cachedTok > 0 || cacheCreateTok > 0) && (
                          <div className="text-[10px] mt-0.5 flex items-center justify-end gap-2">
                            {cachedTok > 0 && (
                              <span className="text-cyan-600 dark:text-cyan-400">
                                Cache {cachedTok.toLocaleString()} ({cachePct}%)
                              </span>
                            )}
                            {cacheCreateTok > 0 && (
                              <span className="text-purple-500">
                                +Write {cacheCreateTok.toLocaleString()}
                              </span>
                            )}
                          </div>
                        )}
                      </td>

                      {/* Cost */}
                      <td className="py-3 px-3 text-right whitespace-nowrap font-mono">
                        <span
                          className={cn(
                            "text-xs font-semibold",
                            detail.cost > 0 ? "text-amber-500" : "text-text-muted"
                          )}
                        >
                          {detail.cost > 0 ? formatCost(detail.cost) : "$0.00"}
                        </span>
                      </td>

                      {/* Latency / Speed */}
                      <td className="py-3 px-4 text-right whitespace-nowrap font-mono">
                        <div className="text-xs font-semibold text-text-main">
                          {formatDuration(detail.latency?.total)}
                        </div>
                        <div className="text-[10px] text-text-muted mt-0.5">
                          TTFT {formatDuration(detail.latency?.ttft)}
                          {detail.tps ? ` · ${detail.tps} t/s` : ""}
                        </div>
                      </td>

                      {/* Action */}
                      <td className="py-3 px-3 text-right whitespace-nowrap">
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleViewDetail(detail.id);
                          }}
                        >
                          Detail
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {pagination.totalItems > 0 && (
          <div className="px-4 border-t border-black/5 dark:border-white/10">
            <Pagination
              currentPage={pagination.page}
              pageSize={pagination.pageSize}
              totalItems={pagination.totalItems}
              onPageChange={(newPage) => setPagination((prev) => ({ ...prev, page: newPage }))}
              onPageSizeChange={(newSize) =>
                setPagination((prev) => ({ ...prev, pageSize: newSize, page: 1 }))
              }
            />
          </div>
        )}
      </Card>

      {/* Detail Drawer */}
      <Drawer
        isOpen={isDrawerOpen}
        onClose={() => setIsDrawerOpen(false)}
        title="Request Details"
        width="xl"
      >
        {selectedDetail && (
          <div className="space-y-5">
            {selectedErrorText && (
              <div className="rounded-lg border border-red-500/30 bg-red-500/10 p-3.5 text-sm text-red-600 dark:text-red-400">
                <div className="flex items-center gap-2 font-semibold mb-1">
                  <span className="material-symbols-outlined text-[18px]">error</span>
                  Request Error
                </div>
                <pre className="whitespace-pre-wrap break-all font-mono text-xs opacity-90">
                  {selectedErrorText}
                </pre>
              </div>
            )}

            {/* Metadata Grid */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 text-sm pb-4 border-b border-black/5 dark:border-white/10">
              <div>
                <span className="text-text-muted block text-xs">Status</span>
                {selectedStatus && (
                  <span
                    className={cn(
                      "inline-flex items-center gap-1.5 mt-1 px-2 py-0.5 rounded-full text-xs font-semibold border",
                      selectedStatus.className
                    )}
                  >
                    <span className={cn("h-1.5 w-1.5 rounded-full", selectedStatus.dotClass)} />
                    {selectedStatus.label}
                  </span>
                )}
              </div>

              <div>
                <span className="text-text-muted block text-xs">Model</span>
                <span className="text-text-main font-mono font-semibold break-all">
                  {selectedDetail.model || "—"}
                </span>
              </div>

              <div>
                <span className="text-text-muted block text-xs">Provider / Account</span>
                <span className="text-text-main font-medium">
                  {getProviderName(selectedDetail.provider, providerNameCache)}
                  {selectedDetail.accountName ? ` · ${selectedDetail.accountName}` : ""}
                </span>
              </div>

              <div>
                <span className="text-text-muted block text-xs">Timestamp</span>
                <span className="text-text-main font-mono text-xs">
                  {formatFullTimestamp(selectedDetail.timestamp)}
                </span>
              </div>

              <div>
                <span className="text-text-muted block text-xs">API Key</span>
                <span className="text-text-main font-mono text-xs">
                  {selectedDetail.apiKeyName || "—"}
                </span>
              </div>

              <div>
                <span className="text-text-muted block text-xs">Cost</span>
                <span className="text-amber-500 font-mono font-semibold">
                  {formatCost(selectedDetail.cost)}
                </span>
              </div>

              <div>
                <span className="text-text-muted block text-xs">Latency</span>
                <span className="text-text-main font-mono text-xs">
                  Total {formatDuration(selectedDetail.latency?.total)} · TTFT{" "}
                  {formatDuration(selectedDetail.latency?.ttft)}
                </span>
              </div>

              <div>
                <span className="text-text-muted block text-xs">Speed</span>
                <span className="text-text-main font-mono text-xs">
                  {selectedDetail.tps ? `${selectedDetail.tps} tok/s` : "—"}
                </span>
              </div>

              <div>
                <span className="text-text-muted block text-xs">Tokens</span>
                <span className="text-text-main font-mono text-xs">
                  In {getInputTokens(selectedDetail.tokens).toLocaleString()} · Out{" "}
                  {getOutputTokens(selectedDetail.tokens).toLocaleString()}
                  {getCachedTokens(selectedDetail.tokens) > 0
                    ? ` · Cache ${getCachedTokens(selectedDetail.tokens).toLocaleString()}`
                    : ""}
                  {getCacheCreationTokens(selectedDetail.tokens) > 0
                    ? ` · Write ${getCacheCreationTokens(selectedDetail.tokens).toLocaleString()}`
                    : ""}
                </span>
              </div>
            </div>

            {selectedDetail.pxpipe && (
              <div className="rounded-lg border border-black/5 dark:border-white/10 p-4">
                <div className="flex items-center gap-2 mb-2">
                  <span className="material-symbols-outlined text-[18px] text-text-muted">image</span>
                  <span className="font-semibold text-sm text-text-main">PXPIPE</span>
                  <span
                    className={cn(
                      "text-xs px-2 py-0.5 rounded",
                      selectedDetail.pxpipe.applied
                        ? "bg-green-500/15 text-green-600 dark:text-green-400"
                        : "bg-amber-500/15 text-amber-600 dark:text-amber-400"
                    )}
                  >
                    {selectedDetail.pxpipe.applied ? "Activated" : "Skipped"}
                  </span>
                </div>
                {selectedDetail.pxpipe.applied ? (
                  <div className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
                    <div>
                      <span className="text-text-muted block text-xs">Original (est.)</span>
                      <span className="font-mono">
                        {(selectedDetail.pxpipe.tokensBeforeEst || 0).toLocaleString()} tokens
                      </span>
                    </div>
                    <div>
                      <span className="text-text-muted block text-xs">Compressed (est.)</span>
                      <span className="font-mono">
                        {(selectedDetail.pxpipe.tokensAfterEst || 0).toLocaleString()} tokens
                      </span>
                    </div>
                    <div>
                      <span className="text-text-muted block text-xs">Saved</span>
                      <span className="font-mono text-green-600 dark:text-green-400">
                        {selectedDetail.pxpipe.savedPct || 0}%
                      </span>
                    </div>
                    <div>
                      <span className="text-text-muted block text-xs">Images</span>
                      <span className="font-mono">
                        {selectedDetail.pxpipe.imageCount || 0} ({selectedDetail.pxpipe.durationMs || 0}ms)
                      </span>
                    </div>
                  </div>
                ) : (
                  <p className="text-sm text-text-muted">
                    Reason: <span className="font-mono">{selectedDetail.pxpipe.reason}</span>
                    {selectedDetail.pxpipe.detail ? ` — ${selectedDetail.pxpipe.detail}` : ""}
                  </p>
                )}
              </div>
            )}

            <div className="space-y-4">
              <CollapsibleSection title="1. Client Request (Input)" defaultOpen={true} icon="input">
                <pre className="max-h-[300px] max-w-full overflow-auto rounded-lg border border-black/5 bg-black/5 p-3 font-mono text-xs text-text-main dark:border-white/10 dark:bg-white/5 sm:p-4">
                  {JSON.stringify(selectedDetail.request, null, 2)}
                </pre>
              </CollapsibleSection>

              {selectedDetail.providerRequest && (
                <CollapsibleSection title="2. Provider Request (Translated)" icon="translate">
                  <pre className="max-h-[300px] max-w-full overflow-auto rounded-lg border border-black/5 bg-black/5 p-3 font-mono text-xs text-text-main dark:border-white/10 dark:bg-white/5 sm:p-4">
                    {JSON.stringify(selectedDetail.providerRequest, null, 2)}
                  </pre>
                </CollapsibleSection>
              )}

              {selectedDetail.providerResponse && (
                <CollapsibleSection title="3. Provider Response (Raw)" icon="data_object">
                  <pre className="max-h-[300px] max-w-full overflow-auto rounded-lg border border-black/5 bg-black/5 p-3 font-mono text-xs text-text-main dark:border-white/10 dark:bg-white/5 sm:p-4">
                    {typeof selectedDetail.providerResponse === "object"
                      ? JSON.stringify(selectedDetail.providerResponse, null, 2)
                      : selectedDetail.providerResponse}
                  </pre>
                </CollapsibleSection>
              )}

              <CollapsibleSection title="4. Client Response (Final)" defaultOpen={true} icon="output">
                {selectedDetail.response?.thinking && (
                  <div className="mb-4">
                    <h4 className="font-semibold text-text-main mb-2 flex items-center gap-2 text-xs uppercase tracking-wide opacity-70">
                      <span className="material-symbols-outlined text-[16px]">psychology</span>
                      Thinking Process
                    </h4>
                    <pre className="max-h-[200px] max-w-full overflow-auto rounded-lg border border-amber-200 bg-amber-50 p-3 font-mono text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-100 sm:p-4">
                      {selectedDetail.response.thinking}
                    </pre>
                  </div>
                )}

                <h4 className="font-semibold text-text-main mb-2 text-xs uppercase tracking-wide opacity-70">
                  Content
                </h4>
                <pre className="max-h-[300px] max-w-full overflow-auto rounded-lg border border-black/5 bg-black/5 p-3 font-mono text-xs text-text-main dark:border-white/10 dark:bg-white/5 sm:p-4">
                  {selectedDetail.response?.content || "[No content]"}
                </pre>
              </CollapsibleSection>
            </div>
          </div>
        )}
      </Drawer>
    </div>
  );
}
