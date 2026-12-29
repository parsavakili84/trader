import test from "node:test";
import assert from "node:assert/strict";
import {
  computePaperJournalAnalytics,
  fromPaperTrades,
  paperTradesToCsv,
  type JournalAnalyticsTrade,
} from "./paperPerformanceAnalytics";
import type { PaperTrade } from "./paperAndRisk";

function makeTrade(overrides: Partial<JournalAnalyticsTrade> & { id: string }): JournalAnalyticsTrade {
  return {
    symbol: "XAUUSD",
    timeframe: "15m",
    side: "LONG",
    status: "HIT_2R",
    isOpen: false,
    openedAtMs: 1_700_000_000_000,
    closedAtMs: 1_700_000_300_000,
    realizedR: 2,
    realizedUsd: 200,
    unrealizedR: 2,
    riskUsd: 100,
    ...overrides,
  };
}

test("computePaperJournalAnalytics handles empty list safely", () => {
  const res = computePaperJournalAnalytics([]);
  assert.equal(res.totalCount, 0);
  assert.equal(res.closedCount, 0);
  assert.equal(res.winRatePct, 0);
  assert.equal(res.profitFactor, 0);
  assert.equal(res.payoffRatio, 0);
  assert.equal(res.maxDrawdownR, 0);
  assert.equal(res.currentStreakType, "NONE");
  assert.equal(res.equityCurve.length, 1);
  assert.equal(res.equityCurve[0].cumR, 0);
});

test("computePaperJournalAnalytics computes profit factor, expectancy, drawdown, streaks, and directional split accurately", () => {
  const trades: JournalAnalyticsTrade[] = [
    // Chronological sequence: +2R (W), -1R (L), -1R (L), +1.5R (W), 0R (BE), +2.5R (W), plus 1 open trade
    makeTrade({ id: "t1", symbol: "XAUUSD", side: "LONG", closedAtMs: 1000, realizedR: 2.0, realizedUsd: 200 }),
    makeTrade({ id: "t2", symbol: "XAUUSD", side: "SHORT", closedAtMs: 2000, realizedR: -1.0, realizedUsd: -100, status: "HIT_SL" }),
    makeTrade({ id: "t3", symbol: "BTCUSDT", side: "SHORT", closedAtMs: 3000, realizedR: -1.0, realizedUsd: -100, status: "HIT_SL" }),
    makeTrade({ id: "t4", symbol: "BTCUSDT", side: "LONG", closedAtMs: 4000, realizedR: 1.5, realizedUsd: 150, status: "HIT_1_5R" }),
    makeTrade({ id: "t5", symbol: "EURUSD", side: "LONG", closedAtMs: 5000, realizedR: 0, realizedUsd: 0, status: "CLOSED_MANUAL" }),
    makeTrade({ id: "t6", symbol: "XAUUSD", side: "LONG", closedAtMs: 6000, realizedR: 2.5, realizedUsd: 250 }),
    makeTrade({ id: "t7", symbol: "XAUUSD", side: "LONG", isOpen: true, status: "OPEN", closedAtMs: null, realizedR: null, realizedUsd: null, unrealizedR: 0.75 }),
  ];

  const a = computePaperJournalAnalytics(trades, 3);

  assert.equal(a.totalCount, 7);
  assert.equal(a.openCount, 1);
  assert.equal(a.closedCount, 6);
  assert.equal(a.winsCount, 3);
  assert.equal(a.lossesCount, 2);
  assert.equal(a.breakevenCount, 1);

  assert.equal(a.winRatePct, 50);
  assert.equal(a.lossRatePct, 33.3);
  assert.equal(a.winLossCountRatio, 1.5);

  assert.equal(a.netR, 4);
  assert.equal(a.netUsd, 400);
  assert.equal(a.unrealizedR, 0.75);
  assert.equal(a.profitFactor, 3); // 600 / 200
  assert.equal(a.avgWinR, 2); // (2 + 1.5 + 2.5) / 3
  assert.equal(a.avgLossR, -1);
  assert.equal(a.payoffRatio, 2);
  assert.equal(a.expectancyR, 0.67); // 4 / 6
  assert.equal(a.bestTradeR, 2.5);
  assert.equal(a.worstTradeR, -1);

  // Peak was +2R after t1, dipped to 0R after t3 => Max DD = 2.0R ($200)
  assert.equal(a.maxDrawdownR, 2);
  assert.equal(a.maxDrawdownUsd, 200);
  assert.equal(a.recoveryFactor, 2); // 4 / 2

  // Streaks: W(1), L(1), L(2), W(1), FLAT(1), W(1)
  assert.equal(a.maxWinStreak, 1);
  assert.equal(a.maxLossStreak, 2);
  assert.equal(a.currentStreakType, "WIN");
  assert.equal(a.currentStreakCount, 1);

  // Long vs Short breakdown
  assert.equal(a.longStats.closedCount, 4);
  assert.equal(a.longStats.winsCount, 3);
  assert.equal(a.longStats.lossesCount, 0);
  assert.equal(a.longStats.breakevenCount, 1);
  assert.equal(a.longStats.winRatePct, 75);
  assert.equal(a.longStats.profitFactor, null); // infinite

  assert.equal(a.shortStats.closedCount, 2);
  assert.equal(a.shortStats.winsCount, 0);
  assert.equal(a.shortStats.lossesCount, 2);
  assert.equal(a.shortStats.winRatePct, 0);
  assert.equal(a.shortStats.netR, -2);

  // Symbol breakdown sorted by closed count
  assert.equal(a.bySymbol[0].symbol, "XAUUSD");
  assert.equal(a.bySymbol[0].closedCount, 3);
  assert.equal(a.bySymbol[0].netR, 3.5);

  // Equity curve includes baseline + 6 closed points
  assert.equal(a.equityCurve.length, 7);
  assert.equal(a.equityCurve[3].cumR, 0);
  assert.equal(a.equityCurve[3].drawdownR, -2);
  assert.equal(a.equityCurve[6].cumR, 4);

  // Rolling win rate points
  assert.equal(a.rollingWinRate.length, 6);
  assert.equal(a.rollingWinRate[5].cumWinRatePct, 50);
  // Last 3 trades: t4 (W), t5 (BE/non-win), t6 (W) => 2/3 = 66.7%
  assert.equal(a.rollingWinRate[5].rollingWinRatePct, 66.7);

  // R-distribution buckets sum to closed count
  const bucketTotal = a.rDistribution.reduce((sum, b) => sum + b.count, 0);
  assert.equal(bucketTotal, 6);
  assert.equal(a.rDistribution.find((b) => b.id === "deep_loss")?.count, 2);
  assert.equal(a.rDistribution.find((b) => b.id === "flat")?.count, 1);
  assert.equal(a.rDistribution.find((b) => b.id === "med_win")?.count, 2); // +1.5R and +2.0R
  assert.equal(a.rDistribution.find((b) => b.id === "big_win")?.count, 1); // +2.5R
});

test("fromPaperTrades adapter and paperTradesToCsv preserve fields cleanly", () => {
  const raw: PaperTrade[] = [
    {
      id: "pt_1",
      dedupKey: "XAUUSD:15m:BUY:100",
      symbol: "XAUUSD",
      timeframe: "15m",
      direction: "BUY",
      strength: "STRONG",
      openedAtUtc: "2026-01-01T10:00:00.000Z",
      openedBarTime: 1767261600,
      entryPrice: 2700,
      stopLossPrice: 2690,
      target1_5R: 2715,
      target2R: 2720,
      riskUsd: 100,
      lotSize: 0.1,
      units: 10,
      unitLabel: "lot",
      currentPrice: 2720,
      unrealizedR: 2,
      status: "HIT_2R",
      closedAtUtc: "2026-01-01T11:00:00.000Z",
      realizedR: 2,
      realizedUsd: 200,
    },
  ];
  const adapted = fromPaperTrades(raw);
  assert.equal(adapted[0].side, "LONG");
  assert.equal(adapted[0].isOpen, false);

  const csv = paperTradesToCsv(raw);
  assert.ok(csv.includes("XAUUSD,15m,BUY,HIT_2R"));
  assert.ok(csv.includes(",2,200,2"));
});
