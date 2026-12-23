import test from "node:test";
import assert from "node:assert/strict";
import {
  ML_FEATURE_DIM,
  fitScaler,
  applyScaler,
  trainMlMlp,
  mlpForwardRaw,
  computeOosMetrics,
  computeMlPurgedSplit,
  sanitizeMlCheckpoint,
  verifyMlCheckpoint,
  gateChallenger,
  trainMlPipeline,
  type MlSampleRow,
} from "./mlPipeline";
import { mlScopeKey, mlDayKey } from "../../server/ml/mlStore";

function makeSyntheticRows(count: number, startMs = 1_700_000_000_000, stepMs = 3_600_000): MlSampleRow[] {
  const rows: MlSampleRow[] = [];
  for (let i = 0; i < count; i++) {
    const closeTs = startMs + i * stepMs;
    const signal = Math.sin(i * 0.27) + 0.35 * Math.cos(i * 0.11);
    const x = Array.from({ length: ML_FEATURE_DIM }, (_, j) => {
      if (j === 0) return signal;
      if (j === 1) return signal * 0.6;
      if (j === 18) return 1; // macroMissing = 1 on historical rows
      return Math.sin((i + 1) * (j + 2) * 0.13) * 0.4;
    });
    const y: 0 | 1 = signal > 0 ? 1 : 0;
    rows.push({
      key: `XAUUSD_1h_${closeTs}_8`,
      closeTs,
      x,
      y,
      regime: i % 2 === 0 ? "TREND" : "RANGE",
    });
  }
  return rows;
}

test("fitScaler + applyScaler fit strictly on train split without mutating stats or leaking OOS", () => {
  const train = [
    Array(ML_FEATURE_DIM).fill(1),
    Array(ML_FEATURE_DIM).fill(3),
  ];
  const oos = [Array(ML_FEATURE_DIM).fill(1000)];
  const stats = fitScaler(train);
  const meansBefore = [...stats.means];
  const stdsBefore = [...stats.stds];

  const scaledOos = applyScaler(oos, stats);
  assert.deepEqual(stats.means, meansBefore);
  assert.deepEqual(stats.stds, stdsBefore);
  assert.ok(scaledOos[0].every((v) => Number.isFinite(v) && v >= -12 && v <= 12));
});

test("trainMlMlp is deterministic with dropout enabled and produces finite weights/outputs", () => {
  const rows = makeSyntheticRows(120);
  const stats = fitScaler(rows.map((r) => r.x));
  const X = applyScaler(rows.map((r) => r.x), stats);
  const y = rows.map((r) => r.y);

  const opts = {
    epochs: 40,
    seed: 1337,
    l2: 0.002,
    learningRate: 0.04,
    holdoutRatio: 0.2,
    purgeGap: 4,
    dropout: 0.2,
  };
  const m1 = trainMlMlp(X, y, opts);
  const m2 = trainMlMlp(X, y, opts);

  assert.deepEqual(m1, m2);
  const out = mlpForwardRaw(X[0], m1);
  assert.ok(Number.isFinite(out));
});

test("computeMlPurgedSplit enforces zero-overlap gaps and widens non-contiguous timestamps", () => {
  const rows = makeSyntheticRows(220);
  const ts = rows.map((r) => r.closeTs);
  const split = computeMlPurgedSplit(rows.length, 8, ts);

  assert.equal(split.ok, true);
  assert.ok(split.calStart >= split.trainEnd + 8);
  assert.ok(split.oosStart >= split.calEnd + 8);
  assert.ok(split.oosEnd <= rows.length);

  // Non-contiguous / duplicated timestamps across train->cal boundary must trigger widening
  const flatTs = [...ts];
  for (let k = split.trainEnd - 2; k <= split.calStart + 2; k++) {
    flatTs[k] = flatTs[split.trainEnd - 2];
  }
  const guarded = computeMlPurgedSplit(rows.length, 8, flatTs);
  assert.equal(guarded.timeSpaceGuardTriggered, true);
  if (guarded.ok) {
    assert.ok(flatTs[guarded.calStart - 8] > flatTs[guarded.trainEnd - 1]);
  }

  // Too few rows -> invalid split
  const tiny = computeMlPurgedSplit(50, 8, ts.slice(0, 50));
  assert.equal(tiny.ok, false);
});

test("computeOosMetrics computes realized costAdjustedExpectancyR accurately for both y=0 and y=1", () => {
  const perfect = computeOosMetrics({
    preds: [0.8, 0.2, 0.75, 0.25],
    ys: [1, 0, 1, 0],
    frictionR: 0.1,
  });
  assert.equal(perfect.oosAccuracyPct, 100);
  assert.ok(Math.abs(perfect.costAdjustedExpectancyR - 0.9) < 1e-4);

  const allWrong = computeOosMetrics({
    preds: [0.8, 0.2],
    ys: [0, 1],
    frictionR: 0.1,
  });
  assert.equal(allWrong.oosAccuracyPct, 0);
  assert.ok(Math.abs(allWrong.costAdjustedExpectancyR - -1.1) < 1e-4);
});

test("trainMlPipeline, checkpoint checksum verification, corruption recovery, and challenger gate", () => {
  const smallRes = trainMlPipeline({ rows: makeSyntheticRows(50), horizonBars: 8 });
  assert.equal(smallRes.checkpoint.status, "warmup");
  assert.equal(smallRes.decision.promoted, false);

  const rows = makeSyntheticRows(240);
  const res1 = trainMlPipeline({ rows, horizonBars: 8, seed: 42, maxEpochs: 60 });
  const res2 = trainMlPipeline({ rows, horizonBars: 8, seed: 42, maxEpochs: 60 });

  assert.equal(res1.checkpoint.checksum, res2.checkpoint.checksum);
  assert.equal(verifyMlCheckpoint(res1.checkpoint), true);
  assert.notEqual(sanitizeMlCheckpoint(res1.checkpoint), null);

  // Tampered checkpoint must fail verification / sanitization
  const tampered = structuredClone(res1.checkpoint);
  tampered.baseline.bias += 1.5;
  assert.equal(verifyMlCheckpoint(tampered), false);
  assert.equal(sanitizeMlCheckpoint(tampered), null);

  // Wrong schemaVersion must return null
  const wrongSchema = { ...res1.checkpoint, schemaVersion: 999 };
  assert.equal(sanitizeMlCheckpoint(wrongSchema), null);

  // Challenger gate rejects degraded challenger against calibrated champion
  const champ = structuredClone(res1.checkpoint);
  champ.status = "calibrated";
  champ.sampleCount = 300;
  champ.oosMetrics.oosSamples = 40;
  champ.oosMetrics.oosBrier = 0.18;

  const badChallenger = structuredClone(champ);
  badChallenger.status = "degraded";
  badChallenger.oosMetrics.oosBrier = 0.29;
  assert.equal(gateChallenger(champ, badChallenger).promoted, false);
});

test("mlScopeKey and mlDayKey produce deterministic Firestore-safe keys", () => {
  assert.equal(mlScopeKey("xauusd", "1H"), "XAUUSD__1h");
  assert.equal(mlDayKey(Date.UTC(2026, 11, 23, 22, 0, 0)), "2026-12-23");
});
