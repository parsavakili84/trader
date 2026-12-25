import test from "node:test";
import assert from "node:assert/strict";
import {
  ARENA_D_MODEL,
  ARENA_FEATURE_DIM,
  ARENA_NUM_ACTIONS,
  ARENA_SEQ_LEN,
  ArenaNeuralBrain,
  BRAIN_LAYOUT,
  PrioritizedReplayBuffer,
  type PerTransition,
} from "./arenaNeuralNet";
import {
  AAT_ARENA_AGENT_ID,
  DEFAULT_ARENA_GENOMES,
  FVG_ARENA_AGENT_ID,
  TradingArenaEngine,
  classifyCorrelationGroup,
  computeArenaReward,
  computeLiquidationPrice,
  computePositionCarryDeltaUsd,
  computeRollingPearsonCorr,
  decodeExecutionParams,
  effectiveExposureSign,
  sanitizeArenaConfig,
} from "./arenaEngine";
import { evaluatePureFvgStrategy, scanPureFvgZones } from "./fvgBotStrategy";
import { DEFAULT_ARENA_CONFIG } from "./arenaTypes";
import type { OhlcBar } from "./types";

function makeDeterministicSeq(seedOffset = 0): Float32Array {
  const arr = new Float32Array(ARENA_SEQ_LEN * ARENA_FEATURE_DIM);
  for (let i = 0; i < arr.length; i++) {
    arr[i] = Math.sin((i + 1 + seedOffset) * 0.17) * 0.6;
  }
  return arr;
}

function makeRealisticBars(count: number, startPrice: number, seedDrift = 0.0005): OhlcBar[] {
  const bars: OhlcBar[] = [];
  let price = startPrice;
  const startTimeSec = Math.floor(Date.UTC(2025, 0, 6, 8, 0, 0) / 1000); // Monday 08:00 UTC
  for (let i = 0; i < count; i++) {
    const wave = Math.sin(i * 0.23) * 0.0045 + Math.cos(i * 0.09) * 0.003;
    const ret = seedDrift + wave;
    const open = price;
    const close = Math.max(0.0001, open * (1 + ret));
    const spread = Math.abs(close - open) + open * 0.0022;
    const high = Math.max(open, close) + spread * 0.55;
    const low = Math.max(0.0001, Math.min(open, close) - spread * 0.55);
    const time = startTimeSec + i * 3600;
    bars.push({
      time,
      closeTime: (time + 3600) * 1000 - 1,
      open,
      high,
      low,
      close,
      volume: 1200 + Math.abs(Math.sin(i * 0.41)) * 3400,
    });
    price = close;
  }
  return bars;
}

function makeTransition(seed: number, reward: number, done = false): PerTransition {
  return {
    seq: Array.from(makeDeterministicSeq(seed)),
    hidden: new Array(ARENA_D_MODEL).fill(0).map((_, i) => Math.sin((i + seed) * 0.1) * 0.2),
    action: (seed % ARENA_NUM_ACTIONS) as PerTransition["action"],
    oldLogProb: -1.6,
    execParams: [0.45, 0.5, 0.35, 0.6],
    reward,
    nextSeq: Array.from(makeDeterministicSeq(seed + 1)),
    nextHidden: new Array(ARENA_D_MODEL).fill(0).map((_, i) => Math.cos((i + seed) * 0.1) * 0.2),
    done,
    ruinLabel: reward < -3 ? 1 : 0,
    priority: 1.0,
    tsMs: Date.now(),
  };
}

test("ArenaNeuralBrain forward pass respects dimensions, probability simplex, masking, and attention sum", () => {
  const brain = new ArenaNeuralBrain(42);
  const seq = makeDeterministicSeq(1);
  const mask = [true, true, false, true, false, false, false];

  const out = brain.decide({
    seqFlat: seq,
    validMask: mask,
    temperature: 1.0,
    stochastic: false,
    commitHidden: true,
  });

  assert.equal(out.actionProbs.length, ARENA_NUM_ACTIONS);
  assert.equal(out.q1.length, ARENA_NUM_ACTIONS);
  assert.equal(out.q2.length, ARENA_NUM_ACTIONS);
  assert.equal(out.qMin.length, ARENA_NUM_ACTIONS);
  assert.equal(out.temporalAttention.length, ARENA_SEQ_LEN);
  assert.equal(out.nextHidden.length, ARENA_D_MODEL);
  assert.equal(out.execParamsRaw.length, 4);

  const probSum = out.actionProbs.reduce((s, p) => s + p, 0);
  assert.ok(Math.abs(probSum - 1) < 1e-4, `Expected actionProbs sum ~1, got ${probSum}`);
  assert.equal(out.actionProbs[2], 0, "Masked action 2 must have 0 probability");
  assert.equal(out.actionProbs[4], 0, "Masked action 4 must have 0 probability");
  assert.equal(out.actionProbs[5], 0, "Masked action 5 must have 0 probability");
  assert.equal(out.actionProbs[6], 0, "Masked action 6 must have 0 probability");
  assert.equal(mask[out.chosenAction], true, "Chosen action must be allowed by validMask");

  const attnSum = out.temporalAttention.reduce((s, w) => s + w, 0);
  assert.ok(Math.abs(attnSum - 1) < 1e-3, `Expected attention sum ~1, got ${attnSum}`);
  assert.ok(out.ruinProb >= 0 && out.ruinProb <= 1, "ruinProb must be in [0,1]");
  for (const p of out.execParamsRaw) {
    assert.ok(Number.isFinite(p) && p >= 0 && p <= 1, `execParam out of range: ${p}`);
  }
});

test("ArenaNeuralBrain trainMicroBatch runs finite AdamW PPO updates and alters predictions", () => {
  const brain = new ArenaNeuralBrain(77);
  const seq = makeDeterministicSeq(3);
  const mask = [true, true, true, true, true, false, false];
  const before = brain.decide({ seqFlat: seq, validMask: mask, stochastic: false, commitHidden: false });

  const batch = Array.from({ length: 12 }, (_, idx) => ({
    transition: makeTransition(idx + 1, idx % 3 === 0 ? -4.2 : 1.8, idx === 11),
    isWeight: 1.0,
  }));

  const t0 = Date.now();
  const { metrics, updatedPriorities } = brain.trainMicroBatch(batch, {
    lr: 0.0025,
    entropyCoef: 0.02,
  });
  const elapsedMs = Date.now() - t0;

  assert.equal(updatedPriorities.length, batch.length);
  assert.ok(Number.isFinite(metrics.policyLoss), "policyLoss must be finite");
  assert.ok(Number.isFinite(metrics.criticLoss), "criticLoss must be finite");
  assert.ok(Number.isFinite(metrics.ruinLoss), "ruinLoss must be finite");
  assert.ok(Number.isFinite(metrics.gradNorm) && metrics.gradNorm > 0, "gradNorm must be positive and finite");
  assert.equal(metrics.stepsTotal, 1);
  assert.ok(elapsedMs < 2000, `Expected fast micro-batch update, took ${elapsedMs}ms`);

  const after = brain.decide({ seqFlat: seq, validMask: mask, stochastic: false, commitHidden: false });
  const delta = Math.abs(after.stateValue - before.stateValue) +
    after.actionProbs.reduce((s, p, i) => s + Math.abs(p - before.actionProbs[i]), 0);
  assert.ok(delta > 1e-6, "Parameters and outputs should update after trainMicroBatch");
});

test("ArenaNeuralBrain Int16 base64 serialize/deserialize round-trips and rejects tampered checksums", () => {
  const brain = new ArenaNeuralBrain(99);
  const seq = makeDeterministicSeq(5);
  const mask = [true, true, true, true, true, false, false];
  brain.decide({ seqFlat: seq, validMask: mask, commitHidden: true });

  const cp = brain.serialize();
  assert.equal(cp.paramCount, BRAIN_LAYOUT.totalParams);
  assert.ok(cp.weightsB64.length > 1000);

  const restored = ArenaNeuralBrain.deserialize(cp, 123);
  const origOut = brain.decide({ seqFlat: seq, validMask: mask, stochastic: false, commitHidden: false });
  const restOut = restored.decide({ seqFlat: seq, validMask: mask, stochastic: false, commitHidden: false });

  assert.ok(Math.abs(origOut.stateValue - restOut.stateValue) < 0.02, "Restored value estimate should match closely");
  assert.ok(Math.abs(origOut.ruinProb - restOut.ruinProb) < 0.02, "Restored ruinProb should match closely");

  // Tamper checksum
  const tampered = { ...cp, checksum: cp.checksum === "00000000" ? "11111111" : "00000000" };
  const fallback = ArenaNeuralBrain.deserialize(tampered, 555);
  const freshRef = new ArenaNeuralBrain(555);
  const fbOut = fallback.decide({ seqFlat: seq, validMask: mask, stochastic: false, commitHidden: false });
  const refOut = freshRef.decide({ seqFlat: seq, validMask: mask, stochastic: false, commitHidden: false });
  assert.ok(Math.abs(fbOut.stateValue - refOut.stateValue) < 1e-6, "Tampered checkpoint must fall back to clean seed brain");
});

test("ArenaNeuralBrain.spawnOffspring produces distinct valid child weights", () => {
  const pA = new ArenaNeuralBrain(101);
  const pB = new ArenaNeuralBrain(202);
  const child = ArenaNeuralBrain.spawnOffspring(pA, pB, 0.15, 0.06, 303);

  const seq = makeDeterministicSeq(9);
  const mask = [true, true, true, true, true, false, false];
  const oA = pA.decide({ seqFlat: seq, validMask: mask, commitHidden: false });
  const oB = pB.decide({ seqFlat: seq, validMask: mask, commitHidden: false });
  const oC = child.decide({ seqFlat: seq, validMask: mask, commitHidden: false });

  assert.ok(Number.isFinite(oC.stateValue));
  assert.ok(Math.abs(oC.stateValue - oA.stateValue) > 1e-5 || Math.abs(oC.ruinProb - oA.ruinProb) > 1e-5);
  assert.ok(Math.abs(oC.stateValue - oB.stateValue) > 1e-5 || Math.abs(oC.ruinProb - oB.ruinProb) > 1e-5);
});

test("computeLiquidationPrice and decodeExecutionParams enforce leverage safety and drawdown circuit breakers", () => {
  const long1x = computeLiquidationPrice("LONG", 3000, 1);
  const long5x = computeLiquidationPrice("LONG", 3000, 5);
  const short5x = computeLiquidationPrice("SHORT", 3000, 5);

  assert.equal(long1x, 0);
  assert.ok(long5x > 2350 && long5x < 2450, `Expected ~2415 long 5x liq, got ${long5x}`);
  assert.ok(short5x > 3550 && short5x < 3650, `Expected ~3585 short 5x liq, got ${short5x}`);

  const genome = DEFAULT_ARENA_GENOMES[0];
  const raw: [number, number, number, number] = [0.9, 0.9, 0.5, 0.5];
  const normal = decodeExecutionParams(raw, DEFAULT_ARENA_CONFIG, genome, "NORMAL", false);
  const half = decodeExecutionParams(raw, DEFAULT_ARENA_CONFIG, genome, "HALF_SIZE", false);
  const defensive = decodeExecutionParams(raw, DEFAULT_ARENA_CONFIG, genome, "DEFENSIVE", false);

  assert.ok(half.riskPct < normal.riskPct, "HALF_SIZE must reduce riskPct");
  assert.ok(defensive.riskPct < half.riskPct, "DEFENSIVE must further reduce riskPct");
  assert.equal(defensive.leverage, 1.0, "DEFENSIVE must clamp leverage to 1x");
});

test("computeArenaReward shapes human-like survival psychology", () => {
  const gain = computeArenaReward({
    pnlR: 2.0,
    maxAdverseR: 0.2,
    status: "CLOSED_TP",
    lossAversion: 1.75,
    drawdownPct: 2,
    isBankrupt: false,
    isTrailingWin: true,
  });
  const loss = computeArenaReward({
    pnlR: -2.0,
    maxAdverseR: 2.0,
    status: "CLOSED_SL",
    lossAversion: 1.75,
    drawdownPct: 2,
    isBankrupt: false,
    isTrailingWin: false,
  });
  const liquidated = computeArenaReward({
    pnlR: -2.0,
    maxAdverseR: 2.0,
    status: "LIQUIDATED",
    lossAversion: 1.75,
    drawdownPct: 18,
    isBankrupt: false,
    isTrailingWin: false,
  });
  const bankrupt = computeArenaReward({
    pnlR: -2.0,
    maxAdverseR: 2.0,
    status: "LIQUIDATED",
    lossAversion: 1.75,
    drawdownPct: 45,
    isBankrupt: true,
    isTrailingWin: false,
  });

  assert.ok(gain > 0);
  assert.ok(Math.abs(loss) > gain, "Loss aversion must penalize equal-R losses more than gains");
  assert.ok(liquidated < loss, "Liquidation must carry extra penalty");
  assert.equal(bankrupt, -10.0, "Bankruptcy must return -10.0");
});

test("sanitizeArenaConfig clamps untrusted bounds and filters invalid symbols", () => {
  const cfg = sanitizeArenaConfig({
    initialCapitalUsd: 99_999_999,
    maxLeverage: 50,
    bankruptcyFloorPct: 1,
    tickCooldownSec: 5,
    takerFeeBps: -10,
    slippageBps: 999,
    symbols: ["btcusdt", "BAD", "XAU/USD", "DROP TABLE;"],
  });
  assert.equal(cfg.initialCapitalUsd, 1_000_000);
  assert.equal(cfg.maxLeverage, 5);
  assert.equal(cfg.bankruptcyFloorPct, 15);
  assert.equal(cfg.tickCooldownSec, 120);
  assert.equal(cfg.takerFeeBps, 0);
  assert.equal(cfg.slippageBps, 20);
  assert.ok(cfg.symbols.includes("BTCUSDT"));
  assert.ok(cfg.symbols.includes("XAUUSD"));
  assert.ok(!cfg.symbols.includes("BAD"));
});

test("PrioritizedReplayBuffer pushes, samples, updates priorities, and compacts cleanly", () => {
  const buf = new PrioritizedReplayBuffer(32);
  for (let i = 0; i < 16; i++) {
    buf.push(makeTransition(i, i % 2 === 0 ? 1.0 : -1.5));
  }
  const sampled = buf.sample(6, 1234, 0.5);
  assert.equal(sampled.samples.length, 6);
  assert.equal(sampled.indices.length, 6);
  buf.updatePriorities(
    sampled.indices,
    sampled.indices.map((_, i) => i + 0.5)
  );
  const compact = buf.exportCompact(10);
  assert.equal(compact.length, 10);

  const buf2 = new PrioritizedReplayBuffer(32);
  buf2.importCompact(compact);
  const sampled2 = buf2.sample(4, 5678, 0.5);
  assert.equal(sampled2.samples.length, 4);
});

test("TradingArenaEngine runs live ticks, warm start, evolution, and persistence round-trip with zero NaN", () => {
  const engine = new TradingArenaEngine({
    initialCapitalUsd: 10000,
    maxLeverage: 3,
    takerFeeBps: 5,
    slippageBps: 3,
    symbols: ["BTCUSDT", "PAXGUSDT"],
  });

  const btcBars = makeRealisticBars(120, 92000, 0.0006);
  const paxgBars = makeRealisticBars(120, 2900, -0.0003);

  const warm = engine.warmStartFromRealHistory(
    [
      { symbol: "BTCUSDT", executionSymbol: "BTCUSDT", venueUsed: "binance", bars: btcBars.slice(0, 100) },
      { symbol: "PAXGUSDT", executionSymbol: "PAXGUSDT", venueUsed: "binance", bars: paxgBars.slice(0, 100) },
    ],
    20
  );
  assert.ok(warm.barsProcessed > 0);
  assert.ok(warm.transitionsLearned > 0);

  // Process sequential live ticks
  for (let end = 101; end <= 120; end++) {
    const res = engine.processLiveTick({
      feeds: [
        { symbol: "BTCUSDT", executionSymbol: "BTCUSDT", venueUsed: "binance", bars: btcBars.slice(0, end) },
        { symbol: "PAXGUSDT", executionSymbol: "PAXGUSDT", venueUsed: "binance", bars: paxgBars.slice(0, end) },
      ],
      skipped: [{ symbol: "EURUSD", reason: "MARKET_CLOSED_WEEKEND", checkedAtUtc: new Date().toISOString() }],
      stochastic: true,
    });
    assert.ok(Number.isFinite(res.durationMs));
  }

  const beforePayload = engine.toApiPayload({
    storageBackend: "local-fallback",
    storageNotice: null,
    isTickRunning: false,
  });
  assert.equal(beforePayload.agents.length, 6);
  for (const ag of beforePayload.agents) {
    assert.ok(Number.isFinite(ag.equityUsd) && ag.equityUsd >= 0);
    assert.ok(Number.isFinite(ag.fitnessScore));
    if (ag.lastInspection) {
      assert.ok(Number.isFinite(ag.lastInspection.ruinRiskPct));
    }
  }

  // Evolve generation
  const evo = engine.evolveGeneration("MANUAL_EVOLVE");
  assert.equal(evo.generation, 1);
  assert.equal(
    engine.toApiPayload({
      storageBackend: "local-fallback",
      storageNotice: null,
      isTickRunning: false,
    }).generation,
    2
  );

  // Persistence round-trip
  const exported = engine.exportForPersistence();
  const rehydrated = new TradingArenaEngine();
  rehydrated.hydrateFromPersistence(exported);

  const afterPayload = rehydrated.toApiPayload({
    storageBackend: "firestore",
    storageNotice: null,
    isTickRunning: false,
  });
  assert.equal(afterPayload.generation, 2);
  assert.equal(afterPayload.agents.length, 6);
  assert.equal(afterPayload.config.initialCapitalUsd, 10000);
  assert.ok(afterPayload.generationHistory.length >= 1);
  assert.ok(Array.isArray(afterPayload.recentEvents));
  assert.ok(afterPayload.recentEvents.length >= 1, "Evolution should emit at least one ArenaAlertEvent");
});

test("classifyCorrelationGroup and effectiveExposureSign identify shared FX/Gold/Crypto factors", () => {
  assert.equal(classifyCorrelationGroup("XAUUSD"), "GOLD_SAFE_HAVEN");
  assert.equal(classifyCorrelationGroup("PAXGUSDT"), "GOLD_SAFE_HAVEN");
  assert.equal(classifyCorrelationGroup("EURUSD"), "USD_FX");
  assert.equal(classifyCorrelationGroup("USDJPY"), "USD_FX");
  assert.equal(classifyCorrelationGroup("BTCUSDT"), "CRYPTO_BETA");

  // LONG EURUSD and SHORT USDJPY are both short-USD exposure (+1)
  assert.equal(effectiveExposureSign("EURUSD", "LONG"), 1);
  assert.equal(effectiveExposureSign("USDJPY", "SHORT"), 1);
  assert.equal(effectiveExposureSign("USDJPY", "LONG"), -1);
  assert.equal(effectiveExposureSign("XAUUSD", "LONG"), 1);
});

test("computeRollingPearsonCorr detects co-movement, inverse movement, and insufficient overlap", () => {
  const mkBars = (prices: number[]): OhlcBar[] =>
    prices.map((p, i) => ({
      time: 1_700_000_000 + i * 3600,
      closeTime: (1_700_000_000 + (i + 1) * 3600) * 1000 - 1,
      open: p,
      high: p * 1.001,
      low: p * 0.999,
      close: p,
      volume: 1000,
    }));

  const base = Array.from({ length: 30 }, (_, i) => 100 * Math.exp(i * 0.004 + Math.sin(i * 0.7) * 0.01));
  const same = base.map((p) => p * 2.5);
  const inv = Array.from({ length: 30 }, (_, i) => 100 * Math.exp(-i * 0.004 - Math.sin(i * 0.7) * 0.01));

  assert.ok(computeRollingPearsonCorr(mkBars(base), mkBars(same), 20) > 0.98);
  assert.ok(computeRollingPearsonCorr(mkBars(base), mkBars(inv), 20) < -0.98);
  assert.equal(computeRollingPearsonCorr(mkBars(base.slice(0, 5)), mkBars(same.slice(0, 5)), 20), 0);
});

test("computePositionCarryDeltaUsd accrues crypto 8h funding and FX/Gold overnight rollover with Wed 3x swap", () => {
  // Crypto crosses 08:00 UTC boundary: positive funding => LONG pays, SHORT receives
  const cryptoNowMs = Date.UTC(2025, 0, 6, 8, 5, 0);
  const longCharge = computePositionCarryDeltaUsd({
    symbol: "BTCUSDT",
    executionSymbol: "BTCUSDT",
    side: "LONG",
    notionalUsd: 10000,
    lastChargedMs: Date.UTC(2025, 0, 6, 7, 0, 0),
    nowMs: cryptoNowMs,
    fundingRate8hPct: 0.01,
  });
  const shortCharge = computePositionCarryDeltaUsd({
    symbol: "BTCUSDT",
    executionSymbol: "BTCUSDT",
    side: "SHORT",
    notionalUsd: 10000,
    lastChargedMs: Date.UTC(2025, 0, 6, 7, 0, 0),
    nowMs: cryptoNowMs,
    fundingRate8hPct: 0.01,
  });
  assert.ok(Math.abs(longCharge.deltaFeeUsd - 1.0) < 1e-6, `Expected LONG funding cost $1.00, got ${longCharge.deltaFeeUsd}`);
  assert.ok(Math.abs(shortCharge.deltaFeeUsd - -1.0) < 1e-6, `Expected SHORT funding credit -$1.00, got ${shortCharge.deltaFeeUsd}`);
  assert.equal(longCharge.periods, 1);

  // No boundary crossed => 0
  const noBoundary = computePositionCarryDeltaUsd({
    symbol: "BTCUSDT",
    executionSymbol: "BTCUSDT",
    side: "LONG",
    notionalUsd: 10000,
    lastChargedMs: Date.UTC(2025, 0, 6, 8, 1, 0),
    nowMs: Date.UTC(2025, 0, 6, 10, 0, 0),
    fundingRate8hPct: 0.01,
  });
  assert.equal(noBoundary.deltaFeeUsd, 0);

  // FX/Gold rollover at 22:00 UTC: Tuesday (1x) vs Wednesday (3x triple swap) vs Saturday (0x)
  const tueSwap = computePositionCarryDeltaUsd({
    symbol: "EURUSD",
    executionSymbol: "EURUSD",
    side: "LONG",
    notionalUsd: 10000,
    lastChargedMs: Date.UTC(2025, 0, 7, 21, 0, 0),
    nowMs: Date.UTC(2025, 0, 7, 22, 30, 0),
  });
  const wedSwap = computePositionCarryDeltaUsd({
    symbol: "EURUSD",
    executionSymbol: "EURUSD",
    side: "LONG",
    notionalUsd: 10000,
    lastChargedMs: Date.UTC(2025, 0, 8, 21, 0, 0),
    nowMs: Date.UTC(2025, 0, 8, 22, 30, 0),
  });
  const satSwap = computePositionCarryDeltaUsd({
    symbol: "EURUSD",
    executionSymbol: "EURUSD",
    side: "LONG",
    notionalUsd: 10000,
    lastChargedMs: Date.UTC(2025, 0, 11, 21, 0, 0),
    nowMs: Date.UTC(2025, 0, 11, 22, 30, 0),
  });
  assert.ok(tueSwap.deltaFeeUsd > 0, "Tuesday FX swap should be positive cost");
  assert.ok(Math.abs(wedSwap.deltaFeeUsd - tueSwap.deltaFeeUsd * 3) < 1e-6, "Wednesday rollover must apply 3x triple swap");
  assert.equal(satSwap.deltaFeeUsd, 0, "Weekend rollover must be skipped");
});

test("TradingArenaEngine drainPendingEvents drains emitted events exactly once", () => {
  const engine = new TradingArenaEngine({
    initialCapitalUsd: 10000,
    symbols: ["BTCUSDT", "PAXGUSDT"],
    correlationGuardEnabled: true,
    carryFeesEnabled: true,
  });

  // Trigger evolution which always emits an EVOLUTION event
  engine.evolveGeneration("MANUAL_EVOLVE");
  const drained1 = engine.drainPendingEvents();
  assert.ok(drained1.length >= 1, "First drain should return emitted events");
  assert.equal(drained1[0].kind, "EVOLUTION");

  const drained2 = engine.drainPendingEvents();
  assert.equal(drained2.length, 0, "Second drain should be empty until new events occur");
});

test("TradingArenaEngine persists correlation guard counters, carry fees, and correlation group", () => {
  const engine = new TradingArenaEngine({
    initialCapitalUsd: 10000,
    symbols: ["XAUUSD", "PAXGUSDT"],
    correlationGuardEnabled: true,
    carryFeesEnabled: true,
  });
  const exported = engine.exportForPersistence();
  const openedMs = Date.UTC(2025, 0, 6, 8, 0, 0);
  const openedBarTime = Math.floor(openedMs / 1000);
  // Seed an open GOLD_SAFE_HAVEN position on every agent
  for (const ag of exported.agents) {
    ag.openPositions = [
      {
        id: `seed-${ag.id}`,
        agentId: ag.id,
        symbol: "XAUUSD",
        executionSymbol: "XAUUSD",
        venueUsed: "yahoo",
        side: "LONG",
        status: "OPEN",
        openedAtUtc: "2025-01-06T08:00:00.000Z",
        openedBarTime,
        closedAtUtc: null,
        entryPrice: 2900,
        currentPrice: 2905,
        exitPrice: null,
        quantity: 2000 / 2900,
        notionalUsd: 2000,
        marginUsd: 1000,
        leverage: 2,
        initialStopPrice: 2850,
        stopPrice: 2850,
        takeProfitPrice: 3000,
        liquidationPrice: 1475,
        riskUsd: 35,
        feesPaidUsd: 1,
        carryFeesUsd: 0.25,
        lastCarryChargedMs: openedMs,
        lastFundingRate8hPct: null,
        correlationGroup: "GOLD_SAFE_HAVEN",
        partialTaken: false,
        trailingActive: false,
        unrealizedPnlUsd: 3.45,
        unrealizedR: 0.1,
        realizedPnlUsd: 0,
        realizedR: 0,
        maxFavorableR: 0.1,
        maxAdverseR: 0,
        regimeAtEntry: "TRENDING_BULL",
        sessionAtEntry: "LONDON",
        entryConfidencePct: 68,
        entryRuinProbPct: 12,
        entryReason: "Seed gold test position",
        exitReason: null,
        entrySeqLastBar: [],
        entryHidden: [],
        entryActionIndex: 1,
        entryLogProb: -1.1,
        entryExecParams: [0.5, 0.5, 0.5, 0.5],
        barsHeld: 1,
        lastUpdateBarTime: openedBarTime,
      },
    ];
    ag.totalCarryUsd = 0.25;
    ag.correlationBlockedCount = 2;
  }

  const restored = new TradingArenaEngine();
  restored.hydrateFromPersistence(exported);
  const payload = restored.toApiPayload({
    storageBackend: "local-fallback",
    storageNotice: null,
    isTickRunning: false,
  });
  assert.equal(payload.agents[0].correlationBlockedCount, 2);
  assert.equal(payload.agents[0].totalCarryUsd, 0.25);
  assert.equal(payload.agents[0].openPositions[0].correlationGroup, "GOLD_SAFE_HAVEN");
  assert.equal(payload.config.correlationGuardEnabled, true);
  assert.equal(payload.config.carryFeesEnabled, true);
});

test("Calibrated AAT System competes as 5th Arena contender (1x spot-long, immune to RL mutation, migrates legacy 4-agent snapshots)", () => {
  const engine = new TradingArenaEngine({
    initialCapitalUsd: 10000,
    maxLeverage: 4,
    takerFeeBps: 5,
    slippageBps: 3,
    symbols: ["BTCUSDT"],
  });

  const payloadInit = engine.toApiPayload({
    storageBackend: "local-fallback",
    storageNotice: null,
    isTickRunning: false,
  });
  assert.equal(payloadInit.agents.length, 6);
  const aatAgentInit = payloadInit.agents.find((a) => a.id === AAT_ARENA_AGENT_ID);
  assert.ok(aatAgentInit, "Calibrated AAT agent must be present in default arena agents");
  assert.equal(aatAgentInit.genome.styleTag, "AAT_SYSTEM");

  const btcBars = makeRealisticBars(120, 90000, 0.0007);

  // Inject deterministic evaluator to force a 1x spot-long BUY on the first tick, then HOLD
  let callCount = 0;
  engine.processLiveTick({
    feeds: [{ symbol: "BTCUSDT", executionSymbol: "BTCUSDT", venueUsed: "binance", bars: btcBars }],
    skipped: [],
    aatEvaluator: () => {
      callCount++;
      return {
        proposedAction: "BUY",
        finalAction: "BUY",
        confidence: 0.78,
        ensembleScore: 0.48,
        expectedReturnFrac: 0.014,
        metaLabelProbPct: 72,
        driftPsi: 0.11,
        croVetoed: false,
        croVetoReason: null,
        selectedStrategyId: "MOMENTUM",
        suggestedStopPct: 0.025,
        suggestedTakeProfitPct: 0.05,
        learningControlMode: "MANUAL",
        reason: "Unit-test calibrated BUY",
      };
    },
  });

  assert.equal(callCount, 1);
  const afterBuyPayload = engine.toApiPayload({
    storageBackend: "local-fallback",
    storageNotice: null,
    isTickRunning: false,
  });
  const aatAfterBuy = afterBuyPayload.agents.find((a) => a.id === AAT_ARENA_AGENT_ID)!;
  assert.equal(aatAfterBuy.openPositions.length, 1);
  assert.equal(aatAfterBuy.openPositions[0].side, "LONG");
  assert.equal(aatAfterBuy.openPositions[0].leverage, 1.0, "AAT contender must strictly trade 1x spot");
  assert.equal(aatAfterBuy.lastInspection?.aatTelemetry?.learningMode, "MANUAL");
  assert.equal(aatAfterBuy.lastInspection?.aatTelemetry?.selectedStrategyId, "MOMENTUM");

  // Evolving generation resets RL brains/capital cleanly but leaves AAT genome intact and stepsTotal 0
  engine.evolveGeneration("MANUAL_EVOLVE");
  const afterEvolve = engine.toApiPayload({
    storageBackend: "local-fallback",
    storageNotice: null,
    isTickRunning: false,
  });
  const aatAfterEvolve = afterEvolve.agents.find((a) => a.id === AAT_ARENA_AGENT_ID)!;
  assert.equal(aatAfterEvolve.genome.styleTag, "AAT_SYSTEM");
  assert.equal(aatAfterEvolve.trainMetrics.stepsTotal, 0);

  // Simulate hydrating from a legacy 4-agent snapshot (missing agent_aat_calibrated)
  const exported = engine.exportForPersistence();
  const legacySnapshot = {
    ...exported,
    agents: exported.agents.filter((a) => a.id !== AAT_ARENA_AGENT_ID),
  };
  const migratedEngine = new TradingArenaEngine();
  migratedEngine.hydrateFromPersistence(legacySnapshot);
  const migratedPayload = migratedEngine.toApiPayload({
    storageBackend: "firestore",
    storageNotice: null,
    isTickRunning: false,
  });
  assert.equal(migratedPayload.agents.length, 6, "Legacy 4-agent snapshot must hydrate AAT and FVG contenders seamlessly");
  assert.ok(migratedPayload.agents.some((a) => a.id === AAT_ARENA_AGENT_ID));
  assert.ok(migratedPayload.agents.some((a) => a.id === FVG_ARENA_AGENT_ID));
});

test("Pure FVG Strategy detects 3-candle Bullish/Bearish FVGs causally and triggers retest LONG/SHORT & invalidation CLOSE", () => {
  const baseTime = Math.floor(Date.UTC(2025, 2, 1, 0, 0, 0) / 1000);
  const mk = (idx: number, o: number, h: number, l: number, c: number): OhlcBar => ({
    time: baseTime + idx * 3600,
    closeTime: (baseTime + (idx + 1) * 3600) * 1000 - 1,
    open: o,
    high: h,
    low: l,
    close: c,
    volume: 1000,
  });

  // 16 quiet baseline bars around 100
  const bullBars: OhlcBar[] = [];
  for (let i = 0; i < 16; i++) {
    bullBars.push(mk(i, 100, 100.8, 99.2, 100.1));
  }
  // 3-candle Bullish FVG: bar16 high=100.5, bar17 impulse close=104.0, bar18 low=102.2 -> FVG [100.5, 102.2]
  bullBars.push(mk(16, 100.0, 100.5, 99.6, 100.2));
  bullBars.push(mk(17, 100.2, 104.2, 100.1, 104.0));
  bullBars.push(mk(18, 104.0, 104.6, 102.2, 104.1));
  // Retest candle taps into [100.5, 102.2] and rejects bullishly closing above CE (101.35)
  bullBars.push(mk(19, 103.5, 103.6, 101.0, 102.0));

  const bullZones = scanPureFvgZones(bullBars);
  assert.ok(bullZones.some((z) => z.direction === "BULLISH" && z.bottom === 100.5 && z.top === 102.2));

  const bullDec = evaluatePureFvgStrategy({ bars: bullBars });
  assert.equal(bullDec.action, "LONG");
  assert.equal(bullDec.side, "LONG");
  assert.ok(bullDec.stopPrice !== null && bullDec.stopPrice < 100.5, "SL must sit strictly below Bullish FVG far edge");
  assert.ok(bullDec.takeProfitPrice !== null && bullDec.takeProfitPrice > bullDec.entryPrice);
  assert.ok((bullDec.riskRewardRatio ?? 0) >= 1.5);
  assert.ok(bullDec.telemetry.tappedZone !== null);

  // Closed bar breaks strictly below 100.5 -> invalidation CLOSE when holding LONG
  const invBars = [...bullBars, mk(20, 102.0, 102.1, 99.0, 99.4)];
  const closeDec = evaluatePureFvgStrategy({
    bars: invBars,
    openPosition: {
      side: "LONG",
      entryPrice: 102.0,
      stopPrice: 99.0,
      unrealizedR: -0.4,
      partialTaken: false,
    },
  });
  assert.equal(closeDec.action, "CLOSE");

  // Mirror Bearish FVG: bar16 low=99.5, bar17 impulse close=96.0, bar18 high=97.8 -> FVG [97.8, 99.5]
  const bearBars: OhlcBar[] = [];
  for (let i = 0; i < 16; i++) {
    bearBars.push(mk(i, 100, 100.8, 99.2, 99.9));
  }
  bearBars.push(mk(16, 100.0, 100.4, 99.5, 99.8));
  bearBars.push(mk(17, 99.8, 99.9, 95.8, 96.0));
  bearBars.push(mk(18, 96.0, 97.8, 95.4, 95.9));
  // Retest candle taps up into [97.8, 99.5] and rejects bearishly closing below CE (98.65)
  bearBars.push(mk(19, 96.6, 99.0, 96.4, 97.9));

  const bearDec = evaluatePureFvgStrategy({ bars: bearBars });
  assert.equal(bearDec.action, "SHORT");
  assert.equal(bearDec.side, "SHORT");
  assert.ok(bearDec.stopPrice !== null && bearDec.stopPrice > 99.5, "SL must sit strictly above Bearish FVG far edge");
  assert.ok(bearDec.takeProfitPrice !== null && bearDec.takeProfitPrice < bearDec.entryPrice);
});

test("FVG Pure Sniper competes as 6th Arena contender, populates fvgTelemetry, stays immune to RL mutation, and migrates legacy snapshots", () => {
  const engine = new TradingArenaEngine({
    initialCapitalUsd: 10000,
    maxLeverage: 3,
    symbols: ["BTCUSDT"],
  });

  const baseTime = Math.floor(Date.UTC(2025, 2, 1, 0, 0, 0) / 1000);
  const bars: OhlcBar[] = [];
  for (let i = 0; i < 65; i++) {
    bars.push({
      time: baseTime + i * 3600,
      closeTime: (baseTime + (i + 1) * 3600) * 1000 - 1,
      open: 90000,
      high: 90400,
      low: 89600,
      close: 90050,
      volume: 1000,
    });
  }
  // Clean Bullish FVG + retest on latest closed bar
  bars.push(
    { time: baseTime + 65 * 3600, closeTime: (baseTime + 66 * 3600) * 1000 - 1, open: 90000, high: 90300, low: 89800, close: 90100, volume: 1200 },
    { time: baseTime + 66 * 3600, closeTime: (baseTime + 67 * 3600) * 1000 - 1, open: 90100, high: 93600, low: 90050, close: 93400, volume: 4200 },
    { time: baseTime + 67 * 3600, closeTime: (baseTime + 68 * 3600) * 1000 - 1, open: 93400, high: 93900, low: 91900, close: 93500, volume: 2200 },
    { time: baseTime + 68 * 3600, closeTime: (baseTime + 69 * 3600) * 1000 - 1, open: 93100, high: 93200, low: 90800, close: 91800, volume: 2000 }
  );

  engine.processLiveTick({
    feeds: [{ symbol: "BTCUSDT", executionSymbol: "BTCUSDT", venueUsed: "binance", bars }],
    skipped: [],
  });

  const payload = engine.toApiPayload({
    storageBackend: "local-fallback",
    storageNotice: null,
    isTickRunning: false,
  });
  const fvgAgent = payload.agents.find((a) => a.id === FVG_ARENA_AGENT_ID)!;
  assert.ok(fvgAgent, "FVG Pure Sniper must exist in Arena");
  assert.equal(fvgAgent.genome.styleTag, "FVG_ONLY");
  assert.equal(fvgAgent.openPositions.length, 1, "FVG bot should open LONG on clean bullish FVG retest");
  assert.equal(fvgAgent.openPositions[0].side, "LONG");
  assert.ok(fvgAgent.openPositions[0].leverage <= 2.01);
  assert.equal(fvgAgent.lastInspection?.fvgTelemetry?.signal, "LONG");
  assert.ok((fvgAgent.lastInspection?.fvgTelemetry?.activeBullishCount ?? 0) >= 1);

  engine.evolveGeneration("MANUAL_EVOLVE");
  const afterEvo = engine.toApiPayload({
    storageBackend: "local-fallback",
    storageNotice: null,
    isTickRunning: false,
  });
  const fvgAfterEvo = afterEvo.agents.find((a) => a.id === FVG_ARENA_AGENT_ID)!;
  assert.equal(fvgAfterEvo.trainMetrics.stepsTotal, 0, "FVG bot must remain immune to RL training/mutation");

  // Legacy 5-agent migration check
  const exported = engine.exportForPersistence();
  const legacy5 = {
    ...exported,
    agents: exported.agents.filter((a) => a.id !== FVG_ARENA_AGENT_ID),
  };
  const migrated = new TradingArenaEngine();
  migrated.hydrateFromPersistence(legacy5);
  assert.ok(
    migrated.toApiPayload({ storageBackend: "turso", storageNotice: null, isTickRunning: false }).agents.some((a) => a.id === FVG_ARENA_AGENT_ID),
    "Legacy 5-agent snapshot must hydrate FVG Pure Sniper cleanly"
  );
});



