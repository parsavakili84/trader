/**
 * Cross-Bot Performance Analytics & Unified Trade Journal Engine.
 *
 * Strictly read-only aggregation across:
 * - AAT Autonomous Bot (`AatStatusPayload`)
 * - AI Trading Arena Champion (`ArenaStatePayload`)
 * - 24/7 Standalone FVG Bot (`FvgStateDto`)
 *
 * Never mutates bot states or injects synthetic trades.
 */

import type { AatStatusPayload } from "../aat/types";
import type { ArenaStatePayload } from "./arenaTypes";
import type { FvgStateDto } from "../lib/fvgApi";

export type CrossBotSource = "AAT" | "ARENA" | "FVG";

export interface NormalizedEquityPoint {
  tsMs: number;
  label: string;
  equityUsd: number;
  returnPct: number;
}

export interface CrossBotSeriesSummary {
  source: CrossBotSource;
  labelEn: string;
  labelFa: string;
  points: NormalizedEquityPoint[];
  startEquityUsd: number;
  latestEquityUsd: number;
  netReturnPct: number;
  netPnlUsd: number;
  maxDrawdownPct: number;
  winRatePct: number;
  profitFactor: number | null;
  closedTrades: number;
  openTrades: number;
}

export interface TagPerformanceRow {
  tag: string;
  tradesCount: number;
  closedCount: number;
  winsCount: number;
  winRatePct: number;
  avgR: number;
  netR: number;
  netUsd: number;
}

export interface UnifiedJournalTrade {
  id: string;
  source: CrossBotSource;
  symbol: string;
  side: "LONG" | "SHORT";
  status: string;
  isOpen: boolean;
  openedAtUtc: string;
  closedAtUtc: string | null;
  entryPrice: number;
  exitOrMarkPrice: number;
  pnlUsd: number;
  realizedR: number | null;
  tags: string[];
  note: string;
}

export interface CrossBotAnalyticsBundle {
  series: CrossBotSeriesSummary[];
  tagStats: TagPerformanceRow[];
  journal: UnifiedJournalTrade[];
}

function round2(v: number): number {
  return Number.isFinite(v) ? Math.round(v * 100) / 100 : 0;
}

function computeMaxDdPct(equities: number[]): number {
  let peak = equities[0] ?? 0;
  let maxDd = 0;
  for (const eq of equities) {
    if (eq > peak) peak = eq;
    if (peak > 0) {
      const dd = ((peak - eq) / peak) * 100;
      if (dd > maxDd) maxDd = dd;
    }
  }
  return round2(maxDd);
}

function shortTimeLabel(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  const hh = String(d.getUTCHours()).padStart(2, "0");
  return `${mm}-${dd} ${hh}h`;
}

export function buildCrossBotAnalytics(params: {
  aatStatus: AatStatusPayload | null;
  arenaState: ArenaStatePayload | null;
  fvgState: FvgStateDto | null;
}): CrossBotAnalyticsBundle {
  const { aatStatus, arenaState, fvgState } = params;

  // 1. AAT Autonomous Bot series
  const aatStart = aatStatus?.account?.initialBalanceUsd || 10_000;
  const aatPoints: NormalizedEquityPoint[] = [];
  if (aatStatus?.equityCurve && aatStatus.equityCurve.length > 0) {
    const base = aatStatus.equityCurve[0].equityUsd > 0 ? aatStatus.equityCurve[0].equityUsd : aatStart;
    for (const pt of aatStatus.equityCurve) {
      const ms = Date.parse(pt.tsUtc);
      aatPoints.push({
        tsMs: Number.isFinite(ms) ? ms : 0,
        label: shortTimeLabel(pt.tsUtc),
        equityUsd: round2(pt.equityUsd),
        returnPct: round2(((pt.equityUsd - base) / base) * 100),
      });
    }
  } else if (aatStatus?.account) {
    const eq = aatStatus.account.totalEquityUsd;
    aatPoints.push({
      tsMs: Date.now(),
      label: "Now",
      equityUsd: round2(eq),
      returnPct: round2(aatStatus.analytics?.totalReturnPct ?? ((eq - aatStart) / aatStart) * 100),
    });
  }
  const aatLatestEq = aatStatus?.account?.totalEquityUsd ?? aatStart;
  const aatSeries: CrossBotSeriesSummary = {
    source: "AAT",
    labelEn: "AAT Bot",
    labelFa: "ربات AAT",
    points: aatPoints,
    startEquityUsd: round2(aatStart),
    latestEquityUsd: round2(aatLatestEq),
    netReturnPct: round2(aatStatus?.analytics?.totalReturnPct ?? (aatStart > 0 ? ((aatLatestEq - aatStart) / aatStart) * 100 : 0)),
    netPnlUsd: round2(aatLatestEq - aatStart),
    maxDrawdownPct: round2(aatStatus?.analytics?.maxDrawdownPct ?? computeMaxDdPct(aatPoints.map((p) => p.equityUsd))),
    winRatePct: round2(aatStatus?.analytics?.winRatePct ?? 0),
    profitFactor:
      typeof aatStatus?.analytics?.profitFactor === "number" && Number.isFinite(aatStatus.analytics.profitFactor)
        ? round2(aatStatus.analytics.profitFactor)
        : null,
    closedTrades: aatStatus?.analytics?.closedTrades ?? 0,
    openTrades: aatStatus?.positions?.length ?? 0,
  };

  // 2. Arena Champion series
  const champion =
    arenaState && arenaState.agents.length > 0
      ? arenaState.agents.find((a) => a.id === arenaState.championId) ?? arenaState.agents[0]
      : null;
  const arenaStart = champion?.equityAtGenStart && champion.equityAtGenStart > 0 ? champion.equityAtGenStart : 10_000;
  const arenaPoints: NormalizedEquityPoint[] = [];
  if (arenaState?.equityCurve && champion) {
    let firstValid: number | null = null;
    for (const pt of arenaState.equityCurve) {
      const eq = pt.equities?.[champion.id];
      if (typeof eq !== "number" || !Number.isFinite(eq) || eq <= 0) continue;
      if (firstValid === null) firstValid = eq;
      const ms = Date.parse(pt.ts);
      arenaPoints.push({
        tsMs: Number.isFinite(ms) ? ms : 0,
        label: shortTimeLabel(pt.ts),
        equityUsd: round2(eq),
        returnPct: round2(((eq - firstValid) / firstValid) * 100),
      });
    }
  }
  const arenaLatestEq = champion?.equityUsd ?? arenaStart;
  const arenaSeries: CrossBotSeriesSummary = {
    source: "ARENA",
    labelEn: "Arena Champion",
    labelFa: "قهرمان آرنا",
    points: arenaPoints,
    startEquityUsd: round2(arenaStart),
    latestEquityUsd: round2(arenaLatestEq),
    netReturnPct: round2(champion?.returnPct ?? 0),
    netPnlUsd: round2((champion?.realizedPnlUsd ?? 0) + (champion?.unrealizedPnlUsd ?? 0)),
    maxDrawdownPct: round2(champion?.maxDrawdownPct ?? computeMaxDdPct(arenaPoints.map((p) => p.equityUsd))),
    winRatePct: round2(champion?.winRatePct ?? 0),
    profitFactor:
      champion && Number.isFinite(champion.profitFactor) ? round2(champion.profitFactor) : null,
    closedTrades: champion?.totalTrades ?? 0,
    openTrades: champion?.openPositions?.length ?? 0,
  };

  // 3. 24/7 FVG Bot series + Tag Breakdown
  const fvgTrades = fvgState?.paperTrades ?? [];
  const fvgStart = Math.max(100, fvgState?.config?.accountBalanceUsd ?? 10_000);
  const fvgClosed = fvgTrades
    .filter((t) => t.status !== "OPEN" && t.status !== "HIT_TP1_OPEN")
    .sort((a, b) => Date.parse(a.closedAtUtc || a.openedAtUtc) - Date.parse(b.closedAtUtc || b.openedAtUtc));
  const fvgOpen = fvgTrades.filter((t) => t.status === "OPEN" || t.status === "HIT_TP1_OPEN");

  const fvgPoints: NormalizedEquityPoint[] = [];
  let runningEq = fvgStart;
  let fvgGrossWin = 0;
  let fvgGrossLoss = 0;
  let fvgWins = 0;
  if (fvgClosed.length > 0) {
    const firstMs = Date.parse(fvgClosed[0].openedAtUtc);
    fvgPoints.push({
      tsMs: Number.isFinite(firstMs) ? firstMs - 60_000 : 0,
      label: "Start",
      equityUsd: round2(fvgStart),
      returnPct: 0,
    });
    for (const t of fvgClosed) {
      const pnl = Number.isFinite(t.realizedUsd) ? (t.realizedUsd as number) : 0;
      runningEq += pnl;
      if (pnl > 0) {
        fvgWins++;
        fvgGrossWin += pnl;
      } else if (pnl < 0) {
        fvgGrossLoss += Math.abs(pnl);
      }
      const iso = t.closedAtUtc || t.openedAtUtc;
      const ms = Date.parse(iso);
      fvgPoints.push({
        tsMs: Number.isFinite(ms) ? ms : 0,
        label: shortTimeLabel(iso),
        equityUsd: round2(runningEq),
        returnPct: round2(((runningEq - fvgStart) / fvgStart) * 100),
      });
    }
  }
  const fvgUnrealizedUsd = fvgOpen.reduce(
    (s, t) => s + (Number.isFinite(t.unrealizedR) ? t.unrealizedR : 0) * Math.max(0, t.riskUsd || 0),
    0
  );
  const fvgLatestEq = runningEq + fvgUnrealizedUsd;
  if (fvgOpen.length > 0) {
    fvgPoints.push({
      tsMs: Date.now(),
      label: "Open Mark",
      equityUsd: round2(fvgLatestEq),
      returnPct: round2(((fvgLatestEq - fvgStart) / fvgStart) * 100),
    });
  }
  const fvgSeries: CrossBotSeriesSummary = {
    source: "FVG",
    labelEn: "24/7 FVG Bot",
    labelFa: "ربات ۲۴/۷ FVG",
    points: fvgPoints,
    startEquityUsd: round2(fvgStart),
    latestEquityUsd: round2(fvgLatestEq),
    netReturnPct: round2(((fvgLatestEq - fvgStart) / fvgStart) * 100),
    netPnlUsd: round2(fvgLatestEq - fvgStart),
    maxDrawdownPct: computeMaxDdPct(fvgPoints.map((p) => p.equityUsd)),
    winRatePct: fvgClosed.length > 0 ? round2((fvgWins / fvgClosed.length) * 100) : 0,
    profitFactor:
      fvgGrossLoss > 1e-6
        ? round2(Math.min(9.99, fvgGrossWin / fvgGrossLoss))
        : fvgGrossWin > 0
          ? 9.99
          : null,
    closedTrades: fvgClosed.length,
    openTrades: fvgOpen.length,
  };

  // 4. Tag Win-Rate Breakdown (from FVG paper trades)
  const tagMap = new Map<
    string,
    { tradesCount: number; closedCount: number; winsCount: number; netR: number; netUsd: number }
  >();
  for (const t of fvgTrades) {
    const isClosed = t.status !== "OPEN" && t.status !== "HIT_TP1_OPEN";
    const rVal = isClosed ? (t.realizedR ?? 0) : t.unrealizedR;
    const usdVal = isClosed ? (t.realizedUsd ?? 0) : rVal * Math.max(0, t.riskUsd || 0);
    const tags = Array.isArray(t.tags) && t.tags.length > 0 ? t.tags : ["UNTAGGED"];
    for (const rawTag of tags) {
      const tag = rawTag.trim().toUpperCase() || "UNTAGGED";
      const cur = tagMap.get(tag) ?? {
        tradesCount: 0,
        closedCount: 0,
        winsCount: 0,
        netR: 0,
        netUsd: 0,
      };
      cur.tradesCount++;
      if (isClosed) {
        cur.closedCount++;
        if (rVal > 0.02) cur.winsCount++;
        cur.netR += rVal;
        cur.netUsd += usdVal;
      }
      tagMap.set(tag, cur);
    }
  }
  const tagStats: TagPerformanceRow[] = Array.from(tagMap.entries())
    .map(([tag, st]) => ({
      tag,
      tradesCount: st.tradesCount,
      closedCount: st.closedCount,
      winsCount: st.winsCount,
      winRatePct: st.closedCount > 0 ? round2((st.winsCount / st.closedCount) * 100) : 0,
      avgR: st.closedCount > 0 ? round2(st.netR / st.closedCount) : 0,
      netR: round2(st.netR),
      netUsd: round2(st.netUsd),
    }))
    .sort((a, b) => b.netR - a.netR || b.tradesCount - a.tradesCount);

  // 5. Unified Cross-Bot Trade Journal
  const journal: UnifiedJournalTrade[] = [];

  if (aatStatus?.positions) {
    for (const p of aatStatus.positions) {
      journal.push({
        id: `aat_open_${p.symbol}_${p.openedAtUtc}`,
        source: "AAT",
        symbol: p.symbol,
        side: "LONG",
        status: "OPEN",
        isOpen: true,
        openedAtUtc: p.openedAtUtc,
        closedAtUtc: null,
        entryPrice: p.avgEntryPrice,
        exitOrMarkPrice: p.currentPrice,
        pnlUsd: round2(p.unrealizedPnlUsd),
        realizedR: null,
        tags: [String(p.strategyId), p.regimeAtEntry],
        note: `AAT ${p.strategyId} (${p.regimeAtEntry})`,
      });
    }
  }

  if (champion?.openPositions) {
    for (const p of champion.openPositions) {
      journal.push({
        id: `arena_open_${p.id}`,
        source: "ARENA",
        symbol: p.symbol,
        side: p.side === "SHORT" ? "SHORT" : "LONG",
        status: "OPEN",
        isOpen: true,
        openedAtUtc: new Date(p.openedBarTime * 1000).toISOString(),
        closedAtUtc: null,
        entryPrice: p.entryPrice,
        exitOrMarkPrice: p.currentPrice,
        pnlUsd: round2(p.unrealizedPnlUsd),
        realizedR: round2(p.unrealizedR),
        tags: [p.sessionAtEntry, p.regimeAtEntry],
        note: p.entryReason || "Arena Champion live position",
      });
    }
  }

  if (arenaState?.recentClosedTrades) {
    for (const p of arenaState.recentClosedTrades) {
      journal.push({
        id: `arena_closed_${p.id}`,
        source: "ARENA",
        symbol: p.symbol,
        side: p.side === "SHORT" ? "SHORT" : "LONG",
        status: p.exitReason || "CLOSED",
        isOpen: false,
        openedAtUtc: new Date(p.openedBarTime * 1000).toISOString(),
        closedAtUtc: p.closedAtUtc,
        entryPrice: p.entryPrice,
        exitOrMarkPrice: p.exitPrice ?? p.currentPrice,
        pnlUsd: round2(p.realizedPnlUsd),
        realizedR: round2(p.realizedR),
        tags: [p.sessionAtEntry, p.regimeAtEntry],
        note: p.entryReason || "",
      });
    }
  }

  for (const t of fvgTrades) {
    const isOpen = t.status === "OPEN" || t.status === "HIT_TP1_OPEN";
    const rVal = isOpen ? t.unrealizedR : (t.realizedR ?? 0);
    const pnlUsd = isOpen ? rVal * Math.max(0, t.riskUsd || 0) : (t.realizedUsd ?? 0);
    journal.push({
      id: `fvg_${t.id}`,
      source: "FVG",
      symbol: t.symbol,
      side: t.side,
      status: t.status,
      isOpen,
      openedAtUtc: t.openedAtUtc,
      closedAtUtc: t.closedAtUtc,
      entryPrice: t.entryPrice,
      exitOrMarkPrice: t.currentPrice,
      pnlUsd: round2(pnlUsd),
      realizedR: round2(rVal),
      tags: Array.isArray(t.tags) ? t.tags : [],
      note: t.note ?? "",
    });
  }

  journal.sort((a, b) => {
    const ta = Date.parse(a.closedAtUtc || a.openedAtUtc) || 0;
    const tb = Date.parse(b.closedAtUtc || b.openedAtUtc) || 0;
    return tb - ta;
  });

  return {
    series: [aatSeries, arenaSeries, fvgSeries],
    tagStats,
    journal,
  };
}

function csvCell(val: string | number | null | undefined): string {
  const s = val === null || val === undefined ? "" : String(val);
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function formatUnifiedJournalCsv(trades: UnifiedJournalTrade[]): string {
  const header = [
    "Source",
    "Symbol",
    "Side",
    "Status",
    "OpenedUTC",
    "ClosedUTC",
    "Entry",
    "ExitOrMark",
    "PnL_USD",
    "R",
    "Tags",
    "Note",
  ].join(",");
  const rows = trades.map((t) =>
    [
      t.source,
      t.symbol,
      t.side,
      t.status,
      t.openedAtUtc,
      t.closedAtUtc ?? "",
      t.entryPrice,
      t.exitOrMarkPrice,
      t.pnlUsd,
      t.realizedR ?? "",
      t.tags.join("|"),
      t.note,
    ]
      .map(csvCell)
      .join(",")
  );
  return [header, ...rows].join("\n");
}
