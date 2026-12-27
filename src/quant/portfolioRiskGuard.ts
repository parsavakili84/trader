/**
 * Unified Portfolio & Correlation Risk Guard across AAT Bot, Trading Arena, and 24/7 FVG Bot.
 *
 * Pure deterministic calculations:
 * - Aggregates open positions and UTC-day PnL across all bots.
 * - Evaluates daily drawdown circuit breaker state (`ARMED` | `CAUTION` | `TRIPPED`).
 * - Groups open exposure into correlation buckets (`METALS`, `CRYPTO`, `FOREX`)
 *   and flags stacked exposure across bots.
 */

export type CircuitBreakerState = "ARMED" | "CAUTION" | "TRIPPED";

export type RiskBucket = "METALS" | "CRYPTO" | "FOREX" | "OTHER";

export interface UnifiedPositionItem {
  source: "AAT" | "ARENA" | "FVG" | "MIRZA";
  symbol: string;
  side: "LONG" | "SHORT";
  notionalOrRiskUsd: number;
  unrealizedPnlUsd: number;
}

export interface PortfolioRiskGuardConfig {
  dailyLossLimitPct: number; // 0.5..15 (%)
  maxCorrelatedPositions: number; // 2..12 open positions in same bucket
  autoPauseOnTrip: boolean;
}

export const DEFAULT_PORTFOLIO_RISK_GUARD_CONFIG: PortfolioRiskGuardConfig = {
  dailyLossLimitPct: 3.0,
  maxCorrelatedPositions: 3,
  autoPauseOnTrip: true,
};

export const PORTFOLIO_RISK_GUARD_KEY = "market_radar_portfolio_risk_guard_v1";

export function sanitizePortfolioRiskGuardConfig(
  raw?: Partial<PortfolioRiskGuardConfig> | null
): PortfolioRiskGuardConfig {
  const b = DEFAULT_PORTFOLIO_RISK_GUARD_CONFIG;
  if (!raw || typeof raw !== "object") return { ...b };
  const clamp = (v: number, lo: number, hi: number, fb: number) =>
    Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : fb;
  return {
    dailyLossLimitPct: Math.round(clamp(Number(raw.dailyLossLimitPct ?? b.dailyLossLimitPct), 0.5, 15, b.dailyLossLimitPct) * 10) / 10,
    maxCorrelatedPositions: Math.round(clamp(Number(raw.maxCorrelatedPositions ?? b.maxCorrelatedPositions), 2, 12, b.maxCorrelatedPositions)),
    autoPauseOnTrip: typeof raw.autoPauseOnTrip === "boolean" ? raw.autoPauseOnTrip : b.autoPauseOnTrip,
  };
}

export function classifyRiskBucket(symbol: string): RiskBucket {
  const s = symbol.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (s.includes("XAU") || s.includes("XAG") || s.includes("PAXG") || s.includes("XAUT") || s === "GOLD") {
    return "METALS";
  }
  if (
    s.endsWith("USDT") ||
    s.endsWith("USDC") ||
    s.startsWith("BTC") ||
    s.startsWith("ETH") ||
    s.startsWith("SOL") ||
    s.startsWith("BNB") ||
    s.startsWith("XRP")
  ) {
    return "CRYPTO";
  }
  if (
    s.includes("EUR") ||
    s.includes("GBP") ||
    s.includes("JPY") ||
    s.includes("AUD") ||
    s.includes("CAD") ||
    s.includes("CHF") ||
    s.includes("NZD")
  ) {
    return "FOREX";
  }
  return "OTHER";
}

export interface BucketExposureSummary {
  bucket: RiskBucket;
  openCount: number;
  longCount: number;
  shortCount: number;
  netDirection: "LONG" | "SHORT" | "BALANCED";
  symbols: string[];
  overLimit: boolean;
}

export interface PortfolioRiskSnapshot {
  totalEquityRefUsd: number;
  dailyPnlUsd: number;
  dailyDrawdownPct: number;
  dailyLossLimitPct: number;
  breakerState: CircuitBreakerState;
  breakerReasonEn: string | null;
  breakerReasonFa: string | null;
  totalOpenPositions: number;
  buckets: BucketExposureSummary[];
  hasCorrelationWarning: boolean;
  correlatedWarningBucket: RiskBucket | null;
}

export function computePortfolioRiskSnapshot(params: {
  positions: UnifiedPositionItem[];
  totalEquityRefUsd: number;
  dailyRealizedPnlUsd: number;
  dailyUnrealizedPnlUsd: number;
  config: PortfolioRiskGuardConfig;
  manualOverrideReset?: boolean;
}): PortfolioRiskSnapshot {
  const cfg = sanitizePortfolioRiskGuardConfig(params.config);
  const eq = Math.max(100, Number.isFinite(params.totalEquityRefUsd) ? params.totalEquityRefUsd : 10_000);
  const dailyPnlUsd = (Number.isFinite(params.dailyRealizedPnlUsd) ? params.dailyRealizedPnlUsd : 0) +
    (Number.isFinite(params.dailyUnrealizedPnlUsd) ? params.dailyUnrealizedPnlUsd : 0);
  const dailyDrawdownPct = dailyPnlUsd < 0 ? Math.min(100, (Math.abs(dailyPnlUsd) / eq) * 100) : 0;

  let breakerState: CircuitBreakerState = "ARMED";
  let breakerReasonEn: string | null = null;
  let breakerReasonFa: string | null = null;

  if (!params.manualOverrideReset) {
    if (dailyDrawdownPct >= cfg.dailyLossLimitPct) {
      breakerState = "TRIPPED";
      breakerReasonEn = `Daily drawdown ${dailyDrawdownPct.toFixed(2)}% hit limit (${cfg.dailyLossLimitPct.toFixed(1)}%). Auto-pause engaged.`;
      breakerReasonFa = `افت روزانه ${dailyDrawdownPct.toFixed(2)}٪ به سقف ${cfg.dailyLossLimitPct.toFixed(1)}٪ رسید. توقف خودکار فعال شد.`;
    } else if (dailyDrawdownPct >= cfg.dailyLossLimitPct * 0.7) {
      breakerState = "CAUTION";
      breakerReasonEn = `Daily drawdown ${dailyDrawdownPct.toFixed(2)}% approaching ${cfg.dailyLossLimitPct.toFixed(1)}% limit.`;
      breakerReasonFa = `افت روزانه ${dailyDrawdownPct.toFixed(2)}٪ نزدیک به سقف ${cfg.dailyLossLimitPct.toFixed(1)}٪ است.`;
    }
  }

  const bucketMap = new Map<RiskBucket, { longCount: number; shortCount: number; symbols: Set<string> }>();
  for (const p of params.positions) {
    const b = classifyRiskBucket(p.symbol);
    const cur = bucketMap.get(b) ?? { longCount: 0, shortCount: 0, symbols: new Set<string>() };
    if (p.side === "LONG") cur.longCount++;
    else cur.shortCount++;
    cur.symbols.add(p.symbol.toUpperCase());
    bucketMap.set(b, cur);
  }

  const buckets: BucketExposureSummary[] = [];
  let correlatedWarningBucket: RiskBucket | null = null;
  for (const [bucket, data] of bucketMap.entries()) {
    const openCount = data.longCount + data.shortCount;
    const sameSideMax = Math.max(data.longCount, data.shortCount);
    const overLimit = sameSideMax >= cfg.maxCorrelatedPositions;
    if (overLimit && !correlatedWarningBucket) correlatedWarningBucket = bucket;
    buckets.push({
      bucket,
      openCount,
      longCount: data.longCount,
      shortCount: data.shortCount,
      netDirection:
        data.longCount > data.shortCount
          ? "LONG"
          : data.shortCount > data.longCount
            ? "SHORT"
            : "BALANCED",
      symbols: Array.from(data.symbols),
      overLimit,
    });
  }
  buckets.sort((a, b) => b.openCount - a.openCount);

  return {
    totalEquityRefUsd: Math.round(eq * 100) / 100,
    dailyPnlUsd: Math.round(dailyPnlUsd * 100) / 100,
    dailyDrawdownPct: Math.round(dailyDrawdownPct * 100) / 100,
    dailyLossLimitPct: cfg.dailyLossLimitPct,
    breakerState,
    breakerReasonEn,
    breakerReasonFa,
    totalOpenPositions: params.positions.length,
    buckets,
    hasCorrelationWarning: correlatedWarningBucket !== null,
    correlatedWarningBucket,
  };
}

/**
 * Computes UTC-day realized + unrealized PnL percentage for FVG paper trades
 * so the 24/7 server runtime can enforce its daily drawdown circuit breaker.
 */
export function computeFvgDailyDrawdownPct(
  trades: Array<{
    status: string;
    closedAtUtc: string | null;
    openedAtUtc: string;
    realizedUsd: number | null;
    unrealizedR: number;
    riskUsd: number;
  }>,
  accountBalanceUsd: number,
  nowMs = Date.now()
): { dailyPnlUsd: number; dailyDrawdownPct: number } {
  const todayUtc = new Date(nowMs).toISOString().slice(0, 10);
  const eq = Math.max(100, accountBalanceUsd);
  let dailyPnlUsd = 0;

  for (const t of trades) {
    const isOpen = t.status === "OPEN" || t.status === "HIT_TP1_OPEN";
    if (isOpen) {
      dailyPnlUsd += (Number.isFinite(t.unrealizedR) ? t.unrealizedR : 0) * Math.max(0, t.riskUsd);
    } else if (t.closedAtUtc && t.closedAtUtc.slice(0, 10) === todayUtc) {
      dailyPnlUsd += Number.isFinite(t.realizedUsd) ? (t.realizedUsd as number) : 0;
    }
  }

  const dailyDrawdownPct = dailyPnlUsd < 0 ? Math.min(100, (Math.abs(dailyPnlUsd) / eq) * 100) : 0;
  return {
    dailyPnlUsd: Math.round(dailyPnlUsd * 100) / 100,
    dailyDrawdownPct: Math.round(dailyDrawdownPct * 100) / 100,
  };
}
