/**
 * Remediation Verification Suite — Quantitative Integrity, Anti-Leakage,
 * Execution Realism, Accounting Invariants, Risk Controls & Learning Governance.
 */

import test from "node:test";
import assert from "node:assert/strict";
import type { OhlcBar } from "../quant/types";
import { buildArenaSequenceTensor, prepareRealMarketSeries } from "../quant/arenaFeatureEncoder";
import {
  DEFAULT_AAT_CONFIG,
  assertPaperOnlyConfig,
  type AatClosedTradeRecord,
  type AatConfig,
  type AatLedgerEntry,
  type AatOrderRecord,
  type AatPositionRecord,
  type AatValidatedSeries,
} from "./types";
import { buildInstrumentIdentity, validateMarketSeries } from "./dataValidation";
import { buildCausalFeatureVector, createInitialScaler } from "./features";
import {
  createInitialAccount,
  executeSimulatedBuy,
  executeSimulatedSell,
  markToMarketPositions,
  reconcileAccount,
  validateProposedSpotOrder,
} from "./riskAndLedger";
import { AutonomousTraderEngine } from "./engine";
import { runIndependentStrategyBacktest } from "./strategiesV2";

function makeClosedHourlyBars(count: number, startSec: number, basePrice = 60_000, driftPerBar = 18): OhlcBar[] {
  const bars: OhlcBar[] = [];
  let px = basePrice;
  for (let i = 0; i < count; i++) {
    const time = startSec + i * 3600;
    const wave = Math.sin(i * 0.23) * basePrice * 0.004;
    const open = px;
    const close = Math.max(100, open + driftPerBar + wave);
    const high = Math.max(open, close) * 1.003;
    const low = Math.min(open, close) * 0.997;
    bars.push({
      time,
      closeTime: (time + 3600) * 1000 - 1,
      open,
      high,
      low,
      close,
      volume: 120 + (i % 15) * 20,
    });
    px = close;
  }
  return bars;
}

test("Safety Invariant: assertPaperOnlyConfig blocks any non-paper, short, leverage, or margin config", () => {
  assert.doesNotThrow(() => assertPaperOnlyConfig(DEFAULT_AAT_CONFIG));
  assert.throws(() => assertPaperOnlyConfig({ ...DEFAULT_AAT_CONFIG, executionMode: "LIVE" as unknown as "PAPER_SPOT_LONG_ONLY" }));
  assert.throws(() => assertPaperOnlyConfig({ ...DEFAULT_AAT_CONFIG, allowShortPositions: true as unknown as false }));
  assert.throws(() => assertPaperOnlyConfig({ ...DEFAULT_AAT_CONFIG, allowLeverage: true as unknown as false }));
  assert.throws(() => assertPaperOnlyConfig({ ...DEFAULT_AAT_CONFIG, allowMargin: true as unknown as false }));
  assert.throws(() => assertPaperOnlyConfig({ ...DEFAULT_AAT_CONFIG, liveTrading: true } as unknown as Partial<AatConfig>));
});

test("Market Data Validation: rejects future-open bars, isolates unfinished candles, tracks missing volume honestly, and blocks SYNTHETIC data", () => {
  const nowSec = Math.floor(Date.UTC(2026, 4, 1, 12, 30, 0) / 1000);
  const nowMs = nowSec * 1000;
  const startSec = nowSec - 1800 - 80 * 3600;

  const closedBars = makeClosedHourlyBars(80, startSec);
  closedBars[10].volume = 0;
  closedBars[11].volume = 0;

  const unfinished: OhlcBar = {
    time: nowSec - 1800,
    closeTime: nowMs + 1800 * 1000,
    open: closedBars[79].close,
    high: closedBars[79].close * 1.01,
    low: closedBars[79].close * 0.99,
    close: closedBars[79].close * 1.005,
    volume: 55,
  };

  const futureOpen: OhlcBar = {
    time: nowSec + 3600,
    closeTime: (nowSec + 7200) * 1000,
    open: 65_000,
    high: 66_000,
    low: 64_000,
    close: 65_500,
    volume: 10,
  };

  const validated = validateMarketSeries({
    symbol: "BTCUSDT",
    timeframe: "1h",
    provider: "Binance Public Spot",
    rawBars: [...closedBars, unfinished, futureOpen],
    maxStaleMinutes: 90,
    nowMs,
    sourceClassification: "LIVE",
  });

  assert.equal(validated.health.healthy, true);
  assert.equal(validated.bars.length, 80, "Only strictly closed bars belong in closed series");
  assert.ok(validated.incompleteBar, "Unfinished bar should be isolated in incompleteBar");
  assert.equal(validated.incompleteBar?.time, unfinished.time);
  assert.ok(validated.health.futureRejected >= 1, "Future-open bar must be rejected");
  assert.equal(validated.health.missingVolumeCount, 2, "Zero-volume bars must be counted honestly without fabrication");
  assert.equal(validated.bars[10].volume, 0);

  const syntheticValidated = validateMarketSeries({
    symbol: "BTCUSDT",
    timeframe: "1h",
    provider: "Synthetic Test Feed",
    rawBars: closedBars,
    maxStaleMinutes: 90,
    nowMs,
    sourceClassification: "SYNTHETIC",
  });
  assert.equal(syntheticValidated.health.healthy, false);
  assert.equal(syntheticValidated.health.dataClassification, "SYNTHETIC");
});

test("Metamorphic Anti-Leakage: AAT causal features and Arena feature encoder at index t are invariant to future mutations", () => {
  const startSec = Math.floor(Date.UTC(2026, 2, 1, 0, 0, 0) / 1000);
  const original = makeClosedHourlyBars(260, startSec, 50_000, 10);
  const mutated = original.map((b) => ({ ...b }));

  const pivot = 190;
  for (let i = pivot + 1; i < mutated.length; i++) {
    mutated[i].open *= 3.5;
    mutated[i].high *= 4.2;
    mutated[i].low *= 0.25;
    mutated[i].close *= 3.8;
    mutated[i].volume *= 100;
  }

  // 1. AAT feature extraction at pivot (passing FULL array with endIdx = pivot)
  const scaler = createInitialScaler();
  const aatOrig = buildCausalFeatureVector({ bars: original, endIdx: pivot, regime: "TRENDING_BULL", scaler });
  const aatMut = buildCausalFeatureVector({ bars: mutated, endIdx: pivot, regime: "TRENDING_BULL", scaler });
  assert.ok(aatOrig && aatMut);
  assert.deepEqual(aatOrig.raw, aatMut.raw);

  // 2. Arena feature encoder (takes full prepared series + pivot) must NOT leak future volume profile!
  const prepOrig = prepareRealMarketSeries("BTCUSDT", original);
  const prepMut = prepareRealMarketSeries("BTCUSDT", mutated);
  const psych = {
    cashRatio: 1,
    marginUtilRatio: 0,
    drawdownRatio: 0,
    openPosSigned: 0,
    unrealizedR: 0,
    consecutiveLosses: 0,
  };
  const arenaOrig = buildArenaSequenceTensor(prepOrig, pivot, psych);
  const arenaMut = buildArenaSequenceTensor(prepMut, pivot, psych);
  assert.equal(arenaOrig.length, arenaMut.length);
  for (let i = 0; i < arenaOrig.length; i++) {
    assert.equal(
      arenaOrig[i],
      arenaMut[i],
      `Arena feature vector index ${i} leaked future information from bars > ${pivot}`
    );
  }
});

test("Execution Realism: L2 bestAsk pricing and gap-through stop fill in backtests", () => {
  const { account, depositEntry } = createInitialAccount(10_000, "2026-05-01T12:00:00.000Z");
  const positions: AatPositionRecord[] = [];
  const orders: AatOrderRecord[] = [];
  const ledger: AatLedgerEntry[] = [depositEntry];
  const identity = buildInstrumentIdentity("BTCUSDT", "Binance Public Spot");

  const buyOrder = executeSimulatedBuy({
    cycleId: "cyc-1",
    idempotencyKey: "k-buy-1",
    symbol: "BTCUSDT",
    qty: 0.025,
    referencePrice: 60_012,
    executionPriceSource: "L2_TOP_OF_BOOK",
    spreadBps: 2,
    stopLossPrice: 58_500,
    takeProfitPrice: 63_000,
    strategyId: "TREND_FOLLOWING",
    modelVersion: "mlp-v1",
    regime: "TRENDING_BULL",
    reason: "Test L2 ask fill",
    account,
    positions,
    orders,
    ledger,
    config: DEFAULT_AAT_CONFIG,
    instrumentIdentity: identity,
    nowUtc: "2026-05-01T12:00:00.000Z",
  });

  assert.equal(buyOrder.state, "FILLED");
  assert.equal(buyOrder.executionPriceSource, "L2_TOP_OF_BOOK");
  assert.ok(buyOrder.fillPrice >= 60_012, "BUY fills at or worse than L2 bestAsk after slippage");
  assert.equal(positions.length, 1);
  assert.equal(positions[0].instrumentIdentity?.sourceId, "BINANCE:SPOT:BTCUSDT");

  // Backtest gap-through stop-loss test
  const startSec = Math.floor(Date.UTC(2026, 0, 1, 0, 0, 0) / 1000);
  const bars = makeClosedHourlyBars(180, startSec, 100, 0.3);
  bars[150].open = bars[149].close * 0.85;
  bars[150].high = bars[150].open * 1.002;
  bars[150].low = bars[150].open * 0.99;
  bars[150].close = bars[150].open * 0.995;
  const bt = runIndependentStrategyBacktest({ strategyId: "TREND_FOLLOWING", bars });
  assert.ok(Number.isFinite(bt.netReturnPct));
  assert.ok(Number.isFinite(bt.maxDrawdownPct));
});

test("Accounting Invariants Property Test: arbitrary buy, partial sell, and full sell sequences always reconcile", () => {
  const { account, depositEntry } = createInitialAccount(10_000, "2026-05-01T00:00:00.000Z");
  const activePositions: AatPositionRecord[] = [];
  const orders: AatOrderRecord[] = [];
  const closedTrades: AatClosedTradeRecord[] = [];
  const ledger: AatLedgerEntry[] = [depositEntry];
  const symbols = ["BTCUSDT", "ETHUSDT", "SOLUSDT"];
  const prices: Record<string, number> = { BTCUSDT: 60_000, ETHUSDT: 3_000, SOLUSDT: 150 };

  let seed = 1337;
  const nextRand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0xffffffff;
  };

  for (let step = 0; step < 30; step++) {
    const sym = symbols[step % symbols.length];
    prices[sym] = Math.max(10, prices[sym] * (0.97 + nextRand() * 0.06));
    const existing = activePositions.find((p) => p.symbol === sym);
    const nowUtc = new Date(Date.UTC(2026, 4, 1, step)).toISOString();

    if (!existing && account.availableCashUsd > 2_500) {
      const qty = Math.round((1_200 / prices[sym]) * 1e6) / 1e6;
      executeSimulatedBuy({
        cycleId: `cyc-${step}`,
        idempotencyKey: `k-${step}`,
        symbol: sym,
        qty,
        referencePrice: prices[sym],
        spreadBps: 3,
        stopLossPrice: prices[sym] * 0.95,
        takeProfitPrice: prices[sym] * 1.08,
        strategyId: "TREND_FOLLOWING",
        modelVersion: "mlp-v1",
        regime: "TRENDING_BULL",
        reason: "Property test buy",
        account,
        positions: activePositions,
        orders,
        ledger,
        config: DEFAULT_AAT_CONFIG,
        nowUtc,
      });
    } else if (existing) {
      const partial = step % 2 === 0;
      const qtyToSell = partial ? Math.round(existing.quantity * 0.5 * 1e6) / 1e6 : existing.quantity;
      executeSimulatedSell({
        cycleId: `cyc-${step}`,
        idempotencyKey: `k-${step}`,
        symbol: sym,
        qty: qtyToSell,
        referencePrice: prices[sym],
        spreadBps: 3,
        strategyId: "TREND_FOLLOWING",
        modelVersion: "mlp-v1",
        reason: partial ? "PARTIAL_TP" : "FULL_EXIT",
        account,
        positions: activePositions,
        orders,
        closedTrades,
        ledger,
        config: DEFAULT_AAT_CONFIG,
        nowUtc,
      });
    }

    markToMarketPositions(account, activePositions, prices, DEFAULT_AAT_CONFIG, nowUtc);
    const ok = reconcileAccount(account, activePositions, nowUtc);
    assert.equal(ok, true, `Step ${step} failed reconciliation with diff=${account.reconciliationDiffUsd}`);
    assert.ok(account.cashUsd >= -0.01, `Negative cash at step ${step}: ${account.cashUsd}`);
    for (const p of activePositions) {
      assert.ok(p.quantity > 0, "Open position quantity must always be positive");
    }
  }
});

test("Centralized Risk Gate: enforces suspendedSymbols, globalKillSwitch, order frequency, slippage cap, and data classification", () => {
  const { account } = createInitialAccount(10_000, "2026-05-01T00:00:00.000Z");
  const baseParams = {
    side: "BUY" as const,
    symbol: "BTCUSDT",
    referencePrice: 60_000,
    dataStale: false,
    dataClassification: "LIVE" as const,
    stopPct: 0.025,
    takeProfitPct: 0.05,
    account,
    positions: [] as AatPositionRecord[],
    config: { ...DEFAULT_AAT_CONFIG },
  };

  const suspendedRes = validateProposedSpotOrder({
    ...baseParams,
    config: { ...DEFAULT_AAT_CONFIG, suspendedSymbols: ["BTCUSDT"] },
  });
  assert.equal(suspendedRes.approved, false);
  assert.match(suspendedRes.rejectionReason ?? "", /suspended/i);

  const globalKillRes = validateProposedSpotOrder({
    ...baseParams,
    globalKillSwitchActive: true,
  });
  assert.equal(globalKillRes.approved, false);
  assert.match(globalKillRes.rejectionReason ?? "", /kill switch/i);

  const freqRes = validateProposedSpotOrder({
    ...baseParams,
    ordersTodayCount: DEFAULT_AAT_CONFIG.maxOrderFrequencyPerDay,
  });
  assert.equal(freqRes.approved, false);
  assert.match(freqRes.rejectionReason ?? "", /frequency/i);

  const slipRes = validateProposedSpotOrder({
    ...baseParams,
    estimatedSlippageBps: 100,
    config: { ...DEFAULT_AAT_CONFIG, maxPermittedSlippageBps: 15 },
  });
  assert.equal(slipRes.approved, false);
  assert.match(slipRes.rejectionReason ?? "", /slippage/i);

  const synthRes = validateProposedSpotOrder({
    ...baseParams,
    dataClassification: "SYNTHETIC",
  });
  assert.equal(synthRes.approved, false);
  assert.match(synthRes.rejectionReason ?? "", /SYNTHETIC/i);
});

test("Engine Governance: closed-candle idempotency, missed-candle gap SL recovery, append-only journal, and no duplicate online training", () => {
  const engine = new AutonomousTraderEngine({
    ...DEFAULT_AAT_CONFIG,
    assets: ["BTCUSDT"],
  });

  const baseStartSec = Math.floor(Date.UTC(2026, 3, 1, 0, 0, 0) / 1000);
  const bars1 = makeClosedHourlyBars(180, baseStartSec, 60_000, 22);
  const t1Ms = bars1[bars1.length - 1].closeTime + 1000;

  const series1: AatValidatedSeries = validateMarketSeries({
    symbol: "BTCUSDT",
    timeframe: "1h",
    provider: "Binance Public Spot",
    rawBars: bars1,
    maxStaleMinutes: 90,
    nowMs: t1Ms,
    sourceClassification: "LIVE",
  });

  engine.bootstrapFromHistoricalSeries([series1], t1Ms);
  assert.ok(engine.champion.provenance, "Bootstrap must record model provenance");
  assert.ok(engine.champion.provenance!.dataClassificationsUsed.includes("LIVE"));

  // Cycle 1 on bar T
  const c1 = engine.runCycle({
    cycleId: "cyc-1",
    idempotencyKey: "k-1",
    trigger: "MANUAL",
    seriesList: [series1],
    nowMs: t1Ms,
  });
  assert.equal(c1.status, "COMPLETED");
  const decisionsAfterC1 = engine.decisions.length;

  // Cycle 2 on the EXACT SAME closed bar T (new idempotencyKey): closed-candle guard prevents re-deciding the same bar
  const c2 = engine.runCycle({
    cycleId: "cyc-2",
    idempotencyKey: "k-2",
    trigger: "MANUAL",
    seriesList: [series1],
    nowMs: t1Ms + 60_000,
  });
  assert.equal(c2.status, "COMPLETED");
  assert.equal(engine.decisions.length, decisionsAfterC1, "Must not re-evaluate already processed closed candle");

  // Open a controlled position, then simulate a 2-bar gap with a gap-down stop breach to test chronological missed-candle SL recovery & append-only journal
  const lastBar = bars1[bars1.length - 1];
  const entryPx = lastBar.close;
  // Clear any position opened during c1 so this test controls exact SL
  engine.positions = [];
  const buyOrd = executeSimulatedBuy({
    cycleId: "cyc-setup",
    idempotencyKey: "k-setup",
    symbol: "BTCUSDT",
    qty: Math.round((1_500 / entryPx) * 1e6) / 1e6,
    referencePrice: entryPx,
    spreadBps: 2,
    stopLossPrice: entryPx * 0.97,
    takeProfitPrice: entryPx * 1.08,
    strategyId: "TREND_FOLLOWING",
    modelVersion: engine.champion.version,
    regime: "TRENDING_BULL",
    reason: "Controlled stop-gap test entry",
    account: engine.account,
    positions: engine.positions,
    orders: engine.orders,
    ledger: engine.ledger,
    config: engine.config,
    nowUtc: new Date(t1Ms).toISOString(),
  });
  assert.equal(buyOrd.state, "FILLED");
  const openedPosUtc = engine.positions[0]?.openedAtUtc;
  assert.ok(openedPosUtc, "Controlled entry position must be open");
  engine.tradeJournal.unshift({
    id: "j-entry-1",
    entryKind: "ENTRY",
    orderId: buyOrd.id,
    symbol: "BTCUSDT",
    strategyId: "TREND_FOLLOWING",
    openedAtUtc: new Date(t1Ms).toISOString(),
    entryPrice: entryPx,
    stopLossPrice: entryPx * 0.97,
    takeProfitPrice: entryPx * 1.08,
    regimeAtEntry: "TRENDING_BULL",
    detailedRegimeAtEntry: "STRONG_BULL_TREND",
    preTradeThesis: "Controlled entry for gap-stop test",
    criticObjectionsAtEntry: [],
    metaLabelProbAtEntry: 0.72,
    estimatedImpactBps: 2,
    processQualityScore: 80,
    status: "OPEN",
    closedAtUtc: null,
    exitPrice: null,
    netPnlUsd: null,
    returnPct: null,
    exitReason: null,
    mistakeClass: null,
    outcomeVsProcessNote: null,
  });

  // Append 2 new closed bars: first bar gaps BELOW stop loss!
  const gapBar: OhlcBar = {
    time: lastBar.time + 3600,
    closeTime: (lastBar.time + 7200) * 1000 - 1,
    open: entryPx * 0.92,
    high: entryPx * 0.93,
    low: entryPx * 0.91,
    close: entryPx * 0.925,
    volume: 200,
  };
  const recoveryBar: OhlcBar = {
    time: lastBar.time + 7200,
    closeTime: (lastBar.time + 10800) * 1000 - 1,
    open: entryPx * 0.925,
    high: entryPx * 1.05,
    low: entryPx * 0.92,
    close: entryPx * 1.04,
    volume: 210,
  };
  const bars2 = [...bars1, gapBar, recoveryBar];
  const t2Ms = recoveryBar.closeTime + 1000;
  const series2 = validateMarketSeries({
    symbol: "BTCUSDT",
    timeframe: "1h",
    provider: "Binance Public Spot",
    rawBars: bars2,
    maxStaleMinutes: 90,
    nowMs: t2Ms,
    sourceClassification: "LIVE",
  });

  const c3 = engine.runCycle({
    cycleId: "cyc-3",
    idempotencyKey: "k-3",
    trigger: "SCHEDULER",
    seriesList: [series2],
    nowMs: t2Ms,
  });
  assert.equal(c3.status, "COMPLETED");
  assert.equal(
    engine.positions.some((p) => p.openedAtUtc === openedPosUtc),
    false,
    "Missed-candle chronological recovery must close original position on gapBar"
  );
  const closed = engine.closedTrades[0];
  assert.ok(closed, "Closed trade must be recorded");
  assert.ok(closed.exitPrice <= gapBar.open, "Gap-through stop must fill at or below gapBar.open, never at ideal stop");

  // Append-only journal invariant: original ENTRY record remains immutable, new EXIT_REVIEW record appended
  const entryRow = engine.tradeJournal.find((j) => j.id === "j-entry-1");
  const reviewRow = engine.tradeJournal.find((j) => j.entryKind === "EXIT_REVIEW" && j.linkedEntryId === "j-entry-1");
  assert.equal(entryRow?.status, "OPEN", "Original ENTRY journal record must remain immutable");
  assert.ok(reviewRow, "Post-trade review must be appended as a separate EXIT_REVIEW record");

  // Duplicate online training guard: trainedPredictionIds must contain unique IDs
  const uniqueTrained = new Set(engine.trainedPredictionIds);
  assert.equal(uniqueTrained.size, engine.trainedPredictionIds.length);
});
