import test from "node:test";
import assert from "node:assert/strict";
import {
  computeCorrelationRegime,
  computeDeflatedSharpeRatio,
  computeRiskParityAllocation,
  computeRiskXRay,
  computeSlippageStressCurve,
  expectedMaximumSharpe,
  historicalVarAndCvar,
  normalCdf,
  normalInvCdf,
  probabilisticSharpeRatio,
  runBootstrapSharpeCi,
  runMonteCarloPermutationTest,
} from "./quantValidation";

test("normalCdf and normalInvCdf invert accurately across tails", () => {
  for (const p of [0.01, 0.05, 0.25, 0.5, 0.75, 0.95, 0.99]) {
    const z = normalInvCdf(p);
    const back = normalCdf(z);
    assert.ok(Math.abs(back - p) < 1e-6, `Expected ${back} ~= ${p}`);
  }
});

test("PSR & DSR penalize multiple trials and negative skewness / fat tails", () => {
  const returns = [
    0.02, 0.015, -0.01, 0.025, 0.018, -0.008, 0.022, 0.012, -0.005, 0.019,
    0.014, -0.006, 0.021, 0.011, 0.016, -0.009, 0.024, 0.013, 0.017, -0.007,
  ];
  const dsr1 = computeDeflatedSharpeRatio({ returns, nTrials: 1 });
  const dsr50 = computeDeflatedSharpeRatio({ returns, nTrials: 50 });

  assert.ok(dsr1.psr > 0.95, "Strong positive stream should have high PSR");
  assert.equal(dsr1.expectedMaxSharpe, 0);
  assert.ok(dsr50.expectedMaxSharpe > 0, "Multiple trials should raise the Sharpe hurdle");
  assert.ok(dsr50.dsr <= dsr1.dsr, "More trials must deflate DSR");

  const psrGaussian = probabilisticSharpeRatio({
    observedSharpe: 0.3,
    nObservations: 50,
    skew: 0,
    kurtosis: 3,
  });
  const psrNegSkewFat = probabilisticSharpeRatio({
    observedSharpe: 0.3,
    nObservations: 50,
    skew: -1.5,
    kurtosis: 9,
  });
  assert.ok(psrNegSkewFat < psrGaussian, "Negative skew & fat tails must reduce PSR");
  assert.ok(expectedMaximumSharpe(100, 0.2) > expectedMaximumSharpe(10, 0.2));
});

test("Monte Carlo permutation test & Bootstrap Sharpe CI are deterministic and well-ordered", () => {
  const pnls = [180, -90, 210, -85, 160, 140, -95, 220, -70, 190, 150, -80, 175, -60, 200];
  const mc1 = runMonteCarloPermutationTest({
    tradePnls: pnls,
    initialCapital: 10000,
    nSimulations: 200,
    seed: 123,
  });
  const mc2 = runMonteCarloPermutationTest({
    tradePnls: pnls,
    initialCapital: 10000,
    nSimulations: 200,
    seed: 123,
  });
  assert.equal(mc1.available, true);
  assert.deepEqual(mc1, mc2, "Seeded Monte Carlo must be 100% reproducible");
  assert.ok(mc1.paths !== null);
  const lastIdx = mc1.paths!.bandP5.length - 1;
  assert.ok(mc1.paths!.bandP5[lastIdx] <= mc1.paths!.bandP50[lastIdx]);
  assert.ok(mc1.paths!.bandP50[lastIdx] <= mc1.paths!.bandP95[lastIdx]);

  const boot = runBootstrapSharpeCi({
    returns: pnls.map((p) => p / 10000),
    nBootstrap: 300,
    confidence: 0.95,
    seed: 123,
  });
  assert.equal(boot.available, true);
  assert.ok(boot.ciLower <= boot.medianSharpe);
  assert.ok(boot.medianSharpe <= boot.ciUpper);
  assert.ok(boot.probPositive > 0.8);
});

test("Risk X-Ray enforces CVaR >= VaR invariant and detects peak-trough-recovery drawdown episodes", () => {
  const returns = [0.02, -0.05, -0.04, 0.03, 0.07, -0.03, -0.06, -0.02, 0.04, 0.01];
  const { varLoss, cvarLoss } = historicalVarAndCvar(returns, 0.95);
  assert.ok(cvarLoss >= varLoss, "CVaR must always be >= VaR by construction");

  const equity = [10000];
  for (const r of returns) {
    equity.push(equity[equity.length - 1] * (1 + r));
  }
  const xray = computeRiskXRay({ equityCurve: equity, returns });
  assert.ok(xray.cvar95Pct >= xray.var95Pct);
  assert.ok(xray.cvar99Pct >= xray.var99Pct);
  assert.ok(xray.maxDrawdownPct > 8);
  assert.ok(xray.ulcerIndexPct > 0);
  assert.ok(xray.topEpisodes.length >= 2);
  assert.equal(xray.topEpisodes[0].depthPct >= xray.topEpisodes[1].depthPct, true);
  assert.ok(xray.currentEpisode !== null && xray.currentEpisode.recovered === false);
});

test("Slippage stress curve monotonically reduces Net R as execution friction rises", () => {
  const rMultiples = [1.5, -1, 2.0, -1, 1.2, 1.8, -1, 1.4, -1, 2.1];
  const curve = computeSlippageStressCurve({ rMultiples, nTrials: 5 });
  assert.equal(curve.length, 6);
  for (let i = 1; i < curve.length; i++) {
    assert.ok(curve[i].netR < curve[i - 1].netR, "Higher slippage must strictly reduce Net R");
  }
});

test("Correlation-regime hysteresis detects FUSED regime and Risk Parity equalizes risk contributions", () => {
  // Highly correlated assets -> FUSED regime
  const base = Array.from({ length: 40 }, (_, i) => Math.sin(i * 0.4) * 0.02 + (i % 3 === 0 ? 0.01 : -0.005));
  const fusedSeries = {
    XAUUSD: base,
    PAXGUSDT: base.map((v, i) => v * 1.02 + (i % 5 === 0 ? 0.0005 : -0.0003)),
    BTCUSDT: base.map((v) => v * 2.1),
  };
  const regime = computeCorrelationRegime({ returnsBySymbol: fusedSeries, corrWindow: 15 });
  assert.equal(regime.available, true);
  assert.equal(regime.state, "FUSED");
  assert.ok(regime.edgeDensity >= 0.9);

  // Risk parity on low-vol vs high-vol uncorrelated assets -> low-vol asset gets larger weight, equal risk contribution
  const lowVol = Array.from({ length: 60 }, (_, i) => Math.cos(i * 0.7) * 0.005);
  const highVol = Array.from({ length: 60 }, (_, i) => Math.sin(i * 1.3) * 0.03);
  const rp = computeRiskParityAllocation({
    returnsBySymbol: { GOLD: lowVol, CRYPTO: highVol },
  });
  assert.equal(rp.available, true);
  const gold = rp.assets.find((a) => a.symbol === "GOLD")!;
  const crypto = rp.assets.find((a) => a.symbol === "CRYPTO")!;
  assert.ok(gold.weight > crypto.weight, "Lower-volatility asset should carry higher weight in Risk Parity");
  assert.ok(Math.abs(gold.weight + crypto.weight - 1) < 1e-3);
  assert.ok(
    Math.abs(gold.riskContributionPct - crypto.riskContributionPct) < 5,
    `Risk contributions should be nearly equal: GOLD=${gold.riskContributionPct}%, CRYPTO=${crypto.riskContributionPct}%`
  );
  assert.ok(rp.diversificationRatio >= 1.0);
});
