/**
 * Account-based Risk / Lot Size Calculator & Auto-Tracked Read-Only Paper Position Journal.
 * Persisted strictly in localStorage (no order execution, no broker credentials).
 */

import type { OhlcBar, Timeframe } from "./types";

export const RISK_CALC_STORAGE_KEY = "market_radar_risk_calc_v1";
export const PAPER_TRADES_STORAGE_KEY = "market_radar_paper_trades_v1";

export interface RiskCalcSettings {
  accountBalanceUsd: number;
  riskPctOverride: number | null; // null => follow verdict recommendedRiskPct
  autoTrackEnabled: boolean;
}

export const DEFAULT_RISK_CALC_SETTINGS: RiskCalcSettings = {
  accountBalanceUsd: 10000,
  riskPctOverride: null,
  autoTrackEnabled: true,
};

export interface PositionRiskOutput {
  accountBalanceUsd: number;
  riskPct: number;
  riskUsd: number;
  stopDist: number;
  stopDistPct: number;
  contractSize: number;
  units: number;
  lotSize: number;
  unitLabel: string;
  reward1_5RUsd: number;
  reward2RUsd: number;
  rr1: number;
  rr2: number;
  notionalUsd: number;
}

export type PaperTradeStatus =
  | "OPEN"
  | "HIT_2R"
  | "HIT_1_5R"
  | "HIT_SL"
  | "CLOSED_MANUAL";

export interface PaperTrade {
  id: string;
  dedupKey: string;
  symbol: string;
  timeframe: Timeframe;
  direction: "BUY" | "SELL";
  strength: string;
  openedAtUtc: string;
  openedBarTime: number;
  entryPrice: number;
  stopLossPrice: number;
  target1_5R: number;
  target2R: number;
  riskUsd: number;
  lotSize: number;
  units: number;
  unitLabel: string;
  currentPrice: number;
  unrealizedR: number;
  status: PaperTradeStatus;
  closedAtUtc: string | null;
  realizedR: number | null;
  realizedUsd: number | null;
}

export interface PaperTradeSummary {
  openCount: number;
  closedCount: number;
  winsCount: number;
  lossesCount: number;
  winRatePct: number;
  netR: number;
  netUsd: number;
  unrealizedR: number;
}

export function getContractSpec(symbol: string): { contractSize: number; unitLabel: string } {
  const sym = symbol.toUpperCase();
  if (sym === "XAUUSD" || sym === "XAGUSD") {
    return { contractSize: sym === "XAUUSD" ? 100 : 5000, unitLabel: "lot" };
  }
  if (/^(EUR|GBP|AUD|NZD|USD|CHF|CAD|JPY){2}$/.test(sym)) {
    return { contractSize: 100000, unitLabel: "lot" };
  }
  if (sym.startsWith("PAXG") || sym.startsWith("XAUT")) {
    return { contractSize: 1, unitLabel: "oz" };
  }
  const base = sym.replace(/USDT$|USD$/, "") || "unit";
  return { contractSize: 1, unitLabel: base };
}

export function calculatePositionRisk(params: {
  symbol: string;
  accountBalanceUsd: number;
  riskPct: number;
  entryPrice: number;
  stopLossPrice: number;
  target1_5R: number;
  target2R: number;
}): PositionRiskOutput {
  const balance = Math.max(0, Number.isFinite(params.accountBalanceUsd) ? params.accountBalanceUsd : 0);
  const riskPct = Math.max(0.05, Math.min(10, Number.isFinite(params.riskPct) ? params.riskPct : 0.5));
  const riskUsd = balance * (riskPct / 100);
  const stopDist = Math.abs(params.entryPrice - params.stopLossPrice);
  const stopDistPct = params.entryPrice > 0 ? (stopDist / params.entryPrice) * 100 : 0;
  const { contractSize, unitLabel } = getContractSpec(params.symbol);

  // For JPY-quoted pairs (e.g. USDJPY ~152), 1 pip move in USD per 1 unit is ~1 / entryPrice
  const symUpper = params.symbol.toUpperCase();
  const usdRiskPerUnit =
    symUpper.endsWith("JPY") && params.entryPrice > 10
      ? stopDist / params.entryPrice
      : stopDist;

  const units = usdRiskPerUnit > 1e-8 ? riskUsd / usdRiskPerUnit : 0;
  const lotSize = contractSize > 0 ? units / contractSize : units;
  const notionalUsd =
    symUpper.endsWith("JPY") && params.entryPrice > 10
      ? units
      : units * Math.max(0, params.entryPrice);

  const d1 = Math.abs(params.target1_5R - params.entryPrice);
  const d2 = Math.abs(params.target2R - params.entryPrice);
  const rr1 = stopDist > 1e-8 ? d1 / stopDist : 1.5;
  const rr2 = stopDist > 1e-8 ? d2 / stopDist : 2.0;

  return {
    accountBalanceUsd: Math.round(balance * 100) / 100,
    riskPct: Math.round(riskPct * 100) / 100,
    riskUsd: Math.round(riskUsd * 100) / 100,
    stopDist: stopDist < 0.05 ? Math.round(stopDist * 100000) / 100000 : Math.round(stopDist * 1000) / 1000,
    stopDistPct: Math.round(stopDistPct * 100) / 100,
    contractSize,
    units: Math.round(units * 10000) / 10000,
    lotSize: Math.round(lotSize * 1000) / 1000,
    unitLabel,
    reward1_5RUsd: Math.round(riskUsd * rr1 * 100) / 100,
    reward2RUsd: Math.round(riskUsd * rr2 * 100) / 100,
    rr1: Math.round(rr1 * 100) / 100,
    rr2: Math.round(rr2 * 100) / 100,
    notionalUsd: Math.round(notionalUsd * 100) / 100,
  };
}

export function loadRiskCalcSettings(): RiskCalcSettings {
  if (typeof window === "undefined") return DEFAULT_RISK_CALC_SETTINGS;
  try {
    const raw = window.localStorage.getItem(RISK_CALC_STORAGE_KEY);
    if (!raw) return DEFAULT_RISK_CALC_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<RiskCalcSettings>;
    return {
      accountBalanceUsd:
        typeof parsed.accountBalanceUsd === "number" && parsed.accountBalanceUsd >= 0
          ? parsed.accountBalanceUsd
          : DEFAULT_RISK_CALC_SETTINGS.accountBalanceUsd,
      riskPctOverride:
        typeof parsed.riskPctOverride === "number" && parsed.riskPctOverride > 0
          ? Math.min(10, parsed.riskPctOverride)
          : null,
      autoTrackEnabled:
        typeof parsed.autoTrackEnabled === "boolean"
          ? parsed.autoTrackEnabled
          : DEFAULT_RISK_CALC_SETTINGS.autoTrackEnabled,
    };
  } catch {
    return DEFAULT_RISK_CALC_SETTINGS;
  }
}

export function saveRiskCalcSettings(settings: RiskCalcSettings): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(RISK_CALC_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // ignore storage errors
  }
}

export function loadPaperTrades(): PaperTrade[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(PAPER_TRADES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as PaperTrade[]).slice(0, 60) : [];
  } catch {
    return [];
  }
}

export function savePaperTrades(trades: PaperTrade[]): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(PAPER_TRADES_STORAGE_KEY, JSON.stringify(trades.slice(0, 60)));
  } catch {
    // ignore storage errors
  }
}

function calcTradeR(trade: PaperTrade, price: number): number {
  const stopDist = Math.abs(trade.entryPrice - trade.stopLossPrice);
  if (stopDist <= 1e-8) return 0;
  const move = trade.direction === "BUY" ? price - trade.entryPrice : trade.entryPrice - price;
  return Math.round((move / stopDist) * 100) / 100;
}

/**
 * Adds a paper trade for the current decisive BUY/SELL verdict if an equivalent setup
 * on the same symbol + timeframe + barTime (or open same-direction trade) is not already tracked.
 */
export function autoTrackPaperTrade(params: {
  trades: PaperTrade[];
  symbol: string;
  timeframe: Timeframe;
  barTime: number;
  direction: "BUY" | "SELL";
  strength: string;
  entryPrice: number;
  stopLossPrice: number;
  target1_5R: number;
  target2R: number;
  riskOutput: PositionRiskOutput;
  nowIso?: string;
}): { trades: PaperTrade[]; added: boolean } {
  const { trades, symbol, timeframe, barTime, direction, entryPrice, stopLossPrice, target1_5R, target2R, riskOutput } = params;
  if (Math.abs(entryPrice - stopLossPrice) <= 1e-6 || entryPrice <= 0) {
    return { trades, added: false };
  }

  const dedupKey = `${symbol}:${timeframe}:${direction}:${barTime}`;
  const alreadyExists = trades.some(
    (t) =>
      t.dedupKey === dedupKey ||
      (t.status === "OPEN" && t.symbol === symbol && t.timeframe === timeframe && t.direction === direction)
  );
  if (alreadyExists) {
    return { trades, added: false };
  }

  const nowIso = params.nowIso ?? new Date().toISOString();
  const next: PaperTrade = {
    id: `pt_${symbol}_${timeframe}_${barTime}_${direction}`,
    dedupKey,
    symbol,
    timeframe,
    direction,
    strength: params.strength,
    openedAtUtc: nowIso,
    openedBarTime: barTime,
    entryPrice,
    stopLossPrice,
    target1_5R,
    target2R,
    riskUsd: riskOutput.riskUsd,
    lotSize: riskOutput.lotSize,
    units: riskOutput.units,
    unitLabel: riskOutput.unitLabel,
    currentPrice: entryPrice,
    unrealizedR: 0,
    status: "OPEN",
    closedAtUtc: null,
    realizedR: null,
    realizedUsd: null,
  };

  return {
    trades: [next, ...trades].slice(0, 60),
    added: true,
  };
}

/**
 * Conservative adverse-first mark-to-market update for open paper positions.
 */
export function markToMarketPaperTrades(params: {
  trades: PaperTrade[];
  symbol: string;
  bars: OhlcBar[];
  nowIso?: string;
}): PaperTrade[] {
  const { trades, symbol, bars } = params;
  if (bars.length === 0) return trades;
  const lastBar = bars[bars.length - 1];
  const spot = lastBar.close;
  const nowIso = params.nowIso ?? new Date().toISOString();

  return trades.map((t) => {
    if (t.status !== "OPEN" || t.symbol !== symbol) return t;
    const relevantBars = bars.filter((b) => b.time >= t.openedBarTime);
    let status: PaperTradeStatus = "OPEN";
    let realizedR: number | null = null;

    for (const bar of relevantBars) {
      if (t.direction === "BUY") {
        // Conservative adverse-first: SL checked before TP
        if (bar.low <= t.stopLossPrice) {
          status = "HIT_SL";
          realizedR = -1;
          break;
        }
        if (bar.high >= t.target2R) {
          status = "HIT_2R";
          realizedR = 2;
          break;
        }
        if (bar.high >= t.target1_5R) {
          status = "HIT_1_5R";
          realizedR = 1.5;
          break;
        }
      } else {
        if (bar.high >= t.stopLossPrice) {
          status = "HIT_SL";
          realizedR = -1;
          break;
        }
        if (bar.low <= t.target2R) {
          status = "HIT_2R";
          realizedR = 2;
          break;
        }
        if (bar.low <= t.target1_5R) {
          status = "HIT_1_5R";
          realizedR = 1.5;
          break;
        }
      }
    }

    const unrealizedR = calcTradeR(t, spot);
    if (status !== "OPEN" && realizedR !== null) {
      return {
        ...t,
        status,
        currentPrice: spot,
        unrealizedR: realizedR,
        realizedR,
        realizedUsd: Math.round(t.riskUsd * realizedR * 100) / 100,
        closedAtUtc: nowIso,
      };
    }

    return {
      ...t,
      currentPrice: spot,
      unrealizedR,
    };
  });
}

export function closePaperTradeManually(
  trades: PaperTrade[],
  tradeId: string,
  exitPrice?: number,
  nowIso: string = new Date().toISOString()
): PaperTrade[] {
  return trades.map((t) => {
    if (t.id !== tradeId || t.status !== "OPEN") return t;
    const closePx = exitPrice ?? t.currentPrice;
    const r = calcTradeR(t, closePx);
    return {
      ...t,
      status: "CLOSED_MANUAL",
      currentPrice: closePx,
      unrealizedR: r,
      realizedR: r,
      realizedUsd: Math.round(t.riskUsd * r * 100) / 100,
      closedAtUtc: nowIso,
    };
  });
}

export function summarizePaperTrades(trades: PaperTrade[]): PaperTradeSummary {
  const open = trades.filter((t) => t.status === "OPEN");
  const closed = trades.filter((t) => t.status !== "OPEN");
  const wins = closed.filter((t) => (t.realizedR ?? 0) > 0);
  const losses = closed.filter((t) => (t.realizedR ?? 0) < 0);
  const netR = closed.reduce((acc, t) => acc + (t.realizedR ?? 0), 0);
  const netUsd = closed.reduce((acc, t) => acc + (t.realizedUsd ?? 0), 0);
  const unrealizedR = open.reduce((acc, t) => acc + t.unrealizedR, 0);

  return {
    openCount: open.length,
    closedCount: closed.length,
    winsCount: wins.length,
    lossesCount: losses.length,
    winRatePct: closed.length > 0 ? Math.round((wins.length / closed.length) * 1000) / 10 : 0,
    netR: Math.round(netR * 100) / 100,
    netUsd: Math.round(netUsd * 100) / 100,
    unrealizedR: Math.round(unrealizedR * 100) / 100,
  };
}
