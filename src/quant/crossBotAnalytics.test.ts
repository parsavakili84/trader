import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildCrossBotAnalytics, formatUnifiedJournalCsv } from "./crossBotAnalytics";
import { DEFAULT_FVG_BOT_CONFIG } from "./fvgBotStrategy";
import type { FvgStateDto } from "../lib/fvgApi";

describe("crossBotAnalytics", () => {
  it("normalizes bot equity curves, aggregates FVG setup tags, and merges unified journal", () => {
    const fvgState: FvgStateDto = {
      ownerId: "u1",
      storageBackend: "turso",
      dirty: false,
      config: { ...DEFAULT_FVG_BOT_CONFIG, accountBalanceUsd: 10_000 },
      watchlistSymbols: ["BTCUSDT"],
      timeframe: "1h",
      recentEvents: [],
      symbolSummaries: {},
      lastTickAtUtc: null,
      lastTickDurationMs: 0,
      lastTickError: null,
      totalTicks: 5,
      updatedAtUtc: "2026-12-25T10:00:00.000Z",
      paperTrades: [
        {
          id: "t1",
          symbol: "BTCUSDT",
          timeframe: "1h",
          zoneId: "z1",
          side: "LONG",
          entryMode: "CE_50",
          entryPrice: 90_000,
          stopPrice: 89_000,
          tp1Price: 91_200,
          tp2Price: 92_200,
          tp3Price: 93_500,
          currentPrice: 92_200,
          riskUsd: 100,
          lotSize: 0.1,
          unitLabel: "BTC",
          openedAtUtc: "2026-12-24T10:00:00.000Z",
          openedBarTime: 1,
          closedAtUtc: "2026-12-24T14:00:00.000Z",
          status: "HIT_TP2",
          tp1Taken: true,
          unrealizedR: 2.2,
          realizedR: 2.2,
          realizedUsd: 220,
          tags: ["HTF_ALIGNED", "NY_SESSION"],
          note: "Clean displacement, held CE",
        },
        {
          id: "t2",
          symbol: "ETHUSDT",
          timeframe: "1h",
          zoneId: "z2",
          side: "SHORT",
          entryMode: "CE_50",
          entryPrice: 3_000,
          stopPrice: 3_050,
          tp1Price: 2_940,
          tp2Price: 2_890,
          tp3Price: 2_825,
          currentPrice: 3_050,
          riskUsd: 100,
          lotSize: 2,
          unitLabel: "ETH",
          openedAtUtc: "2026-12-25T08:00:00.000Z",
          openedBarTime: 2,
          closedAtUtc: "2026-12-25T09:00:00.000Z",
          status: "HIT_SL",
          tp1Taken: false,
          unrealizedR: -1,
          realizedR: -1,
          realizedUsd: -100,
          tags: [],
          note: "",
        },
      ],
    };

    const bundle = buildCrossBotAnalytics({
      aatStatus: null,
      arenaState: null,
      fvgState,
    });

    const fvg = bundle.series.find((s) => s.source === "FVG");
    assert.ok(fvg);
    assert.equal(fvg.closedTrades, 2);
    assert.equal(fvg.winRatePct, 50);
    assert.equal(fvg.netPnlUsd, 120);
    assert.equal(fvg.netReturnPct, 1.2);
    assert.equal(fvg.points[0].returnPct, 0);
    assert.equal(fvg.points[fvg.points.length - 1].returnPct, 1.2);
    assert.equal(fvg.profitFactor, 2.2);

    const htfTag = bundle.tagStats.find((t) => t.tag === "HTF_ALIGNED");
    assert.ok(htfTag);
    assert.equal(htfTag.winRatePct, 100);
    assert.equal(htfTag.netR, 2.2);

    const untagged = bundle.tagStats.find((t) => t.tag === "UNTAGGED");
    assert.ok(untagged);
    assert.equal(untagged.winRatePct, 0);
    assert.equal(untagged.netR, -1);

    assert.equal(bundle.journal.length, 2);
    assert.equal(bundle.journal[0].symbol, "ETHUSDT"); // sorted newest first

    const csv = formatUnifiedJournalCsv(bundle.journal);
    assert.ok(csv.includes('"Clean displacement, held CE"'));
    assert.ok(csv.includes("HTF_ALIGNED|NY_SESSION"));
  });

  it("handles all-null bot payloads safely", () => {
    const bundle = buildCrossBotAnalytics({
      aatStatus: null,
      arenaState: null,
      fvgState: null,
    });
    assert.equal(bundle.series.length, 3);
    assert.equal(bundle.tagStats.length, 0);
    assert.equal(bundle.journal.length, 0);
  });
});
