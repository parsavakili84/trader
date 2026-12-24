import assert from "node:assert/strict";
import test from "node:test";
import type { OhlcBar } from "../quant/types";
import { classifyPostTradeMistake, createPreTradeJournalEntry, runTradingDeskCouncil } from "./deskAgents";
import { buildAdvancedMarketContext, detectCausalMarketStructure } from "./marketContext";
import {
  computeCalibrationReport,
  computePsi,
  computeTripleBarrierLabel,
  evaluateMetaLabelGate,
  runMonteCarloStressTest,
} from "./quantValidation";
import { computePortfolioRiskSnapshot, evaluateTradingPsychology } from "./riskPortfolioV2";
import {
  computeRelativeStrengthRanking,
  runIndependentStrategyBacktest,
  STRATEGY_REGISTRY_V2,
} from "./strategiesV2";
import type { AatClosedTradeRecord } from "./types";
import { createInitialAccount } from "./riskAndLedger";

function makeSyntheticBars(count: number, startPrice = 50000, drift = 0.001, seedOffset = 0): OhlcBar[] {
  const bars: OhlcBar[] = [];
  const startTime = Math.floor(Date.UTC(2026, 0, 1) / 1000);
  let price = startPrice;
  for (let i = 0; i < count; i++) {
    const wave = Math.sin((i + seedOffset) * 0.45) * 0.012 + Math.cos((i + seedOffset) * 0.17) * 0.006;
    const open = price;
    const close = open * (1 + drift + wave * 0.25);
    const high = Math.max(open, close) * 1.007;
    const low = Math.min(open, close) * 0.993;
    const volume = 100 + Math.abs(Math.sin(i * 0.3)) * 80;
    const t = startTime + i * 3600;
    bars.push({
      time: t,
      closeTime: (t + 3600) * 1000,
      open,
      high,
      low,
      close,
      volume,
    });
    price = close;
  }
  return bars;
}

test("detectCausalMarketStructure enforces pivot confirmation lag (mutating last pivotLen bars does not alter confirmed earlier swings)", () => {
  const baseBars = makeSyntheticBars(90, 50000, 0.0008);
  const mutatedBars = baseBars.map((b, i) =>
    i >= baseBars.length - 3 ? { ...b, high: b.high * 1.5, low: b.low * 0.5, close: b.close * 1.2 } : { ...b }
  );

  const s1 = detectCausalMarketStructure("BTCUSDT", baseBars, 3);
  const s2 = detectCausalMarketStructure("BTCUSDT", mutatedBars, 3);

  assert.equal(s1.lastSwingHigh, s2.lastSwingHigh);
  assert.equal(s1.lastSwingLow, s2.lastSwingLow);
  assert.equal(s1.prevSwingHigh, s2.prevSwingHigh);
  assert.equal(s1.prevSwingLow, s2.prevSwingLow);
  assert.equal(s1.patternLabel, s2.patternLabel);
});

test("buildAdvancedMarketContext keeps OHLCV volume profile ordered (val <= poc <= vah) and labels approximation honestly", () => {
  const bars = makeSyntheticBars(140, 60000, 0.0012);
  const ctx = buildAdvancedMarketContext({ symbol: "BTCUSDT", bars1h: bars });

  assert.ok(ctx.volume.valPriceApprox <= ctx.volume.pocPriceApprox);
  assert.ok(ctx.volume.pocPriceApprox <= ctx.volume.vahPriceApprox);
  assert.match(ctx.volume.volumeProfileNote, /approximation/i);
  assert.ok(ctx.mtf.alignmentScore >= -1 && ctx.mtf.alignmentScore <= 1);
  assert.ok(ctx.regimeRiskFactor >= 0.35 && ctx.regimeRiskFactor <= 1.0);
});

test("computeTripleBarrierLabel resolves adverse-first when both barriers touch in the same bar and deducts costs", () => {
  const bars = makeSyntheticBars(20, 100, 0);
  bars[5] = { ...bars[5], high: 120, low: 80, close: 100 }; // touches both +2% TP and -2% SL
  const res = computeTripleBarrierLabel({
    bars,
    originIdx: 4,
    upperPct: 0.02,
    lowerPct: 0.02,
    maxBars: 5,
    roundTripCostFrac: 0.003,
  });
  assert.ok(res !== null);
  assert.equal(res!.barrierHit, "STOP");
  assert.equal(res!.label, -1);
  assert.ok(Math.abs(res!.netReturnFrac - -0.023) < 1e-9);
});

test("computePsi is ~0 for identical distributions and >0.25 for shifted distributions", () => {
  const ref = Array.from({ length: 60 }, (_, i) => Math.sin(i * 0.2) * 0.01);
  const same = ref.slice(0, 30);
  const shifted = Array.from({ length: 30 }, (_, i) => 0.04 + Math.sin(i * 0.2) * 0.005);

  const psiSame = computePsi(ref, same, 8);
  const psiShifted = computePsi(ref, shifted, 8);

  assert.ok(psiSame < 0.08, `Expected low PSI for same dist, got ${psiSame}`);
  assert.ok(psiShifted > 0.25, `Expected high PSI for shifted dist, got ${psiShifted}`);
});

test("computeCalibrationReport & evaluateMetaLabelGate guard thin edges and severe drift", () => {
  const small = computeCalibrationReport([{ confidence: 0.6, correct: true, brier: 0.2 }]);
  assert.equal(small.status, "INSUFFICIENT_DATA");

  const pairs = Array.from({ length: 20 }, (_, i) => ({
    confidence: 0.72,
    correct: i % 5 !== 0, // 80% accurate
    brier: 0.16,
  }));
  const calib = computeCalibrationReport(pairs);
  assert.ok(calib.ece !== null && calib.ece < 0.12);

  const thin = evaluateMetaLabelGate({
    primaryConfidence: 0.65,
    expectedReturnFrac: 0.001,
    roundTripCostFrac: 0.003,
    regimeRiskFactor: 0.9,
    mtfConflicting: false,
    driftPsi: 0.05,
    calibrationEce: calib.ece,
  });
  assert.equal(thin.decision, "REJECT");

  const drifted = evaluateMetaLabelGate({
    primaryConfidence: 0.85,
    expectedReturnFrac: 0.025,
    roundTripCostFrac: 0.003,
    regimeRiskFactor: 1.0,
    mtfConflicting: false,
    driftPsi: 0.42,
    calibrationEce: calib.ece,
  });
  assert.equal(drifted.decision, "REJECT");
});

test("runMonteCarloStressTest reports insufficient sample honestly (<12) and finite stats (>=12)", () => {
  const few = runMonteCarloStressTest([1, -0.5, 2, -1]);
  assert.equal(few.runs, 0);
  assert.match(few.note, /Insufficient/i);

  const enough = runMonteCarloStressTest([1.2, -0.8, 1.5, 0.9, -1.1, 2.0, -0.6, 0.7, 1.1, -0.9, 1.4, -0.4, 0.8, 1.0], 150, 42);
  assert.equal(enough.runs, 150);
  assert.ok(Number.isFinite(enough.medianReturnPct));
  assert.ok(Number.isFinite(enough.p95MaxDrawdownPct));
  assert.ok(enough.deflatedSharpeApprox !== null);
});

test("computePortfolioRiskSnapshot computes heat, symmetric correlations, risk parity weights summing to 1.0, and loss-streak defense", () => {
  const { account } = createInitialAccount(10_000, "2026-01-01T00:00:00.000Z");
  const btcBars = makeSyntheticBars(60, 50000, 0.001, 0);
  const ethBars = makeSyntheticBars(60, 3000, 0.0012, 0.3);
  const solBars = makeSyntheticBars(60, 150, 0.0015, 0.8);

  const closedLosses: AatClosedTradeRecord[] = [1, 2, 3, 4].map((i) => ({
    id: `t-${i}`,
    symbol: "BTCUSDT",
    strategyId: "MOMENTUM",
    modelVersion: "model_0001",
    entryPrice: 50000,
    exitPrice: 49500,
    quantity: 0.01,
    grossPnlUsd: -5,
    feesUsd: 1,
    slippageUsd: 0.5,
    netPnlUsd: -6.5,
    returnPct: -1.3,
    openedAtUtc: "2026-01-01T00:00:00.000Z",
    closedAtUtc: "2026-01-01T01:00:00.000Z",
    regimeAtEntry: "SIDEWAYS_RANGE",
    exitReason: "SL",
    rewardScore: -0.3,
  }));

  const psych = evaluateTradingPsychology(closedLosses);
  assert.equal(psych.cooldownActive, true);
  assert.equal(psych.riskScaleMultiplier, 0.5);

  const risk = computePortfolioRiskSnapshot({
    account,
    positions: [],
    closedTrades: closedLosses,
    equityCurve: Array.from({ length: 20 }, (_, i) => ({ equityUsd: 10000 + (i % 3 === 0 ? -50 : 40) })),
    seriesBarsBySymbol: { BTCUSDT: btcBars, ETHUSDT: ethBars, SOLUSDT: solBars },
    heatLimitPct: 1.5,
  });

  assert.equal(risk.correlationMatrix.BTCUSDT.ETHUSDT, risk.correlationMatrix.ETHUSDT.BTCUSDT);
  const weightSum = Object.values(risk.riskParityWeights).reduce((s, w) => s + w, 0);
  assert.ok(Math.abs(weightSum - 1) < 0.02, `Risk parity weights should sum to ~1, got ${weightSum}`);
  assert.ok(risk.var95Pct !== null && risk.cvar95Pct !== null);
});

test("8-Agent Desk CRO exercises final veto authority when portfolio heat or severe drift blocks a BUY", () => {
  const bars = makeSyntheticBars(100, 50000, 0.002);
  const ctx = buildAdvancedMarketContext({ symbol: "BTCUSDT", bars1h: bars });
  const { account } = createInitialAccount(10_000, "2026-01-01T00:00:00.000Z");
  const risk = computePortfolioRiskSnapshot({
    account,
    positions: [],
    closedTrades: [],
    equityCurve: [{ equityUsd: 10000 }],
    seriesBarsBySymbol: { BTCUSDT: bars },
    heatLimitPct: 1.5,
  });

  const evalRes = runTradingDeskCouncil({
    cycleId: "cyc-1",
    symbol: "BTCUSDT",
    proposedAction: "BUY",
    context: ctx,
    selectedStrategyId: "MOMENTUM",
    strategyCompatible: true,
    ensembleScore: 0.45,
    ensembleConf: 0.72,
    expectedReturnFrac: 0.02,
    roundTripCostFrac: 0.003,
    spreadBps: 2,
    estimatedImpactBps: 3,
    metaLabel: { decision: "REJECT", probability: 0.3, reason: "Severe drift." },
    calibration: { sampleSize: 0, brierScore: null, ece: null, bins: [], status: "INSUFFICIENT_DATA" },
    driftPsi: 0.45,
    portfolioRisk: risk,
    dataStale: false,
    killSwitchActive: false,
    dailyDdBreached: false,
    closedTradesCount: 5,
    nowUtc: "2026-01-05T00:00:00.000Z",
  });

  assert.equal(evalRes.agents.length, 8);
  assert.equal(evalRes.croVetoed, true);
  assert.equal(evalRes.finalAction, "NO_TRADE");
  assert.match(evalRes.croVetoReason ?? "", /drift/i);

  const entry = createPreTradeJournalEntry({
    orderId: "ord-1",
    symbol: "BTCUSDT",
    strategyId: "MOMENTUM",
    openedAtUtc: "2026-01-05T00:00:00.000Z",
    entryPrice: 50000,
    stopLossPrice: 49000,
    takeProfitPrice: 52000,
    regimeAtEntry: "TRENDING_BULL",
    deskEval: evalRes,
    preTradeThesis: "Breakout confirmation test",
  });
  const classified = classifyPostTradeMistake(entry, {
    id: "trd-1",
    symbol: "BTCUSDT",
    strategyId: "MOMENTUM",
    modelVersion: "model_0001",
    entryPrice: 50000,
    exitPrice: 49000,
    quantity: 0.01,
    grossPnlUsd: -10,
    feesUsd: 1,
    slippageUsd: 0.5,
    netPnlUsd: -11.5,
    returnPct: -2.3,
    openedAtUtc: "2026-01-05T00:00:00.000Z",
    closedAtUtc: "2026-01-05T04:00:00.000Z",
    regimeAtEntry: "TRENDING_BULL",
    exitReason: "SL",
    rewardScore: -0.5,
  });
  assert.equal(classified.mistakeClass, "HIGH_DRIFT");
});

test("Strategy registry v2 has 8 entries, RS ranking orders cleanly, and independent backtester runs causally", () => {
  assert.equal(STRATEGY_REGISTRY_V2.length, 8);
  const btc = makeSyntheticBars(120, 50000, 0.001, 0);
  const eth = makeSyntheticBars(120, 3000, 0.003, 0.5);
  const ranks = computeRelativeStrengthRanking({ BTCUSDT: btc, ETHUSDT: eth });
  assert.equal(ranks.length, 2);
  assert.equal(ranks[0].rank, 1);
  assert.ok(ranks[0].riskAdjustedScore >= ranks[1].riskAdjustedScore);

  const bt = runIndependentStrategyBacktest({
    strategyId: "MOMENTUM",
    bars: eth,
    feeBps: 10,
    slippageBps: 5,
  });
  assert.equal(bt.strategyId, "MOMENTUM");
  assert.ok(Number.isFinite(bt.netReturnPct));
  assert.ok(bt.maxDrawdownPct >= 0);
});
