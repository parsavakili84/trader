import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_PORTFOLIO_RISK_GUARD_CONFIG,
  classifyRiskBucket,
  computeFvgDailyDrawdownPct,
  computePortfolioRiskSnapshot,
  sanitizePortfolioRiskGuardConfig,
} from "./portfolioRiskGuard";

describe("portfolioRiskGuard", () => {
  it("classifies symbols into distinct correlation risk buckets", () => {
    assert.equal(classifyRiskBucket("XAUUSD"), "METALS");
    assert.equal(classifyRiskBucket("PAXGUSDT"), "METALS");
    assert.equal(classifyRiskBucket("XAGUSD"), "METALS");
    assert.equal(classifyRiskBucket("BTCUSDT"), "CRYPTO");
    assert.equal(classifyRiskBucket("ETHUSDT"), "CRYPTO");
    assert.equal(classifyRiskBucket("EURUSD"), "FOREX");
    assert.equal(classifyRiskBucket("GBPJPY"), "FOREX");
    assert.equal(classifyRiskBucket("SPY"), "OTHER");
  });

  it("clamps risk guard config safely", () => {
    const cfg = sanitizePortfolioRiskGuardConfig({
      dailyLossLimitPct: 99,
      maxCorrelatedPositions: 1,
      autoPauseOnTrip: false,
    });
    assert.equal(cfg.dailyLossLimitPct, 15);
    assert.equal(cfg.maxCorrelatedPositions, 2);
    assert.equal(cfg.autoPauseOnTrip, false);
  });

  it("transitions circuit breaker between ARMED, CAUTION, and TRIPPED", () => {
    const armed = computePortfolioRiskSnapshot({
      positions: [],
      totalEquityRefUsd: 10_000,
      dailyRealizedPnlUsd: -100, // 1.0% DD
      dailyUnrealizedPnlUsd: 0,
      config: DEFAULT_PORTFOLIO_RISK_GUARD_CONFIG, // 3.0% limit
    });
    assert.equal(armed.breakerState, "ARMED");
    assert.equal(armed.dailyDrawdownPct, 1);

    const caution = computePortfolioRiskSnapshot({
      positions: [],
      totalEquityRefUsd: 10_000,
      dailyRealizedPnlUsd: -220, // 2.2% DD (>= 70% of 3.0%)
      dailyUnrealizedPnlUsd: 0,
      config: DEFAULT_PORTFOLIO_RISK_GUARD_CONFIG,
    });
    assert.equal(caution.breakerState, "CAUTION");

    const tripped = computePortfolioRiskSnapshot({
      positions: [],
      totalEquityRefUsd: 10_000,
      dailyRealizedPnlUsd: -200,
      dailyUnrealizedPnlUsd: -150, // 3.5% DD
      config: DEFAULT_PORTFOLIO_RISK_GUARD_CONFIG,
    });
    assert.equal(tripped.breakerState, "TRIPPED");
    assert.ok(tripped.breakerReasonEn);
    assert.ok(tripped.breakerReasonFa);

    const overridden = computePortfolioRiskSnapshot({
      positions: [],
      totalEquityRefUsd: 10_000,
      dailyRealizedPnlUsd: -350,
      dailyUnrealizedPnlUsd: 0,
      config: DEFAULT_PORTFOLIO_RISK_GUARD_CONFIG,
      manualOverrideReset: true,
    });
    assert.equal(overridden.breakerState, "ARMED");
  });

  it("flags correlated exposure warning when same-side positions reach limit", () => {
    const snap = computePortfolioRiskSnapshot({
      positions: [
        { source: "AAT", symbol: "BTCUSDT", side: "LONG", notionalOrRiskUsd: 100, unrealizedPnlUsd: 5 },
        { source: "ARENA", symbol: "ETHUSDT", side: "LONG", notionalOrRiskUsd: 100, unrealizedPnlUsd: -3 },
        { source: "FVG", symbol: "SOLUSDT", side: "LONG", notionalOrRiskUsd: 80, unrealizedPnlUsd: 2 },
        { source: "FVG", symbol: "XAUUSD", side: "SHORT", notionalOrRiskUsd: 100, unrealizedPnlUsd: 1 },
      ],
      totalEquityRefUsd: 20_000,
      dailyRealizedPnlUsd: 0,
      dailyUnrealizedPnlUsd: 5,
      config: { dailyLossLimitPct: 3.0, maxCorrelatedPositions: 3, autoPauseOnTrip: true },
    });

    assert.equal(snap.hasCorrelationWarning, true);
    assert.equal(snap.correlatedWarningBucket, "CRYPTO");
    assert.equal(snap.totalOpenPositions, 4);
    const crypto = snap.buckets.find((b) => b.bucket === "CRYPTO");
    assert.ok(crypto);
    assert.equal(crypto.overLimit, true);
    assert.equal(crypto.longCount, 3);
    assert.equal(crypto.shortCount, 0);
  });

  it("computes UTC-day FVG drawdown from open unrealized and today's closed trades only", () => {
    const now = Date.UTC(2026, 11, 25, 14, 0, 0);
    const todayIso = new Date(now).toISOString();
    const yesterdayIso = new Date(now - 86_400_000).toISOString();

    const res = computeFvgDailyDrawdownPct(
      [
        {
          status: "CLOSED_SL",
          closedAtUtc: yesterdayIso,
          openedAtUtc: yesterdayIso,
          realizedUsd: -500, // ignored: yesterday
          unrealizedR: -1,
          riskUsd: 500,
        },
        {
          status: "CLOSED_SL",
          closedAtUtc: todayIso,
          openedAtUtc: todayIso,
          realizedUsd: -200, // included
          unrealizedR: -1,
          riskUsd: 200,
        },
        {
          status: "OPEN",
          closedAtUtc: null,
          openedAtUtc: todayIso,
          realizedUsd: null,
          unrealizedR: -0.5, // -50 USD unrealized
          riskUsd: 100,
        },
      ],
      10_000,
      now
    );

    assert.equal(res.dailyPnlUsd, -250);
    assert.equal(res.dailyDrawdownPct, 2.5);
  });
});
