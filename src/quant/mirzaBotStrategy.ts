/**
 * Standalone Mirza Trader 1H Order Block Bot Strategy, Risk Engine & Causal Backtester.
 *
 * Implements the full Mirza SMC methodology strictly causally on closed OHLCV bars:
 * 1. Rule of 3rd Candle: Candle 1 = OB, Candle 2 = displacement bar, valid touch >= Candle 3.
 * 2. CHoCH Trend Weakness: break of prior pullback swing (point B) after point C.
 * 3. IDM Liquidity Sweep or X-CHoCH Wick-Sweep Exception (IDM exempt when A->C only wick breaks).
 * 4. Single OB (direct edge entry) vs Multi-OB (requires Single Candle liquidity sweep inside/near OB).
 * 5. Gann Box 0-1.5x Filter: flags extended OBs far beyond 1.5x zone width.
 * 6. 2-Stage Safe Stop-Loss: Stage-1 (OB edge + spread buffer) -> Stage-2 Half-Distance Rule toward Point C.
 * 7. Targets: 1.5R (`tp1.5`), 2.0R, 3.0R with Max-2-Stops-Per-Zone advisory guard.
 * 8. Session Priority (London-NY Overlap, NY, London, Asia) as non-blocking advisory warnings (NO hard veto).
 */

import { assessTradingSession } from "./smcPlaybook";
import { roundPrice } from "./syntheticData";
import type { OhlcBar, TradingSessionInfo } from "./types";

export type MirzaDirection = "BULLISH" | "BEARISH";
export type MirzaEntryMode = "OB_EDGE" | "OB_MID";
export type MirzaTpMode = "TP_1_5R" | "TP_2R" | "TP_3R";
export type MirzaSessionMode = "ALL" | "LONDON_NY" | "PRIORITY_1_ONLY";
export type MirzaZoneLifecycle = "READY" | "ACTIVE" | "INVALIDATED" | "MITIGATED";

export interface MirzaBotConfig {
  enabled: boolean;
  autoPaperTrade: boolean;
  accountBalanceUsd: number;
  riskPerTradePct: number;
  entryMode: MirzaEntryMode;
  tpMode: MirzaTpMode;
  sessionFilter: MirzaSessionMode;
  requireThirdCandle: boolean;
  requireChoch: boolean;
  requireIdmOrXChoch: boolean;
  useHalfRuleStop: boolean;
  useGannBoxFilter: boolean;
  maxStopsPerZone: number;
  spreadBps: number; // default 2.5 bps (~0.025%)
  maxActiveAgeBars: number;
  maxConcurrentTrades: number;
  cooldownBars: number;
}

export const DEFAULT_MIRZA_BOT_CONFIG: MirzaBotConfig = {
  enabled: true,
  autoPaperTrade: false,
  accountBalanceUsd: 10_000,
  riskPerTradePct: 1.0,
  entryMode: "OB_EDGE",
  tpMode: "TP_1_5R",
  sessionFilter: "ALL",
  requireThirdCandle: true,
  requireChoch: true,
  requireIdmOrXChoch: true,
  useHalfRuleStop: true,
  useGannBoxFilter: true,
  maxStopsPerZone: 2,
  spreadBps: 2.5,
  maxActiveAgeBars: 64,
  maxConcurrentTrades: 2,
  cooldownBars: 2,
};

export const MIRZA_CONFIG_STORAGE_KEY = "mirza_bot_config_v1";
export const MIRZA_TRADES_STORAGE_KEY = "mirza_bot_paper_trades_v1";

export function sanitizeMirzaBotConfig(raw?: Partial<MirzaBotConfig> | null): MirzaBotConfig {
  const b = DEFAULT_MIRZA_BOT_CONFIG;
  if (!raw || typeof raw !== "object") return { ...b };
  const clamp = (v: unknown, lo: number, hi: number, fb: number) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : fb;
  };
  const entryMode: MirzaEntryMode = raw.entryMode === "OB_MID" ? "OB_MID" : "OB_EDGE";
  const tpMode: MirzaTpMode =
    raw.tpMode === "TP_2R" || raw.tpMode === "TP_3R" ? raw.tpMode : "TP_1_5R";
  const sessionFilter: MirzaSessionMode =
    raw.sessionFilter === "LONDON_NY" || raw.sessionFilter === "PRIORITY_1_ONLY"
      ? raw.sessionFilter
      : "ALL";

  return {
    enabled: typeof raw.enabled === "boolean" ? raw.enabled : b.enabled,
    autoPaperTrade: typeof raw.autoPaperTrade === "boolean" ? raw.autoPaperTrade : b.autoPaperTrade,
    accountBalanceUsd: Math.round(clamp(raw.accountBalanceUsd, 100, 10_000_000, b.accountBalanceUsd)),
    riskPerTradePct: Math.round(clamp(raw.riskPerTradePct, 0.1, 10, b.riskPerTradePct) * 100) / 100,
    entryMode,
    tpMode,
    sessionFilter,
    requireThirdCandle: typeof raw.requireThirdCandle === "boolean" ? raw.requireThirdCandle : b.requireThirdCandle,
    requireChoch: typeof raw.requireChoch === "boolean" ? raw.requireChoch : b.requireChoch,
    requireIdmOrXChoch: typeof raw.requireIdmOrXChoch === "boolean" ? raw.requireIdmOrXChoch : b.requireIdmOrXChoch,
    useHalfRuleStop: typeof raw.useHalfRuleStop === "boolean" ? raw.useHalfRuleStop : b.useHalfRuleStop,
    useGannBoxFilter: typeof raw.useGannBoxFilter === "boolean" ? raw.useGannBoxFilter : b.useGannBoxFilter,
    maxStopsPerZone: Math.round(clamp(raw.maxStopsPerZone, 1, 5, b.maxStopsPerZone)),
    spreadBps: Math.round(clamp(raw.spreadBps, 0, 50, b.spreadBps) * 10) / 10,
    maxActiveAgeBars: Math.round(clamp(raw.maxActiveAgeBars, 12, 200, b.maxActiveAgeBars)),
    maxConcurrentTrades: Math.round(clamp(raw.maxConcurrentTrades, 1, 6, b.maxConcurrentTrades)),
    cooldownBars: Math.round(clamp(raw.cooldownBars, 0, 24, b.cooldownBars)),
  };
}

export interface MirzaChecklistStep {
  id: "RULE_3" | "CHOCH" | "IDM" | "SINGLE_CANDLE";
  passed: boolean;
  labelFa: string;
  labelEn: string;
}

export interface MirzaObZone {
  id: string;
  direction: MirzaDirection;
  obIndex: number;
  confirmedIndex: number;
  formedTime: number;
  top: number;
  bottom: number;
  mid: number;
  candlesSinceOb: number;
  thirdCandleRulePassed: boolean;
  pointCIndex: number;
  pointCPrice: number;
  chochIndex: number;
  chochLevel: number;
  chochBroken: boolean;
  pointXIndex: number | null;
  pointXPrice: number | null;
  idmLevel: number | null;
  idmSwept: boolean;
  mode: "X_CHOCH_SWEEP" | "STANDARD_IDM";
  singleCandleRule: "SINGLE_OB_DIRECT" | "MULTI_OB_NEED_SINGLE_CANDLE";
  singleCandleConfirmed: boolean;
  gannExtended: boolean;
  displacementRatio: number;
  lifecycle: MirzaZoneLifecycle;
  entryPrice: number;
  stage1StopLoss: number;
  stage2SafeStopLoss: number;
  stopPrice: number;
  stopAdjustedByHalfRule: boolean;
  tp1_5Price: number;
  tp2Price: number;
  tp3Price: number;
  targetPrice: number;
  rrToTarget: number;
  checksPassed: number; // 0..4
  checklistSteps: MirzaChecklistStep[];
}

export interface MirzaTradePlan {
  zoneId: string;
  side: "LONG" | "SHORT";
  direction: MirzaDirection;
  mode: "X_CHOCH_SWEEP" | "STANDARD_IDM";
  entryPrice: number;
  stopPrice: number;
  stage1StopLoss: number;
  stage2SafeStopLoss: number;
  stopAdjustedByHalfRule: boolean;
  tp1_5Price: number;
  tp2Price: number;
  tp3Price: number;
  targetPrice: number;
  riskDist: number;
  riskPct: number;
  rrRatio: number;
  riskUsd: number;
  positionSizeUnits: number;
  obTop: number;
  obBottom: number;
  pointC: number;
  chochLevel: number;
  idmLevel: number | null;
  checksPassed: number;
  checklistSteps: MirzaChecklistStep[];
  session: TradingSessionInfo;
  warningsFa: string[];
  warningsEn: string[];
  isReadySignal: boolean;
  createdBarTime: number;
}

export interface MirzaPaperTrade {
  id: string;
  zoneId: string;
  symbol: string;
  timeframe: string;
  side: "LONG" | "SHORT";
  mode: "X_CHOCH_SWEEP" | "STANDARD_IDM";
  entryPrice: number;
  stopPrice: number;
  stage1StopLoss: number;
  stopAdjustedByHalfRule: boolean;
  tp1_5Price: number;
  tp2Price: number;
  tp3Price: number;
  targetPrice: number;
  riskUsd: number;
  units: number;
  openedAtTime: number;
  openedAtUtc: string;
  status: "OPEN" | "HIT_TP1_5" | "HIT_TP" | "HIT_SL" | "CLOSED_MANUAL";
  closedAtUtc: string | null;
  exitPrice: number | null;
  realizedR: number | null;
  realizedPnlUsd: number | null;
  unrealizedR: number;
  currentPrice: number;
  note?: string;
  tags?: string[];
  session?: TradingSessionInfo["session"];
}

export interface MirzaBacktestTrade {
  id: string;
  zoneId: string;
  side: "LONG" | "SHORT";
  mode: "X_CHOCH_SWEEP" | "STANDARD_IDM";
  session: TradingSessionInfo["session"];
  entryIndex: number;
  exitIndex: number;
  entryTime: number;
  exitTime: number;
  entryPrice: number;
  stopPrice: number;
  targetPrice: number;
  exitPrice: number;
  halfRuleApplied: boolean;
  outcome: "WIN" | "LOSS" | "OPEN";
  rMultiple: number;
  pnlUsd: number;
  equityAfter: number;
}

export interface MirzaSessionStats {
  session: TradingSessionInfo["session"];
  trades: number;
  wins: number;
  winRatePct: number;
  netR: number;
}

export interface MirzaBacktestReport {
  trades: MirzaBacktestTrade[];
  totalTrades: number;
  wins: number;
  losses: number;
  winRatePct: number;
  profitFactor: number;
  expectancyR: number;
  netR: number;
  netPnlUsd: number;
  maxDrawdownPct: number;
  endingEquityUsd: number;
  halfRuleCount: number;
  xChochCount: number;
  equityCurve: Array<{ index: number; time: number; equity: number }>;
  sessionBreakdown: MirzaSessionStats[];
}

function fmtLevel(p: number): string {
  if (!Number.isFinite(p)) return "—";
  if (p >= 1000) return p.toFixed(2);
  if (p >= 10) return p.toFixed(3);
  return p.toFixed(5);
}

function avgRangePrior(bars: OhlcBar[], endIdxExclusive: number, lookback = 14): number {
  const start = Math.max(0, endIdxExclusive - lookback);
  let sum = 0;
  let count = 0;
  for (let i = start; i < endIdxExclusive; i++) {
    const r = bars[i].high - bars[i].low;
    if (Number.isFinite(r) && r > 0) {
      sum += r;
      count += 1;
    }
  }
  return count > 0 ? sum / count : 0;
}

/**
 * Strictly causal detector for Mirza 1H Order Blocks up to `endIdx` (defaults to latest closed bar).
 * An Order Block is the last opposing candle immediately prior to a strong displacement move
 * that breaks the opposing candle's range with body displacement >= 1.05x trailing avg range.
 */
export function scanMirzaOrderBlocks(
  bars: OhlcBar[],
  config: MirzaBotConfig = DEFAULT_MIRZA_BOT_CONFIG,
  endIdx: number = bars.length - 1
): MirzaObZone[] {
  const limitIdx = Math.min(bars.length - 1, endIdx);
  if (limitIdx < 6) return [];

  const spreadFrac = Math.max(0, config.spreadBps) / 10_000;
  const startScan = Math.max(2, limitIdx - Math.max(160, config.maxActiveAgeBars * 2));

  interface RawOb {
    direction: MirzaDirection;
    obIndex: number;
    confirmedIndex: number;
    top: number;
    bottom: number;
    displacementRatio: number;
    invalidated: boolean;
  }

  const rawObs: RawOb[] = [];

  for (let i = startScan; i <= limitIdx; i++) {
    const prev = bars[i - 1];
    const curr = bars[i];
    const avgR = avgRangePrior(bars, i - 1, 14) || Math.max(curr.high - curr.low, curr.close * 0.002);
    const currBody = Math.abs(curr.close - curr.open);
    const prevRange = Math.max(prev.high - prev.low, avgR * 0.25);

    // Bullish OB: bearish candle followed by strong bullish displacement candle closing above prev high
    const bullImpulse =
      prev.close <= prev.open &&
      curr.close > curr.open &&
      curr.close > prev.high &&
      currBody >= avgR * 0.72 &&
      (curr.high - curr.low) >= prevRange * 0.85;

    // Bearish OB: bullish candle followed by strong bearish displacement candle closing below prev low
    const bearImpulse =
      prev.close >= prev.open &&
      curr.close < curr.open &&
      curr.close < prev.low &&
      currBody >= avgR * 0.72 &&
      (curr.high - curr.low) >= prevRange * 0.85;

    if (bullImpulse || bearImpulse) {
      const direction: MirzaDirection = bullImpulse ? "BULLISH" : "BEARISH";
      const lastSame = rawObs[rawObs.length - 1];
      // Avoid clustering duplicate OBs within 2 bars in the same direction
      if (!lastSame || lastSame.direction !== direction || i - 1 - lastSame.obIndex >= 3) {
        const ref = curr.close;
        rawObs.push({
          direction,
          obIndex: i - 1,
          confirmedIndex: i,
          top: roundPrice(prev.high, ref),
          bottom: roundPrice(prev.low, ref),
          displacementRatio: Number((currBody / Math.max(1e-8, avgR)).toFixed(2)),
          invalidated: false,
        });
      }
    }
  }

  const refPrice = bars[limitIdx].close;
  const spreadBuffer = roundPrice(Math.max(refPrice * spreadFrac, refPrice * 0.00015), refPrice);

  // Evaluate invalidation causally up to limitIdx
  for (const ob of rawObs) {
    for (let k = ob.confirmedIndex + 1; k <= limitIdx; k++) {
      const b = bars[k];
      if (ob.direction === "BULLISH" && b.close < ob.bottom) {
        ob.invalidated = true;
        break;
      }
      if (ob.direction === "BEARISH" && b.close > ob.top) {
        ob.invalidated = true;
        break;
      }
    }
  }

  // Count non-invalidated non-extended OBs per direction for Single vs Multi OB rule
  const activeCounts: Record<MirzaDirection, number> = { BULLISH: 0, BEARISH: 0 };
  for (const ob of rawObs) {
    if (ob.invalidated) continue;
    if (limitIdx - ob.obIndex > config.maxActiveAgeBars) continue;
    const width = Math.max(ob.top - ob.bottom, 1e-6);
    const dist = ob.direction === "BULLISH" ? refPrice - ob.top : ob.bottom - refPrice;
    const extended = dist > width * 1.5;
    if (!config.useGannBoxFilter || !extended) {
      activeCounts[ob.direction] += 1;
    }
  }

  const results: MirzaObZone[] = [];

  for (const ob of rawObs.slice(-18)) {
    const wantBull = ob.direction === "BULLISH";
    const candlesSinceOb = Math.max(0, limitIdx - ob.obIndex);
    const thirdCandleRulePassed = candlesSinceOb >= 2;

    // Point C: deepest pullback / touch after Candle 2
    const searchStart = Math.min(limitIdx, ob.obIndex + 2);
    let idxC = searchStart;
    for (let i = searchStart; i <= limitIdx; i++) {
      if (wantBull ? bars[i].low <= bars[idxC].low : bars[i].high >= bars[idxC].high) {
        idxC = i;
      }
    }
    const pointCPrice = roundPrice(wantBull ? bars[idxC].low : bars[idxC].high, refPrice);

    // Point B (CHoCH level): prior swing high/low before C
    let idxB = Math.max(0, idxC - 3);
    const bStart = Math.max(0, idxC - 14);
    for (let i = idxC - 1; i >= bStart; i--) {
      if (wantBull ? bars[i].high > bars[idxB].high : bars[i].low < bars[idxB].low) {
        idxB = i;
      }
    }
    const chochLevel = roundPrice(wantBull ? bars[idxB].high : bars[idxB].low, refPrice);
    const idxA = Math.max(0, idxB - 2);

    // X-CHoCH Wick Sweep exception: between A and C only wick breaks occurred
    let onlyWickBreaks = idxC > idxA + 1;
    for (let i = idxA + 1; i <= idxC; i++) {
      const prevBar = bars[i - 1];
      const curBar = bars[i];
      if (wantBull && curBar.close < prevBar.low) {
        onlyWickBreaks = false;
        break;
      }
      if (!wantBull && curBar.close > prevBar.high) {
        onlyWickBreaks = false;
        break;
      }
    }
    const mode: MirzaObZone["mode"] = onlyWickBreaks ? "X_CHOCH_SWEEP" : "STANDARD_IDM";

    let chochBroken = false;
    for (let i = idxC + 1; i <= limitIdx; i++) {
      if (wantBull ? bars[i].high > chochLevel : bars[i].low < chochLevel) {
        chochBroken = true;
        break;
      }
    }

    // Point X & IDM pullback between C and X
    let pointXIndex: number | null = null;
    let pointXPrice: number | null = null;
    let idmLevel: number | null = null;
    let idmSwept = mode === "X_CHOCH_SWEEP";

    if (idxC < limitIdx) {
      let idxX = idxC + 1;
      for (let i = idxC + 1; i <= limitIdx; i++) {
        if (wantBull ? bars[i].high >= bars[idxX].high : bars[i].low <= bars[idxX].low) {
          idxX = i;
        }
      }
      pointXIndex = idxX;
      pointXPrice = roundPrice(wantBull ? bars[idxX].high : bars[idxX].low, refPrice);

      if (idxX > idxC + 1) {
        let idmVal = bars[idxC + 1][wantBull ? "low" : "high"];
        for (let i = idxC + 1; i < idxX; i++) {
          idmVal = wantBull ? Math.min(idmVal, bars[i].low) : Math.max(idmVal, bars[i].high);
        }
        idmLevel = roundPrice(idmVal, refPrice);

        for (let i = idxX + 1; i <= limitIdx; i++) {
          if (wantBull ? bars[i].low <= idmLevel : bars[i].high >= idmLevel) {
            idmSwept = true;
            break;
          }
        }
      }
    }

    const width = Math.max(ob.top - ob.bottom, 1e-6);
    const distFromEdge = wantBull ? refPrice - ob.top : ob.bottom - refPrice;
    const gannExtended = distFromEdge > width * 1.5;

    const singleCandleRule: MirzaObZone["singleCandleRule"] =
      activeCounts[ob.direction] >= 2 ? "MULTI_OB_NEED_SINGLE_CANDLE" : "SINGLE_OB_DIRECT";

    let singleCandleConfirmed = singleCandleRule === "SINGLE_OB_DIRECT";
    if (!singleCandleConfirmed && limitIdx >= 1) {
      const prevBar = bars[limitIdx - 1];
      const curBar = bars[limitIdx];
      const sweptWickOnly = wantBull
        ? curBar.low < prevBar.low && curBar.close >= prevBar.low
        : curBar.high > prevBar.high && curBar.close <= prevBar.high;
      if (sweptWickOnly) singleCandleConfirmed = true;
    }

    const mid = roundPrice((ob.top + ob.bottom) / 2, refPrice);
    const entryPrice = roundPrice(
      config.entryMode === "OB_MID" ? mid : wantBull ? ob.top : ob.bottom,
      refPrice
    );

    const stage1StopLoss = roundPrice(
      wantBull ? ob.bottom - spreadBuffer : ob.top + spreadBuffer,
      refPrice
    );

    // Stage 2 Half-Distance Safe Stop-Loss Rule toward point C
    const baseStopDist = Math.abs(entryPrice - stage1StopLoss);
    const distToC = Math.abs(stage1StopLoss - pointCPrice);
    let stage2SafeStopLoss = stage1StopLoss;
    let stopAdjustedByHalfRule = false;

    if (
      config.useHalfRuleStop &&
      baseStopDist > 0 &&
      distToC > 0 &&
      distToC < baseStopDist * 0.5 &&
      ((wantBull && pointCPrice < stage1StopLoss) || (!wantBull && pointCPrice > stage1StopLoss))
    ) {
      stage2SafeStopLoss = roundPrice(
        wantBull ? pointCPrice - spreadBuffer : pointCPrice + spreadBuffer,
        refPrice
      );
      stopAdjustedByHalfRule = true;
    }

    const stopPrice = stage2SafeStopLoss;
    const riskDist = Math.max(Math.abs(entryPrice - stopPrice), refPrice * 0.0012);
    const sign = wantBull ? 1 : -1;

    const tp1_5Price = roundPrice(entryPrice + sign * riskDist * 1.5, refPrice);
    const tp2Price = roundPrice(entryPrice + sign * riskDist * 2.0, refPrice);
    const tp3Price = roundPrice(entryPrice + sign * riskDist * 3.0, refPrice);
    const targetPrice =
      config.tpMode === "TP_3R" ? tp3Price : config.tpMode === "TP_2R" ? tp2Price : tp1_5Price;
    const rrToTarget =
      config.tpMode === "TP_3R" ? 3.0 : config.tpMode === "TP_2R" ? 2.0 : 1.5;

    const checklistSteps: MirzaChecklistStep[] = [
      {
        id: "RULE_3",
        passed: thirdCandleRulePassed,
        labelFa: `قانون کندل سوم (${candlesSinceOb} کندل پس از OB)`,
        labelEn: `Rule of 3rd Candle (${candlesSinceOb} bars since OB)`,
      },
      {
        id: "CHOCH",
        passed: chochBroken,
        labelFa: `ضعف روند CHoCH (${fmtLevel(chochLevel)})`,
        labelEn: `CHoCH Trend Weakness (${fmtLevel(chochLevel)})`,
      },
      {
        id: "IDM",
        passed: idmSwept,
        labelFa:
          mode === "X_CHOCH_SWEEP"
            ? "سوئیپ X-CHoCH (بی‌نیاز از IDM)"
            : `جمع‌آوری نقدینگی IDM (${idmLevel !== null ? fmtLevel(idmLevel) : "در حال ردیابی"})`,
        labelEn:
          mode === "X_CHOCH_SWEEP"
            ? "X-CHoCH Wick Sweep (IDM Exempt)"
            : `IDM Sweep (${idmLevel !== null ? fmtLevel(idmLevel) : "Tracking X"})`,
      },
      {
        id: "SINGLE_CANDLE",
        passed: singleCandleConfirmed,
        labelFa:
          singleCandleRule === "SINGLE_OB_DIRECT"
            ? "تک اوردربلاک (ورود مستقیم لبه)"
            : singleCandleConfirmed
              ? "سینگل کندل درون چند OB تأیید شد"
              : "در انتظار سینگل کندل در OB",
        labelEn:
          singleCandleRule === "SINGLE_OB_DIRECT"
            ? "Single OB Direct Edge Entry"
            : singleCandleConfirmed
              ? "Multi-OB Single Candle Confirmed"
              : "Awaiting Single Candle Sweep",
      },
    ];

    const checksPassed = checklistSteps.reduce((acc, s) => acc + (s.passed ? 1 : 0), 0);

    const ruleOk =
      (!config.requireThirdCandle || thirdCandleRulePassed) &&
      (!config.requireChoch || chochBroken) &&
      (!config.requireIdmOrXChoch || idmSwept) &&
      singleCandleConfirmed;

    const agedOut = candlesSinceOb > config.maxActiveAgeBars;
    const gannBlocked = config.useGannBoxFilter && gannExtended;
    const lifecycle: MirzaZoneLifecycle = ob.invalidated
      ? "INVALIDATED"
      : agedOut
        ? "MITIGATED"
        : ruleOk && !gannBlocked
          ? "READY"
          : "ACTIVE";

    results.push({
      id: `mirza-${wantBull ? "bull" : "bear"}-${bars[ob.obIndex].time}`,
      direction: ob.direction,
      obIndex: ob.obIndex,
      confirmedIndex: ob.confirmedIndex,
      formedTime: bars[ob.obIndex].time,
      top: ob.top,
      bottom: ob.bottom,
      mid,
      candlesSinceOb,
      thirdCandleRulePassed,
      pointCIndex: idxC,
      pointCPrice,
      chochIndex: idxB,
      chochLevel,
      chochBroken,
      pointXIndex,
      pointXPrice,
      idmLevel,
      idmSwept,
      mode,
      singleCandleRule,
      singleCandleConfirmed,
      gannExtended,
      displacementRatio: ob.displacementRatio,
      lifecycle,
      entryPrice,
      stage1StopLoss,
      stage2SafeStopLoss,
      stopPrice,
      stopAdjustedByHalfRule,
      tp1_5Price,
      tp2Price,
      tp3Price,
      targetPrice,
      rrToTarget,
      checksPassed,
      checklistSteps,
    });
  }

  return results;
}

export function buildMirzaTradePlan(
  zone: MirzaObZone,
  config: MirzaBotConfig,
  bars: OhlcBar[],
  stopCountInZone = 0
): MirzaTradePlan {
  const latestBar = bars[bars.length - 1];
  const session = assessTradingSession(latestBar?.time ?? Math.floor(Date.now() / 1000));
  const side: "LONG" | "SHORT" = zone.direction === "BULLISH" ? "LONG" : "SHORT";
  const riskDist = Math.max(Math.abs(zone.entryPrice - zone.stopPrice), zone.entryPrice * 0.0012);
  const riskPct = (riskDist / Math.max(1e-8, zone.entryPrice)) * 100;
  const riskUsd = Math.round(((config.accountBalanceUsd * config.riskPerTradePct) / 100) * 100) / 100;
  const positionSizeUnits = riskDist > 0 ? riskUsd / riskDist : 0;

  // Non-blocking advisory warnings (NO hard veto!)
  const warningsFa: string[] = [];
  const warningsEn: string[] = [];

  if (session.priority === "NOT_RECOMMENDED") {
    warningsFa.push("هشدار سشن آسیا: نقدینگی کمتر است و اسپرد نسبتاً بیشتر است (بدون مسدودسازی).");
    warningsEn.push("Asia session warning: thinner liquidity and wider relative spread (advisory only).");
  } else if (config.sessionFilter === "PRIORITY_1_ONLY" && session.priority !== "PRIORITY_1") {
    warningsFa.push("خارج از اولویت اول سشن (لندن-نیویورک) — جهت اطلاع شما نمایش داده شد.");
    warningsEn.push("Outside Priority-1 NY/London overlap window — advisory warning only.");
  }

  if (zone.gannExtended) {
    warningsFa.push("هشدار Gann Box (۰–۱.۵): قیمت فعلی بیش از ۱.۵ برابر عرض ناحیه فاصله گرفته است.");
    warningsEn.push("Gann Box 0–1.5x advisory: price extended beyond 1.5x OB width.");
  }

  if (stopCountInZone >= config.maxStopsPerZone) {
    warningsFa.push(
      `هشدار مدیریت ریسک: این ناحیه تا کنون ${stopCountInZone} استاپ خورده است (سقف پیشنهادی: ${config.maxStopsPerZone}).`
    );
    warningsEn.push(
      `Zone stop advisory: ${stopCountInZone} stops already recorded in this OB (suggested cap: ${config.maxStopsPerZone}).`
    );
  }

  if (zone.stopAdjustedByHalfRule) {
    warningsFa.push("قانون نصف فاصله فعال شد: استاپ ایمن مرحله دوم به پشت نقطه C منتقل شده است.");
    warningsEn.push("Half-Distance Rule applied: Stage-2 safe SL placed beyond Point C.");
  }

  const isReadySignal = zone.lifecycle === "READY";

  return {
    zoneId: zone.id,
    side,
    direction: zone.direction,
    mode: zone.mode,
    entryPrice: zone.entryPrice,
    stopPrice: zone.stopPrice,
    stage1StopLoss: zone.stage1StopLoss,
    stage2SafeStopLoss: zone.stage2SafeStopLoss,
    stopAdjustedByHalfRule: zone.stopAdjustedByHalfRule,
    tp1_5Price: zone.tp1_5Price,
    tp2Price: zone.tp2Price,
    tp3Price: zone.tp3Price,
    targetPrice: zone.targetPrice,
    riskDist,
    riskPct,
    rrRatio: zone.rrToTarget,
    riskUsd,
    positionSizeUnits,
    obTop: zone.top,
    obBottom: zone.bottom,
    pointC: zone.pointCPrice,
    chochLevel: zone.chochLevel,
    idmLevel: zone.idmLevel,
    checksPassed: zone.checksPassed,
    checklistSteps: zone.checklistSteps,
    session,
    warningsFa,
    warningsEn,
    isReadySignal,
    createdBarTime: latestBar?.time ?? zone.formedTime,
  };
}

export function loadMirzaBotConfig(): MirzaBotConfig {
  if (typeof window === "undefined") return { ...DEFAULT_MIRZA_BOT_CONFIG };
  try {
    const raw = window.localStorage.getItem(MIRZA_CONFIG_STORAGE_KEY);
    return raw
      ? sanitizeMirzaBotConfig(JSON.parse(raw) as Partial<MirzaBotConfig>)
      : { ...DEFAULT_MIRZA_BOT_CONFIG };
  } catch {
    return { ...DEFAULT_MIRZA_BOT_CONFIG };
  }
}

export function saveMirzaBotConfig(cfg: MirzaBotConfig): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(MIRZA_CONFIG_STORAGE_KEY, JSON.stringify(cfg));
  } catch {
    // ignore storage errors
  }
}

export function loadMirzaPaperTrades(): MirzaPaperTrade[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(MIRZA_TRADES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as MirzaPaperTrade[]) : [];
  } catch {
    return [];
  }
}

export function saveMirzaPaperTrades(trades: MirzaPaperTrade[]): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(MIRZA_TRADES_STORAGE_KEY, JSON.stringify(trades.slice(0, 120)));
  } catch {
    // ignore storage errors
  }
}

/**
 * Mark-to-market open Mirza paper trades using adverse-first SL/TP resolution.
 */
export function markToMarketMirzaTrades(
  trades: MirzaPaperTrade[],
  bars: OhlcBar[],
  symbol: string
): MirzaPaperTrade[] {
  if (bars.length === 0) return trades;
  const lastBar = bars[bars.length - 1];

  return trades.map((t) => {
    if (t.symbol !== symbol) return t;
    if (t.status === "HIT_SL" || t.status === "HIT_TP" || t.status === "CLOSED_MANUAL") return t;

    const sign = t.side === "LONG" ? 1 : -1;
    const riskDist = Math.max(1e-8, Math.abs(t.entryPrice - t.stopPrice));
    const currentPrice = lastBar.close;
    const unrealizedR = Number(((sign * (currentPrice - t.entryPrice)) / riskDist).toFixed(2));

    // Check bars strictly after trade opened
    const afterBars = bars.filter((b) => b.time > t.openedAtTime);
    let nextStatus: MirzaPaperTrade["status"] = t.status;
    let exitPrice: number | null = null;
    let realizedR: number | null = null;
    let closedAtUtc: string | null = null;

    for (const b of afterBars) {
      const hitSl = t.side === "LONG" ? b.low <= t.stopPrice : b.high >= t.stopPrice;
      const hitTp = t.side === "LONG" ? b.high >= t.targetPrice : b.low <= t.targetPrice;
      const hitTp15 = t.side === "LONG" ? b.high >= t.tp1_5Price : b.low <= t.tp1_5Price;

      // Adverse-first: SL wins if both hit inside same candle
      if (hitSl) {
        nextStatus = "HIT_SL";
        exitPrice = t.stopPrice;
        realizedR = -1;
        closedAtUtc = new Date(b.time * 1000).toISOString();
        break;
      }
      if (hitTp) {
        nextStatus = "HIT_TP";
        exitPrice = t.targetPrice;
        realizedR = Number(((sign * (t.targetPrice - t.entryPrice)) / riskDist).toFixed(2));
        closedAtUtc = new Date(b.time * 1000).toISOString();
        break;
      }
      if (hitTp15 && nextStatus === "OPEN") {
        nextStatus = "HIT_TP1_5";
      }
    }

    if (realizedR !== null && exitPrice !== null) {
      return {
        ...t,
        status: nextStatus,
        currentPrice,
        exitPrice,
        realizedR,
        realizedPnlUsd: Number((realizedR * t.riskUsd).toFixed(2)),
        unrealizedR: realizedR,
        closedAtUtc,
      };
    }

    return {
      ...t,
      status: nextStatus,
      currentPrice,
      unrealizedR,
    };
  });
}

/**
 * Strictly causal bar-by-bar Mirza Bot Backtester (adverse-first SL/TP resolution).
 */
export function runMirzaBotBacktest(
  bars: OhlcBar[],
  config: MirzaBotConfig = DEFAULT_MIRZA_BOT_CONFIG
): MirzaBacktestReport {
  const startEq = config.accountBalanceUsd;
  let equity = startEq;
  let peakEquity = startEq;
  let maxDdPct = 0;

  const trades: MirzaBacktestTrade[] = [];
  const equityCurve: Array<{ index: number; time: number; equity: number }> = [];
  const zoneStopCounts = new Map<string, number>();
  const usedZoneIds = new Set<string>();
  let lastTradeExitBar = -999;

  interface OpenPos {
    id: string;
    zoneId: string;
    side: "LONG" | "SHORT";
    mode: "X_CHOCH_SWEEP" | "STANDARD_IDM";
    session: TradingSessionInfo["session"];
    entryIndex: number;
    entryTime: number;
    entryPrice: number;
    stopPrice: number;
    targetPrice: number;
    riskDist: number;
    riskUsd: number;
    halfRuleApplied: boolean;
  }

  let openPos: OpenPos | null = null;
  const startBar = bars.length > 0 ? Math.min(bars.length - 1, 24) : 0;

  for (let i = startBar; i < bars.length; i++) {
    const bar = bars[i];
    if (!bar) continue;

    // 1. Resolve open trade first (adverse-first)
    if (openPos) {
      const hitSl = openPos.side === "LONG" ? bar.low <= openPos.stopPrice : bar.high >= openPos.stopPrice;
      const hitTp = openPos.side === "LONG" ? bar.high >= openPos.targetPrice : bar.low <= openPos.targetPrice;

      if (hitSl || hitTp) {
        const isWin = !hitSl && hitTp;
        const exitPrice = isWin ? openPos.targetPrice : openPos.stopPrice;
        const sign = openPos.side === "LONG" ? 1 : -1;
        const rMult = isWin
          ? Number(((sign * (exitPrice - openPos.entryPrice)) / Math.max(1e-8, openPos.riskDist)).toFixed(2))
          : -1;
        const pnlUsd = Number((rMult * openPos.riskUsd).toFixed(2));
        equity = Math.max(0, equity + pnlUsd);
        if (equity > peakEquity) peakEquity = equity;
        const dd = peakEquity > 0 ? ((peakEquity - equity) / peakEquity) * 100 : 0;
        if (dd > maxDdPct) maxDdPct = dd;

        if (!isWin) {
          zoneStopCounts.set(openPos.zoneId, (zoneStopCounts.get(openPos.zoneId) ?? 0) + 1);
        }

        trades.push({
          id: openPos.id,
          zoneId: openPos.zoneId,
          side: openPos.side,
          mode: openPos.mode,
          session: openPos.session,
          entryIndex: openPos.entryIndex,
          exitIndex: i,
          entryTime: openPos.entryTime,
          exitTime: bar.time,
          entryPrice: openPos.entryPrice,
          stopPrice: openPos.stopPrice,
          targetPrice: openPos.targetPrice,
          exitPrice,
          halfRuleApplied: openPos.halfRuleApplied,
          outcome: isWin ? "WIN" : "LOSS",
          rMultiple: rMult,
          pnlUsd,
          equityAfter: Number(equity.toFixed(2)),
        });
        openPos = null;
        lastTradeExitBar = i;
      }
    }

    // 2. Scan causally for ready Mirza OB retest entry
    if (!openPos && i - lastTradeExitBar >= config.cooldownBars) {
      const zones = scanMirzaOrderBlocks(bars, config, i);
      const ready = [...zones]
        .reverse()
        .find((z) => {
          if (z.lifecycle !== "READY") return false;
          if (usedZoneIds.has(z.id)) return false;
          const stops = zoneStopCounts.get(z.id) ?? 0;
          if (stops >= config.maxStopsPerZone) return false;
          // Price must interact/retest the OB zone on bar i
          const touchesZone = bar.high >= z.bottom && bar.low <= z.top;
          if (!touchesZone) return false;
          // Optional directional close confirmation inside/away from OB
          return z.direction === "BULLISH" ? bar.close >= z.bottom : bar.close <= z.top;
        });

      if (ready) {
        const session = assessTradingSession(bar.time);
        const riskDist = Math.max(Math.abs(ready.entryPrice - ready.stopPrice), ready.entryPrice * 0.0012);
        const riskUsd = (equity * config.riskPerTradePct) / 100;
        openPos = {
          id: `mbt-${trades.length + 1}`,
          zoneId: ready.id,
          side: ready.direction === "BULLISH" ? "LONG" : "SHORT",
          mode: ready.mode,
          session: session.session,
          entryIndex: i,
          entryTime: bar.time,
          entryPrice: ready.entryPrice,
          stopPrice: ready.stopPrice,
          targetPrice: ready.targetPrice,
          riskDist,
          riskUsd,
          halfRuleApplied: ready.stopAdjustedByHalfRule,
        };
        usedZoneIds.add(ready.id);
      }
    }

    equityCurve.push({ index: i, time: bar.time, equity: Number(equity.toFixed(2)) });
  }

  const closedTrades = trades;
  const wins = closedTrades.filter((t) => t.outcome === "WIN").length;
  const losses = closedTrades.filter((t) => t.outcome === "LOSS").length;
  const grossWin = closedTrades.filter((t) => t.pnlUsd > 0).reduce((s, t) => s + t.pnlUsd, 0);
  const grossLoss = Math.abs(closedTrades.filter((t) => t.pnlUsd < 0).reduce((s, t) => s + t.pnlUsd, 0));
  const netR = closedTrades.reduce((s, t) => s + t.rMultiple, 0);

  const sessionMap = new Map<TradingSessionInfo["session"], { trades: number; wins: number; netR: number }>();
  for (const s of ["NY_LONDON_OVERLAP", "NEW_YORK", "LONDON", "ASIA"] as const) {
    sessionMap.set(s, { trades: 0, wins: 0, netR: 0 });
  }
  for (const t of closedTrades) {
    const cur = sessionMap.get(t.session) ?? { trades: 0, wins: 0, netR: 0 };
    cur.trades += 1;
    if (t.outcome === "WIN") cur.wins += 1;
    cur.netR += t.rMultiple;
    sessionMap.set(t.session, cur);
  }

  const sessionBreakdown: MirzaSessionStats[] = Array.from(sessionMap.entries()).map(([session, st]) => ({
    session,
    trades: st.trades,
    wins: st.wins,
    winRatePct: st.trades > 0 ? Number(((st.wins / st.trades) * 100).toFixed(1)) : 0,
    netR: Number(st.netR.toFixed(2)),
  }));

  return {
    trades: closedTrades,
    totalTrades: closedTrades.length,
    wins,
    losses,
    winRatePct: closedTrades.length > 0 ? Number(((wins / closedTrades.length) * 100).toFixed(1)) : 0,
    profitFactor: grossLoss > 0 ? Number((grossWin / grossLoss).toFixed(2)) : grossWin > 0 ? 9.99 : 0,
    expectancyR: closedTrades.length > 0 ? Number((netR / closedTrades.length).toFixed(2)) : 0,
    netR: Number(netR.toFixed(2)),
    netPnlUsd: Number((equity - startEq).toFixed(2)),
    maxDrawdownPct: Number(maxDdPct.toFixed(2)),
    endingEquityUsd: Number(equity.toFixed(2)),
    halfRuleCount: closedTrades.filter((t) => t.halfRuleApplied).length,
    xChochCount: closedTrades.filter((t) => t.mode === "X_CHOCH_SWEEP").length,
    equityCurve,
    sessionBreakdown,
  };
}
