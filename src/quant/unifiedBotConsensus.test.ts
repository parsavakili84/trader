import test from "node:test";
import assert from "node:assert/strict";
import { analyzeMarket } from "./engine";
import { generateMultiRegimeSyntheticBars } from "./syntheticData";
import { synthesizeExecutiveVerdict } from "./executiveVerdict";
import {
  formatTradePlanClipboardText,
  resolveArenaProfileForSymbol,
  symbolsMatchForConsensus,
  synthesizeUnifiedBotConsensus,
} from "./unifiedBotConsensus";
import type { ArenaStatePayload } from "./arenaTypes";
import type { FvgStateDto } from "../lib/fvgApi";
import type { AatStatusPayload } from "../aat/types";

function makeMinimalSnapshot(symbol = "XAUUSD") {
  const rawBars = generateMultiRegimeSyntheticBars(symbol, "1h", 260);
  return analyzeMarket({
    symbol,
    timeframe: "1h",
    rawBars,
    dataSource: "demo",
    venueUsed: "Simulated",
    skipRlSave: true,
  });
}

test("symbolsMatchForConsensus equates gold symbols and resolves correct Arena profile", () => {
  assert.equal(symbolsMatchForConsensus("XAUUSD", "PAXGUSDT"), true);
  assert.equal(symbolsMatchForConsensus("BTCUSDT", "BTC-USD"), true);
  assert.equal(symbolsMatchForConsensus("EURUSD", "GBPUSD"), false);

  assert.equal(resolveArenaProfileForSymbol("XAUUSD"), "gold");
  assert.equal(resolveArenaProfileForSymbol("BTCUSDT"), "crypto");
  assert.equal(resolveArenaProfileForSymbol("EURUSD"), "forex");
});

test("synthesizeUnifiedBotConsensus produces STRONG_BUY with coherent Entry < TP1 < TP2 and SL < Entry when bots agree bullish", () => {
  const snapshot = makeMinimalSnapshot("XAUUSD");
  const spot = snapshot.bars[snapshot.bars.length - 1].close;
  const execVerdict = {
    ...synthesizeExecutiveVerdict({ snapshot, confluence: null, macro: null }),
    action: "BUY" as const,
    strength: "STRONG_BUY" as const,
    confidenceScore: 84,
    badgeLabelEn: "STRONG BUY",
    badgeLabelFa: "خرید قوی",
    numericLevels: {
      entryAnchor: spot,
      zoneLow: spot - 3,
      zoneHigh: spot + 3,
      invalidationLevel: spot - 15,
      target1_5R: spot + 22.5,
      target2R: spot + 30,
    },
  };

  const mockArena = {
    profileId: "gold",
    generation: 3,
    championId: "champ-1",
    config: { symbols: ["XAUUSD"] },
    agents: [
      {
        id: "champ-1",
        isChampion: true,
        status: "ACTIVE",
        genome: { styleTag: "TREND" },
        openPositions: [
          {
            symbol: "XAUUSD",
            executionSymbol: "XAUUSD",
            side: "LONG",
            entryPrice: spot,
            stopPrice: spot - 14,
            takeProfitPrice: spot + 28,
          },
        ],
        lastInspection: null,
      },
      {
        id: "apex-8",
        isChampion: false,
        status: "ACTIVE",
        genome: { styleTag: "APEX_FEARLESS" },
        openPositions: [
          {
            symbol: "PAXGUSDT",
            executionSymbol: "PAXGUSDT",
            side: "LONG",
            entryPrice: spot,
            stopPrice: spot - 12,
            takeProfitPrice: spot + 30,
          },
        ],
        lastInspection: null,
      },
    ],
  } as unknown as ArenaStatePayload;

  const mockFvg = {
    paperTrades: [],
    symbolSummaries: {
      XAUUSD: {
        symbol: "XAUUSD",
        timeframe: "1h",
        spotPrice: spot,
        activeBullZones: 2,
        activeBearZones: 0,
        combinedHtfBias: "BULLISH",
        triggeredPlan: {
          side: "LONG",
          entryPrice: spot,
          stopPrice: spot - 12,
          tp1Price: spot + 18,
          tp2Price: spot + 30,
        },
        topActivePlan: null,
      },
    },
  } as unknown as FvgStateDto;

  const mockAat = {
    agentPaused: false,
    config: { assets: ["BTCUSDT", "ETHUSDT"] },
    positions: [],
    latestDecisions: [],
  } as unknown as AatStatusPayload;

  const consensus = synthesizeUnifiedBotConsensus({
    snapshot,
    executiveVerdict: execVerdict,
    confluence: null,
    arenaState: mockArena,
    fvgState: mockFvg,
    mirzaSummary: null,
    aatStatus: mockAat,
    riskSettings: { accountBalanceUsd: 10000, riskPctOverride: null, autoTrackEnabled: true },
  });

  assert.equal(consensus.action, "BUY");
  assert.equal(consensus.strength, "STRONG_BUY");
  assert.ok(consensus.netScore >= 50);
  assert.ok(consensus.tradePlan !== null);
  assert.ok(consensus.tradePlan!.stopLoss < consensus.tradePlan!.entry);
  assert.ok(consensus.tradePlan!.entry < consensus.tradePlan!.tp1);
  assert.ok(consensus.tradePlan!.tp1 < consensus.tradePlan!.tp2);
  assert.ok((consensus.tradePlan!.positionRisk?.riskUsd ?? 0) > 0);
  // AAT does not watch XAUUSD, so it must be marked unavailable rather than diluting consensus
  const aatVote = consensus.votes.find((v) => v.id === "AAT");
  assert.equal(aatVote?.available, false);

  const ticketEn = formatTradePlanClipboardText(consensus, "en");
  assert.ok(ticketEn.includes("XAUUSD"));
  assert.ok(ticketEn.includes("Entry:"));
});

test("synthesizeUnifiedBotConsensus enforces WAIT_HAZARD during high-impact USD news blackout", () => {
  const snapshot = makeMinimalSnapshot("XAUUSD");
  const execVerdict = synthesizeExecutiveVerdict({ snapshot, confluence: null, macro: null });

  const consensus = synthesizeUnifiedBotConsensus({
    snapshot,
    executiveVerdict: execVerdict,
    confluence: {
      score: 80,
      direction: "BULLISH",
      tier: "HIGH_CONVICTION",
      weekendGapRisk: false,
      blackout: {
        inCautionWindow: true,
        windowMinutes: 45,
        activeEvent: null,
        minutesToEvent: 10,
        upcomingEvents: [],
        sourceLabel: "USD Calendar",
      },
    } as never,
    arenaState: null,
    fvgState: null,
    mirzaSummary: null,
    aatStatus: null,
  });

  assert.equal(consensus.action, "WAIT");
  assert.equal(consensus.strength, "WAIT_HAZARD");
  assert.equal(consensus.isHardHazard, true);
  assert.equal(consensus.tradePlan, null);
});

test("synthesizeUnifiedBotConsensus includes Alpha Zoo vote and auto-trims position size in FUSED correlation regime", () => {
  const snapshot = makeMinimalSnapshot("XAUUSD");
  const spot = snapshot.bars[snapshot.bars.length - 1].close;
  const execVerdict = {
    ...synthesizeExecutiveVerdict({ snapshot, confluence: null, macro: null }),
    action: "BUY" as const,
    strength: "STRONG_BUY" as const,
    confidenceScore: 86,
    badgeLabelEn: "STRONG BUY",
    badgeLabelFa: "خرید قوی",
    numericLevels: {
      entryAnchor: spot,
      zoneLow: spot - 3,
      zoneHigh: spot + 3,
      invalidationLevel: spot - 15,
      target1_5R: spot + 22.5,
      target2R: spot + 30,
    },
  };

  // Derive active returns and clone them into two sibling watchlist symbols to guarantee FUSED correlation (rho = 1.0)
  const activeReturns: number[] = [];
  for (let i = Math.max(1, snapshot.bars.length - 60); i < snapshot.bars.length; i++) {
    activeReturns.push((snapshot.bars[i].close - snapshot.bars[i - 1].close) / snapshot.bars[i - 1].close);
  }
  const makeRow = (symbol: string, returns: number[]) => ({
    symbol,
    timeframe: "1h" as const,
    price: spot,
    changePct: 1.2,
    action: "BUY" as const,
    strength: "MODERATE_BUY" as const,
    confidenceScore: 70,
    regime: "TRENDING_BULL" as const,
    lowLiqChop: false,
    rsi14: 58,
    rvol: 1.2,
    dataSource: "demo" as const,
    venueUsed: "Sim",
    updatedAtUtc: new Date().toISOString(),
    recentReturns: returns,
  });

  const fusedWatchlist = {
    PAXGUSDT: makeRow("PAXGUSDT", activeReturns.map((r) => r * 1.01)),
    BTCUSDT: makeRow("BTCUSDT", activeReturns.map((r) => r * 0.99)),
  };

  const consensus = synthesizeUnifiedBotConsensus({
    snapshot,
    executiveVerdict: execVerdict,
    confluence: null,
    arenaState: null,
    fvgState: {
      paperTrades: [],
      symbolSummaries: {
        XAUUSD: {
          symbol: "XAUUSD",
          timeframe: "1h",
          spotPrice: spot,
          activeBullZones: 2,
          activeBearZones: 0,
          combinedHtfBias: "BULLISH",
          triggeredPlan: {
            side: "LONG",
            entryPrice: spot,
            stopPrice: spot - 12,
            tp1Price: spot + 18,
            tp2Price: spot + 30,
          },
          topActivePlan: null,
        },
      },
    } as unknown as FvgStateDto,
    mirzaSummary: null,
    aatStatus: null,
    riskSettings: { accountBalanceUsd: 10000, riskPctOverride: 1.0, autoTrackEnabled: true },
    watchlistRows: fusedWatchlist,
  });

  const alphaVote = consensus.votes.find((v) => v.id === "ALPHA_ZOO");
  assert.ok(alphaVote && alphaVote.available, "Alpha Zoo vote should be present and active");
  assert.equal(consensus.quantGuard.correlationState, "FUSED");
  assert.equal(consensus.quantGuard.trimmed, true);
  assert.ok(
    consensus.quantGuard.effectiveRiskPct < 1.0,
    `Expected trimmed risk < 1.0%, got ${consensus.quantGuard.effectiveRiskPct}`
  );
  assert.ok(
    (consensus.tradePlan?.positionRisk?.riskUsd ?? 999) < 100,
    `Expected auto-trimmed USD risk < $100, got ${consensus.tradePlan?.positionRisk?.riskUsd}`
  );
  assert.ok(consensus.quantGuard.alertsEn.length > 0 && consensus.quantGuard.alertsFa.length > 0);
});
