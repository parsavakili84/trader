import test from "node:test";
import assert from "node:assert/strict";
import { validateMarketSeries } from "./dataValidation";
import { buildCausalFeatureVector, createInitialScaler, updateScaler } from "./features";
import { detectAatMarketRegime } from "./intelligence";
import {
  AatMlpNetwork,
  AatOnlineLinearSgd,
  buildBanditContext,
  createInitialLinUcb,
  scoreLinUcbArms,
  updateLinUcbArm,
} from "./models";
import {
  createInitialAccount,
  executeSimulatedBuy,
  executeSimulatedSell,
  markToMarketPositions,
  reconcileAccount,
  validateProposedSpotOrder,
} from "./riskAndLedger";
import { AutonomousTraderEngine, sanitizeAatConfig } from "./engine";
import {
  AAT_FEATURE_DIM,
  DEFAULT_AAT_CONFIG,
  type AatClosedTradeRecord,
  type AatOrderRecord,
  type AatPositionRecord,
} from "./types";
import type { OhlcBar } from "../quant/types";

function makeBars(count: number, startPrice: number, startSec = 1_736_000_000, drift = 0.0008): OhlcBar[] {
  const out: OhlcBar[] = [];
  let px = startPrice;
  for (let i = 0; i < count; i++) {
    const wave = Math.sin(i * 0.25) * 0.006 + Math.cos(i * 0.11) * 0.004;
    const open = px;
    const close = Math.max(0.01, open * (1 + drift + wave));
    const spread = Math.abs(close - open) + open * 0.003;
    const high = Math.max(open, close) + spread * 0.5;
    const low = Math.max(0.01, Math.min(open, close) - spread * 0.5);
    const time = startSec + i * 3600;
    out.push({
      time,
      closeTime: (time + 3600) * 1000 - 1,
      open,
      high,
      low,
      close,
      volume: 1000 + Math.abs(Math.sin(i * 0.4)) * 2500,
    });
    px = close;
  }
  return out;
}

test("validateMarketSeries filters duplicates, future bars, malformed OHLC, gaps, and detects staleness", () => {
  const nowMs = 1_736_360_000_000;
  const startSec = Math.floor(nowMs / 1000) - 80 * 3600;
  const clean = makeBars(80, 90000, startSec);

  const dirty: OhlcBar[] = [
    ...clean,
    { ...clean[10] }, // duplicate
    { time: Math.floor(nowMs / 1000) + 7200, closeTime: nowMs + 10_800_000, open: 90000, high: 90100, low: 89900, close: 90050, volume: 500 }, // future
    { time: clean[20].time + 1800, closeTime: (clean[20].time + 5400) * 1000, open: 100, high: 90, low: 95, close: 98, volume: 100 }, // corrupted high < open
  ];
  // Remove 2 bars to create gap
  dirty.splice(30, 2);

  const res = validateMarketSeries({
    symbol: "BTCUSDT",
    timeframe: "1h",
    provider: "binance-vision",
    rawBars: dirty,
    nowMs,
    maxStaleMinutes: 180,
    bid: 90000,
    ask: 90018,
  });

  assert.equal(res.health.duplicatesRemoved, 1);
  assert.equal(res.health.futureRejected, 1);
  assert.equal(res.health.malformedRejected, 1);
  assert.ok(res.health.missingIntervals >= 1);
  assert.equal(res.health.isStale, false);
  assert.equal(res.health.healthy, true);
  assert.ok(res.health.spreadBpsEstimate > 1.5 && res.health.spreadBpsEstimate < 2.5);

  // Stale series detection
  const stale = validateMarketSeries({
    symbol: "BTCUSDT",
    timeframe: "1h",
    provider: "binance-vision",
    rawBars: makeBars(60, 90000, startSec - 200 * 3600),
    nowMs,
    maxStaleMinutes: 180,
  });
  assert.equal(stale.health.isStale, true);
  assert.equal(stale.health.healthy, false);
});

test("buildCausalFeatureVector has strictly zero look-ahead leakage when future bars change", () => {
  const baseBars = makeBars(120, 3000);
  const mutatedBars = baseBars.map((b, idx) =>
    idx > 80 ? { ...b, open: b.open * 2.5, high: b.high * 2.8, low: b.low * 2.2, close: b.close * 2.5 } : b
  );
  const scaler = createInitialScaler();
  const r1 = detectAatMarketRegime("ETHUSDT", baseBars.slice(0, 81), baseBars[80].time * 1000);
  const f1 = buildCausalFeatureVector({ bars: baseBars, endIdx: 80, regime: r1.regime, scaler });
  const f2 = buildCausalFeatureVector({ bars: mutatedBars, endIdx: 80, regime: r1.regime, scaler });

  assert.ok(f1 && f2);
  assert.equal(f1.raw.length, AAT_FEATURE_DIM);
  for (let i = 0; i < AAT_FEATURE_DIM; i++) {
    assert.equal(f1.raw[i], f2.raw[i], `Feature ${i} leaked future bar data!`);
    assert.equal(f1.normalized[i], f2.normalized[i]);
  }
});

test("AatMlpNetwork trains with AdamW, produces valid 3-head outputs, and rejects tampered checkpoints", () => {
  const mlp = new AatMlpNetwork("model_t1", 42);
  const samples = Array.from({ length: 28 }, (_, i) => ({
    x: Array.from({ length: AAT_FEATURE_DIM }, (_, j) => Math.sin((i + 1) * (j + 1) * 0.13)),
    directionClass: (i % 3 === 0 ? 2 : i % 3 === 1 ? 0 : 1) as 0 | 1 | 2,
    forwardReturn: i % 3 === 0 ? 0.015 : i % 3 === 1 ? -0.014 : 0.0,
    forwardRisk: 0.012,
  }));

  const pred = mlp.predict(samples[0].x);
  const probSum = pred.directionProbs[0] + pred.directionProbs[1] + pred.directionProbs[2];
  assert.ok(Math.abs(probSum - 1) < 1e-3);
  assert.ok(pred.riskEstimate > 0);

  const tr = mlp.trainBatch(samples, { maxIterations: 5, batchSize: 16, lr: 0.008 });
  assert.ok(Number.isFinite(tr.lossBefore) && Number.isFinite(tr.lossAfter));
  assert.ok(tr.lossAfter < tr.lossBefore, `Expected loss to decrease: ${tr.lossBefore} -> ${tr.lossAfter}`);

  const cp = mlp.serialize();
  const okRestore = AatMlpNetwork.deserialize(cp);
  assert.equal(okRestore.recoveredFromFallback, false);
  const tampered = AatMlpNetwork.deserialize({ ...cp, checksum: "deadbeef" });
  assert.equal(tampered.recoveredFromFallback, true);
});

test("AatOnlineLinearSgd and LinUCB contextual bandit update deterministically", () => {
  const sgd = new AatOnlineLinearSgd("sgd_test");
  const x = Array.from({ length: AAT_FEATURE_DIM }, (_, i) => (i === 0 ? 1.5 : 0.2));
  const before = sgd.predict(x);
  for (let k = 0; k < 5; k++) {
    sgd.partialFit({ x, directionClass: 2, forwardReturn: 0.02, forwardRisk: 0.02 }, 0.05);
  }
  const after = sgd.predict(x);
  assert.ok(after.directionProbs[2] > before.directionProbs[2]);

  const bandit = createInitialLinUcb(0.35);
  const ctx = buildBanditContext("TRENDING_BULL", 0.8, 0.5, 0.6);
  updateLinUcbArm(bandit, "MOMENTUM", ctx, 1.5);
  const scores = scoreLinUcbArms(bandit, ctx);
  assert.ok(Number.isFinite(scores.MOMENTUM));
  assert.equal(bandit.arms.MOMENTUM.pulls, 1);
});

test("Risk manager enforces hard spot limits and immutable ledger reconciles exactly", () => {
  const cfg = sanitizeAatConfig({
    startingVirtualCapital: 10000,
    maxOpenPositions: 5,
    maxPositionAllocation: 0.15,
    minCashReserve: 0.20,
    maxRiskPerTrade: 0.005,
    tradingFeeBps: 10,
    slippageBps: 5,
  });
  const { account, depositEntry } = createInitialAccount(10000);
  const positions: AatPositionRecord[] = [];
  const orders: AatOrderRecord[] = [];
  const closedTrades: AatClosedTradeRecord[] = [];
  const ledger = [depositEntry];

  // Block short selling
  const shortAttempt = validateProposedSpotOrder({
    side: "SELL",
    symbol: "BTCUSDT",
    referencePrice: 90000,
    dataStale: false,
    stopPct: 0.02,
    takeProfitPct: 0.04,
    account,
    positions,
    config: cfg,
  });
  assert.equal(shortAttempt.approved, false);

  // Block stale prices
  const staleAttempt = validateProposedSpotOrder({
    side: "BUY",
    symbol: "BTCUSDT",
    referencePrice: 90000,
    dataStale: true,
    stopPct: 0.02,
    takeProfitPct: 0.04,
    account,
    positions,
    config: cfg,
  });
  assert.equal(staleAttempt.approved, false);

  // Valid BUY capped by max 15% allocation ($1500)
  const buyCheck = validateProposedSpotOrder({
    side: "BUY",
    symbol: "BTCUSDT",
    referencePrice: 90000,
    dataStale: false,
    stopPct: 0.02,
    takeProfitPct: 0.04,
    account,
    positions,
    config: cfg,
  });
  assert.equal(buyCheck.approved, true);
  assert.ok(buyCheck.approvedNotionalUsd <= 1500.01);

  const buyOrd = executeSimulatedBuy({
    cycleId: "c1",
    idempotencyKey: "k1",
    symbol: "BTCUSDT",
    referencePrice: 90000,
    spreadBps: 2,
    qty: buyCheck.approvedQty,
    stopLossPrice: buyCheck.stopLossPrice!,
    takeProfitPrice: buyCheck.takeProfitPrice!,
    strategyId: "MOMENTUM",
    modelVersion: "model_0001",
    regime: "TRENDING_BULL",
    reason: "Test buy",
    account,
    positions,
    orders,
    ledger,
    config: cfg,
  });
  assert.equal(buyOrd.state, "FILLED");
  assert.equal(positions.length, 1);

  // Duplicate position blocked
  const dup = validateProposedSpotOrder({
    side: "BUY",
    symbol: "BTCUSDT",
    referencePrice: 90000,
    dataStale: false,
    stopPct: 0.02,
    takeProfitPct: 0.04,
    account,
    positions,
    config: cfg,
  });
  assert.equal(dup.approved, false);

  // Mark-to-market & exit sell
  markToMarketPositions(account, positions, { BTCUSDT: 94000 }, cfg);
  assert.ok(account.unrealizedPnlUsd > 0);
  const sellRes = executeSimulatedSell({
    cycleId: "c2",
    idempotencyKey: "k2",
    symbol: "BTCUSDT",
    referencePrice: 94000,
    spreadBps: 2,
    qty: positions[0].quantity,
    strategyId: "MOMENTUM",
    modelVersion: "model_0001",
    reason: "Test exit",
    account,
    positions,
    orders,
    closedTrades,
    ledger,
    config: cfg,
  });
  assert.ok(sellRes);
  reconcileAccount(account, positions);
  assert.equal(account.reconciled, true);
  assert.ok(account.reconciliationDiffUsd <= 0.15);
  assert.ok(account.totalFeesUsd > 0 && account.totalSlippageUsd > 0);
});

test("AutonomousTraderEngine enforces delayed horizon resolution, idempotency, maturity gate, and persistence", () => {
  const engine = new AutonomousTraderEngine();
  const baseMs = Date.UTC(2026, 0, 10, 12, 0, 0);
  const startSec = Math.floor(baseMs / 1000) - 180 * 3600;
  const btcBars = makeBars(180, 92000, startSec, 0.0007);
  const ethBars = makeBars(180, 3200, startSec, 0.0005);

  const sBtc = validateMarketSeries({ symbol: "BTCUSDT", timeframe: "1h", provider: "binance-vision", rawBars: btcBars, nowMs: baseMs });
  const sEth = validateMarketSeries({ symbol: "ETHUSDT", timeframe: "1h", provider: "binance-vision", rawBars: ethBars, nowMs: baseMs });

  const boot = engine.bootstrapFromHistoricalSeries([sBtc, sEth], baseMs);
  assert.ok(boot.samplesTrained > 0);

  // Cycle 1 creates pending predictions for 1h/4h/24h
  const c1 = engine.runCycle({ cycleId: "c1", idempotencyKey: "idem-1", trigger: "MANUAL", seriesList: [sBtc, sEth], nowMs: baseMs });
  assert.equal(c1.status, "COMPLETED");
  assert.ok(c1.predictionsCreated >= 3);
  assert.equal(c1.predictionsResolved, 0, "Cannot resolve predictions immediately (anti-leakage)");

  // Replaying same idempotencyKey must NOT execute again
  const replay = engine.runCycle({ cycleId: "c1-dup", idempotencyKey: "idem-1", trigger: "SCHEDULER", seriesList: [sBtc, sEth], nowMs: baseMs + 60_000 });
  assert.equal(replay.status, "SKIPPED_IDEMPOTENT");

  // 2 hours later: 1h horizon resolves, 4h & 24h stay pending
  const laterMs = baseMs + 2 * 3600_000;
  const sBtc2 = validateMarketSeries({ symbol: "BTCUSDT", timeframe: "1h", provider: "binance-vision", rawBars: makeBars(182, 92000, startSec, 0.0012), nowMs: laterMs });
  const sEth2 = validateMarketSeries({ symbol: "ETHUSDT", timeframe: "1h", provider: "binance-vision", rawBars: makeBars(182, 3200, startSec, 0.0009), nowMs: laterMs });
  const c2 = engine.runCycle({ cycleId: "c2", idempotencyKey: "idem-2", trigger: "SCHEDULER", seriesList: [sBtc2, sEth2], nowMs: laterMs });
  assert.ok(c2.predictionsResolved >= 1, "Expected elapsed 1h prediction(s) to resolve");

  // Maturity gate must NEVER claim MATURE_RESEARCH_AGENT prematurely
  assert.notEqual(engine.maturityState, "MATURE_RESEARCH_AGENT");

  // Hardlock invariants cannot be bypassed via sanitizeAatConfig
  const tamperedCfg = sanitizeAatConfig({
    allowShortPositions: true as unknown as false,
    allowLeverage: true as unknown as false,
    allowRealOrders: true as unknown as false,
    liveTrading: true as unknown as false,
  }, DEFAULT_AAT_CONFIG);
  assert.equal(tamperedCfg.allowShortPositions, false);
  assert.equal(tamperedCfg.allowLeverage, false);
  assert.equal(tamperedCfg.allowRealOrders, false);
  assert.equal(tamperedCfg.liveTrading, false);

  // Persistence round-trip
  const snap = engine.exportSnapshot();
  const restored = new AutonomousTraderEngine();
  restored.hydrateSnapshot(snap);
  assert.equal(restored.champion.trainedSamples, engine.champion.trainedSamples);
  assert.equal(restored.predictions.length, engine.predictions.length);
  assert.equal(restored.account.reconciled, true);

  // Sanity check scaler helper export
  const sc = updateScaler(createInitialScaler(), new Array(AAT_FEATURE_DIM).fill(1));
  assert.equal(sc.count, 1);
});
