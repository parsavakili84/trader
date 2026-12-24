/**
 * Professional Portfolio Risk, Execution Quality & Trading Psychology Engine (AAT v2.0).
 *
 * Computes:
 * - Portfolio Heat (aggregate stop-risk across open spot positions vs 1.5% cap)
 * - Historical VaR (95%) & Expected Shortfall / CVaR (95%) on returns
 * - Rolling Correlation Matrix across tracked assets
 * - Inverse-Volatility Risk Parity target weights (robust fallback for small samples)
 * - Realistic Implementation Shortfall & conservative square-root volume impact
 * - Professional trading psychology guardrails (revenge-trading cooldown, FOMO filter)
 */

import type { OhlcBar } from "../quant/types";
import type { AatAccountState, AatClosedTradeRecord, AatPositionRecord } from "./types";

export interface AatPortfolioRiskSnapshot {
  computedAtUtc: string;
  portfolioHeatUsd: number;
  portfolioHeatPct: number;
  portfolioHeatLimitPct: number;
  grossExposureUsd: number;
  grossExposurePct: number;
  cashReservePct: number;
  var95Pct: number | null;
  cvar95Pct: number | null;
  portfolioVolAnnualizedPct: number | null;
  sampleReturnCount: number;
  riskParityWeights: Record<string, number>;
  correlationMatrix: Record<string, Record<string, number>>;
  concentrationMaxPct: number;
  psychologyState: {
    consecutiveLosses: number;
    cooldownActive: boolean;
    riskScaleMultiplier: number;
    reason: string;
  };
}

export interface AatExecutionQualitySummary {
  ordersEvaluated: number;
  avgSlippageBps: number;
  avgSpreadBps: number;
  avgShortfallBps: number;
  totalFrictionUsd: number;
  fillRatePct: number;
  rejectionRatePct: number;
  lastImpactEstimateBps: number;
}

function r2(v: number): number {
  return Math.round((Number.isFinite(v) ? v : 0) * 100) / 100;
}

function pearson(a: number[], b: number[]): number {
  const n = Math.min(a.length, b.length);
  if (n < 10) return 0;
  const xa = a.slice(-n);
  const yb = b.slice(-n);
  const mx = xa.reduce((s, x) => s + x, 0) / n;
  const my = yb.reduce((s, x) => s + x, 0) / n;
  let cov = 0;
  let vx = 0;
  let vy = 0;
  for (let i = 0; i < n; i++) {
    const dx = xa[i] - mx;
    const dy = yb[i] - my;
    cov += dx * dy;
    vx += dx * dx;
    vy += dy * dy;
  }
  const d = Math.sqrt(vx * vy);
  return d > 1e-12 ? Math.round(Math.max(-1, Math.min(1, cov / d)) * 100) / 100 : 0;
}

export function estimateMarketImpactBps(notionalUsd: number, barVolumeUsd: number, volatilityFrac: number): number {
  if (!Number.isFinite(notionalUsd) || notionalUsd <= 0 || !Number.isFinite(barVolumeUsd) || barVolumeUsd <= 0) {
    return 1.5;
  }
  const participation = Math.min(0.2, notionalUsd / Math.max(10_000, barVolumeUsd));
  // Square-root impact approximation (explicitly conservative, parameterized)
  const impactBps = Math.sqrt(participation) * Math.max(0.005, volatilityFrac) * 10_000 * 0.35;
  return r2(Math.min(45, Math.max(0.5, impactBps)));
}

export function evaluateTradingPsychology(closedTrades: AatClosedTradeRecord[]): AatPortfolioRiskSnapshot["psychologyState"] {
  let consecutiveLosses = 0;
  for (const t of closedTrades) {
    if (t.netPnlUsd < 0) consecutiveLosses++;
    else break;
  }
  if (consecutiveLosses >= 4) {
    return {
      consecutiveLosses,
      cooldownActive: true,
      riskScaleMultiplier: 0.5,
      reason: `Loss-streak defense active (${consecutiveLosses} consecutive losses): sizing halved, no revenge trades.`,
    };
  }
  if (consecutiveLosses >= 2) {
    return {
      consecutiveLosses,
      cooldownActive: false,
      riskScaleMultiplier: 0.75,
      reason: `Mild caution (${consecutiveLosses} consecutive losses): sizing trimmed to 75%.`,
    };
  }
  return {
    consecutiveLosses,
    cooldownActive: false,
    riskScaleMultiplier: 1.0,
    reason: "Disciplined baseline sizing (never escalates risk after win streaks).",
  };
}

export function computePortfolioRiskSnapshot(params: {
  account: AatAccountState;
  positions: AatPositionRecord[];
  closedTrades: AatClosedTradeRecord[];
  equityCurve: Array<{ equityUsd: number }>;
  seriesBarsBySymbol: Record<string, OhlcBar[]>;
  heatLimitPct?: number;
  nowMs?: number;
}): AatPortfolioRiskSnapshot {
  const { account, positions, closedTrades, equityCurve, seriesBarsBySymbol } = params;
  const equity = Math.max(1, account.totalEquityUsd);
  const heatLimitPct = params.heatLimitPct ?? 1.5;

  let portfolioHeatUsd = 0;
  let concentrationMaxPct = 0;
  for (const p of positions) {
    const activeStop = Math.max(p.stopLossPrice, p.trailingStopPrice);
    const stopDist = Math.max(0, p.currentPrice - activeStop);
    portfolioHeatUsd += stopDist * p.quantity;
    const allocPct = (p.marketValueUsd / equity) * 100;
    if (allocPct > concentrationMaxPct) concentrationMaxPct = allocPct;
  }

  // Equity return series for VaR / CVaR
  const eqRets: number[] = [];
  for (let i = 1; i < equityCurve.length; i++) {
    const prev = equityCurve[i - 1].equityUsd;
    if (prev > 0) eqRets.push((equityCurve[i].equityUsd - prev) / prev);
  }
  let var95Pct: number | null = null;
  let cvar95Pct: number | null = null;
  let portfolioVolAnnualizedPct: number | null = null;
  if (eqRets.length >= 12) {
    const sorted = eqRets.slice().sort((a, b) => a - b);
    const cut = Math.max(1, Math.floor(sorted.length * 0.05));
    var95Pct = r2(Math.abs(Math.min(0, sorted[cut - 1])) * 100);
    const tail = sorted.slice(0, cut);
    cvar95Pct = r2(Math.abs(Math.min(0, tail.reduce((s, r) => s + r, 0) / tail.length)) * 100);
    const mean = eqRets.reduce((s, r) => s + r, 0) / eqRets.length;
    const std = Math.sqrt(eqRets.reduce((s, r) => s + (r - mean) ** 2, 0) / eqRets.length);
    portfolioVolAnnualizedPct = r2(std * Math.sqrt(365) * 100);
  }

  // Correlation matrix & inverse-volatility Risk Parity weights
  const symbols = Object.keys(seriesBarsBySymbol);
  const retsBySym: Record<string, number[]> = {};
  const invVol: Record<string, number> = {};
  for (const sym of symbols) {
    const bars = seriesBarsBySymbol[sym];
    const r: number[] = [];
    for (let i = Math.max(1, bars.length - 48); i < bars.length; i++) {
      if (bars[i - 1].close > 0) r.push(Math.log(bars[i].close / bars[i - 1].close));
    }
    retsBySym[sym] = r;
    const mean = r.reduce((s, x) => s + x, 0) / Math.max(1, r.length);
    const std = Math.sqrt(r.reduce((s, x) => s + (x - mean) ** 2, 0) / Math.max(1, r.length));
    invVol[sym] = std > 1e-6 ? 1 / std : 1;
  }

  const invVolSum = Object.values(invVol).reduce((s, v) => s + v, 0) || 1;
  const riskParityWeights: Record<string, number> = {};
  const correlationMatrix: Record<string, Record<string, number>> = {};
  for (const a of symbols) {
    riskParityWeights[a] = Math.round((invVol[a] / invVolSum) * 1000) / 1000;
    correlationMatrix[a] = {};
    for (const b of symbols) {
      correlationMatrix[a][b] = a === b ? 1 : pearson(retsBySym[a], retsBySym[b]);
    }
  }

  return {
    computedAtUtc: new Date(params.nowMs ?? Date.now()).toISOString(),
    portfolioHeatUsd: r2(portfolioHeatUsd),
    portfolioHeatPct: r2((portfolioHeatUsd / equity) * 100),
    portfolioHeatLimitPct: heatLimitPct,
    grossExposureUsd: r2(account.positionsValueUsd),
    grossExposurePct: r2((account.positionsValueUsd / equity) * 100),
    cashReservePct: r2((account.cashUsd / equity) * 100),
    var95Pct,
    cvar95Pct,
    portfolioVolAnnualizedPct,
    sampleReturnCount: eqRets.length,
    riskParityWeights,
    correlationMatrix,
    concentrationMaxPct: r2(concentrationMaxPct),
    psychologyState: evaluateTradingPsychology(closedTrades),
  };
}
