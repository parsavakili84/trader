import test from "node:test";
import assert from "node:assert/strict";
import { AutonomousTraderEngine, sanitizeLearningCalibration } from "./engine";
import { evaluateMetaLabelGate } from "./quantValidation";
import { runTradingDeskCouncil } from "./deskAgents";
import { buildAdvancedMarketContext } from "./marketContext";
import { DEFAULT_AAT_LEARNING_CALIBRATION } from "./types";
import type { OhlcBar } from "../quant/types";

function makeBars(count: number, startPrice = 90000, drift = 0.0005): OhlcBar[] {
  const bars: OhlcBar[] = [];
  let price = startPrice;
  const startSec = Math.floor(Date.UTC(2025, 2, 1, 0, 0, 0) / 1000);
  for (let i = 0; i < count; i++) {
    const wave = Math.sin(i * 0.27) * 0.004 + Math.cos(i * 0.11) * 0.0025;
    const open = price;
    const close = Math.max(1, open * (1 + drift + wave));
    const spread = Math.abs(close - open) + open * 0.002;
    const high = Math.max(open, close) + spread * 0.5;
    const low = Math.max(1, Math.min(open, close) - spread * 0.5);
    const time = startSec + i * 3600;
    bars.push({
      time,
      closeTime: (time + 3600) * 1000 - 1,
      open,
      high,
      low,
      close,
      volume: 1500 + Math.abs(Math.sin(i * 0.35)) * 2800,
    });
    price = close;
  }
  return bars;
}

test("sanitizeLearningCalibration enforces bounds, hysteresis ordering, normalized manual weights, and zero undefined fields", () => {
  const sanitized = sanitizeLearningCalibration({
    learningControlMode: "AUTO_CALIBRATED",
    manualLearningEnabled: false,
    psiPauseThreshold: 0.25,
    psiResumeThreshold: 0.90, // exceeds pause -> must clamp <= psiPauseThreshold
    metaLabelSoftPsiThreshold: 0.60,
    metaLabelHardPsiThreshold: 0.20, // lower than soft -> must clamp >= soft
    manualEnsembleWeights: { mlp: 2, sgd: 1, strategy: 1 },
    mlpChampionLr: 99,
  });

  assert.equal(sanitized.learningControlMode, "AUTO_CALIBRATED");
  assert.equal(sanitized.manualLearningEnabled, false);
  assert.ok(sanitized.psiResumeThreshold <= sanitized.psiPauseThreshold);
  assert.ok(sanitized.metaLabelHardPsiThreshold >= sanitized.metaLabelSoftPsiThreshold);
  assert.equal(sanitized.mlpChampionLr, 0.05);

  const wSum =
    sanitized.manualEnsembleWeights.mlp +
    sanitized.manualEnsembleWeights.sgd +
    sanitized.manualEnsembleWeights.strategy;
  assert.ok(Math.abs(wSum - 1) < 1e-3, `Expected weights sum ~1, got ${wSum}`);

  for (const [k, v] of Object.entries(sanitized)) {
    assert.notEqual(v, undefined, `Field ${k} must never be undefined`);
  }
});

test("MANUAL learning mode overrides drift pauses cleanly, while AUTO_CALIBRATED honors custom PSI gates", () => {
  const engine = new AutonomousTraderEngine();

  // Simulate elevated drift PSI inside persistence snapshot
  const snap = engine.exportSnapshot();
  snap.driftPsi = 0.82;
  engine.hydrateSnapshot(snap);

  // Under AUTO_DEFAULT with PSI=0.82 >= 0.45 -> learning pauses
  assert.equal(engine.computeMetrics().closedTrades, 0);
  assert.equal(engine.toStatusPayload({ storageBackend: "local-fallback", storageNotice: null, isCycleRunning: false }).learningDegraded, true);

  // Switch to MANUAL ON -> immediately clears learningDegraded even with PSI=0.82
  engine.applyConfigUpdate({
    learningCalibration: {
      ...DEFAULT_AAT_LEARNING_CALIBRATION,
      learningControlMode: "MANUAL",
      manualLearningEnabled: true,
    },
  });
  let status = engine.toStatusPayload({ storageBackend: "local-fallback", storageNotice: null, isCycleRunning: false });
  assert.equal(status.learningDegraded, false);
  assert.equal(status.learningDegradedReason, null);

  // Switch to MANUAL OFF -> pauses even if we drop PSI to 0
  const lowPsiSnap = engine.exportSnapshot();
  lowPsiSnap.driftPsi = 0;
  engine.hydrateSnapshot(lowPsiSnap);
  engine.applyConfigUpdate({
    learningCalibration: {
      ...DEFAULT_AAT_LEARNING_CALIBRATION,
      learningControlMode: "MANUAL",
      manualLearningEnabled: false,
    },
  });
  status = engine.toStatusPayload({ storageBackend: "local-fallback", storageNotice: null, isCycleRunning: false });
  assert.equal(status.learningDegraded, true);

  // Switch to AUTO_CALIBRATED with higher PSI threshold (1.20) & PSI=0.82 -> stays active
  const modPsiSnap = engine.exportSnapshot();
  modPsiSnap.driftPsi = 0.82;
  engine.hydrateSnapshot(modPsiSnap);
  engine.applyConfigUpdate({
    learningCalibration: {
      ...DEFAULT_AAT_LEARNING_CALIBRATION,
      learningControlMode: "AUTO_CALIBRATED",
      autoPauseOnDriftEnabled: true,
      psiPauseThreshold: 1.2,
      psiResumeThreshold: 0.9,
    },
  });
  status = engine.toStatusPayload({ storageBackend: "local-fallback", storageNotice: null, isCycleRunning: false });
  assert.equal(status.learningDegraded, false);

  // Switch back to AUTO_DEFAULT -> ignores the calibrated 1.20 threshold and pauses again at PSI=0.82
  engine.applyConfigUpdate({
    learningCalibration: {
      ...engine.getEffectiveLearningCalibration(),
      learningControlMode: "AUTO_DEFAULT",
    },
  });
  status = engine.toStatusPayload({ storageBackend: "local-fallback", storageNotice: null, isCycleRunning: false });
  assert.equal(status.learningDegraded, true);
});

test("evaluateMetaLabelGate and runTradingDeskCouncil respect calibrated thresholds", () => {
  const strictGate = evaluateMetaLabelGate({
    primaryConfidence: 0.65,
    expectedReturnFrac: 0.008,
    roundTripCostFrac: 0.002,
    regimeRiskFactor: 1.0,
    mtfConflicting: false,
    driftPsi: 0.42,
    calibrationEce: 0.08,
    hardPsiThreshold: 0.35,
  });
  assert.equal(strictGate.decision, "REJECT");

  const relaxedGate = evaluateMetaLabelGate({
    primaryConfidence: 0.65,
    expectedReturnFrac: 0.008,
    roundTripCostFrac: 0.002,
    regimeRiskFactor: 1.0,
    mtfConflicting: false,
    driftPsi: 0.42,
    calibrationEce: 0.08,
    softPsiThreshold: 0.50,
    hardPsiThreshold: 0.95,
    acceptThreshold: 0.45,
    minNetEdgeBps: 5,
  });
  assert.equal(relaxedGate.decision, "ACCEPT");

  const bars = makeBars(110, 92000, 0.0004);
  const ctx = buildAdvancedMarketContext({ symbol: "BTCUSDT", bars1h: bars });

  const vetoedDesk = runTradingDeskCouncil({
    cycleId: "c1",
    symbol: "BTCUSDT",
    proposedAction: "BUY",
    context: ctx,
    selectedStrategyId: "MOMENTUM",
    strategyCompatible: true,
    ensembleScore: 0.45,
    ensembleConf: 0.72,
    expectedReturnFrac: 0.01,
    roundTripCostFrac: 0.002,
    spreadBps: 5,
    estimatedImpactBps: 1.5,
    metaLabel: relaxedGate,
    calibration: { sampleSize: 30, brierScore: 0.2, ece: 0.05, bins: [], status: "WELL_CALIBRATED" },
    driftPsi: 0.55,
    portfolioRisk: {
      computedAtUtc: new Date().toISOString(),
      grossExposureUsd: 0,
      grossExposurePct: 0,
      cashReservePct: 100,
      portfolioHeatUsd: 0,
      portfolioHeatPct: 0,
      portfolioHeatLimitPct: 1.5,
      portfolioVolAnnualizedPct: null,
      sampleReturnCount: 0,
      correlationMatrix: {},
      concentrationMaxPct: 0,
      var95Pct: null,
      cvar95Pct: null,
      riskParityWeights: {},
      psychologyState: {
        consecutiveLosses: 0,
        cooldownActive: false,
        riskScaleMultiplier: 1,
        reason: "Neutral",
      },
    },
    dataStale: false,
    killSwitchActive: false,
    dailyDdBreached: false,
    closedTradesCount: 5,
    nowUtc: new Date().toISOString(),
    croDriftVetoEnabled: true,
    croDriftVetoThreshold: 0.35,
  });
  assert.equal(vetoedDesk.croVetoed, false);
  assert.equal(vetoedDesk.finalAction, "BUY");
  assert.match(vetoedDesk.croVetoReason ?? "", /drift/i);

  const allowedDesk = runTradingDeskCouncil({
    cycleId: "c2",
    symbol: "BTCUSDT",
    proposedAction: "BUY",
    context: ctx,
    selectedStrategyId: "MOMENTUM",
    strategyCompatible: true,
    ensembleScore: 0.45,
    ensembleConf: 0.72,
    expectedReturnFrac: 0.01,
    roundTripCostFrac: 0.002,
    spreadBps: 5,
    estimatedImpactBps: 1.5,
    metaLabel: relaxedGate,
    calibration: { sampleSize: 30, brierScore: 0.2, ece: 0.05, bins: [], status: "WELL_CALIBRATED" },
    driftPsi: 0.55,
    portfolioRisk: {
      computedAtUtc: new Date().toISOString(),
      grossExposureUsd: 0,
      grossExposurePct: 0,
      cashReservePct: 100,
      portfolioHeatUsd: 0,
      portfolioHeatPct: 0,
      portfolioHeatLimitPct: 1.5,
      portfolioVolAnnualizedPct: null,
      sampleReturnCount: 0,
      correlationMatrix: {},
      concentrationMaxPct: 0,
      var95Pct: null,
      cvar95Pct: null,
      riskParityWeights: {},
      psychologyState: {
        consecutiveLosses: 0,
        cooldownActive: false,
        riskScaleMultiplier: 1,
        reason: "Neutral",
      },
    },
    dataStale: false,
    killSwitchActive: false,
    dailyDdBreached: false,
    closedTradesCount: 5,
    nowUtc: new Date().toISOString(),
    croDriftVetoEnabled: false,
    croMaxFomoAtr: 5.0,
    croMaxCriticObjections: 5,
    minNetEdgeBps: 5,
  });
  assert.equal(allowedDesk.croVetoed, false);
});

test("evaluateAndPromoteChallenger supports gated rejection and manual promotion, and evaluateSignalForArena stays read-only", () => {
  const engine = new AutonomousTraderEngine();

  // Gated promotion rejects cold start (0 resolved predictions)
  const rejected = engine.evaluateAndPromoteChallenger({ forceManual: false });
  assert.equal(rejected.promoted, false);

  // Manual promotion promotes challenger -> new champion cleanly
  const manualProm = engine.evaluateAndPromoteChallenger({ forceManual: true });
  assert.equal(manualProm.promoted, true);
  assert.notEqual(manualProm.championVersion, "model_0001");

  // evaluateSignalForArena produces structured telemetry without altering AAT ledger/positions
  engine.applyConfigUpdate({
    learningCalibration: {
      ...DEFAULT_AAT_LEARNING_CALIBRATION,
      learningControlMode: "MANUAL",
      manualLearningEnabled: true,
    },
  });
  const bars = makeBars(90, 93000, 0.0006);
  const sig = engine.evaluateSignalForArena({
    symbol: "BTCUSDT",
    bars,
    equityUsd: 10000,
    hasOpenPosition: false,
  });
  assert.equal(sig.learningControlMode, "MANUAL");
  assert.ok(Number.isFinite(sig.ensembleScore));
  assert.ok(Number.isFinite(sig.metaLabelProbPct));
  assert.equal(engine.toStatusPayload({ storageBackend: "local-fallback", storageNotice: null, isCycleRunning: false }).positions.length, 0);
});
