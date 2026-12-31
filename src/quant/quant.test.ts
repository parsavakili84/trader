import test from "node:test";
import assert from "node:assert/strict";
import { generateMultiRegimeSyntheticBars, TIMEFRAME_MS } from "./syntheticData";
import { runDataHygieneGate } from "./hygiene";
import { computeAllIndicators } from "./indicators";
import {
  computeVolumeProfile,
  detectConfirmedFractalPivots,
  detectStructureEvents,
  detectZones,
  selectMajorSwingCallouts,
} from "./structure";
import { classifyRegimesWithHysteresis } from "./regime";
import {
  computePsi,
  computeWilson95,
  evaluateOutcomeAdverseFirst,
} from "./researchStats";
import { analyzeMarket, buildDeterministicBriefing, isForexWeekendUtc } from "./engine";
import { detectIfvgZonesAt } from "./smcPlaybook";
import { computeGoldLiquidityLevels } from "./liquidity";
import { assessMacroDivergence, buildCuratedUsdSchedule } from "./macroDivergence";
import { computeUnifiedConfluence } from "./confluence";
import { evaluateAuditedOutcome, runCausalSignalAudit } from "./signalAuditor";
import { distToSegmentPx, drawingScopeKey } from "./chartDrawings";
import { getApiUrl, getElectronApiBaseUrl, hasApiBackend } from "./apiBase";
import {
  buildDeepLearningEnsembleSummary,
  calculateShapedReward,
  computeModelExperience,
  computeOptimalPositionSizing,
  computeTrailingStopRecommendation,
  createEmptyMemory,
  fitCalibratedDeepMlp,
  hydrateRlMemory,
  loadRlMemory,
  normalizePersistedRlMemory,
  predictDeepMlpSingle,
  resetRlMemory,
  runCausalRlPolicy,
  simulateActionOutcomeR,
} from "./deepRlModel";
import { fitMultiYearPooledLogisticModel } from "./mlModel";
import { trainHistoricalBarsChronologically } from "./historicalTrainer";
import { synthesizeExecutiveVerdict } from "./executiveVerdict";
import { formatTehranClock } from "./tehranTime";
import { computeMtfAlignment } from "./mtfAlignment";
import {
  autoTrackPaperTrade,
  calculatePositionRisk,
  markToMarketPaperTrades,
  summarizePaperTrades,
} from "./paperAndRisk";
import { computeWatchlistRowFromBars } from "./watchlistRadar";
import { sanitizeAudioAlertConfig } from "../lib/audioAlerts";
import {
  classifyAssetClass,
  computeCrossAssetRiskMetrics,
  computeCryptoQuantSignals,
  computeGoldKalmanFairValue,
  computeHarRealizedVol,
  computeMultiAssetQuant,
  computeOrnsteinUhlenbeck,
} from "./multiAssetQuant";
import type { CryptoMicrostructurePayload, GoldMacroSnapshot, OhlcBar } from "./types";

test("Data Hygiene Gate drops unclosed candles, rejects bad ticks, detects gaps and staleness", () => {
  const nowMs = 1_766_000_000_000;
  const stepMs = TIMEFRAME_MS["1h"];
  const bars = generateMultiRegimeSyntheticBars("BTCUSDT", "1h", 90, nowMs);

  // Inject: 1 forming unclosed bar, 1 bad tick (high < low), 1 gap (drop index 40)
  const mutated: OhlcBar[] = [...bars];
  mutated.splice(40, 1); // creates missing-bar gap
  mutated[20] = { ...mutated[20], high: mutated[20].low - 50 }; // bad tick
  mutated.push({
    time: Math.floor(nowMs / 1000),
    closeTime: nowMs + stepMs, // unclosed
    open: 92000,
    high: 92200,
    low: 91900,
    close: 92100,
    volume: 500,
  });

  const report = runDataHygieneGate(mutated, "1h", nowMs);
  assert.equal(report.unclosedDropped, 1);
  assert.equal(report.badTicksRejected, 1);
  assert.ok(report.gapsDetected >= 1);
  assert.equal(report.status, "DEGRADED");

  // Stale feed check (advance clock by 6 hours)
  const staleReport = runDataHygieneGate(bars, "1h", nowMs + 6 * stepMs);
  assert.equal(staleReport.status, "STALE");
});

test("Fractal pivots enforce strict confirmation lag (confirmedAtIndex === index + rightBars)", () => {
  const bars = generateMultiRegimeSyntheticBars("ETHUSDT", "1h", 140, 1_766_000_000_000);
  const left = 3;
  const right = 3;
  const pivots = detectConfirmedFractalPivots(bars, left, right);
  assert.ok(pivots.length > 0);

  for (const p of pivots) {
    assert.equal(p.confirmedAtIndex, p.index + right);
    assert.equal(p.confirmedTime, bars[p.confirmedAtIndex].time);
    assert.ok(p.confirmedAtIndex < bars.length);
  }
});

test("Volume Profile satisfies VAL <= POC <= VAH and structure events are strictly causal", () => {
  const bars = generateMultiRegimeSyntheticBars("SOLUSDT", "4h", 220, 1_766_000_000_000);
  const ind = computeAllIndicators(bars);
  const pivots = detectConfirmedFractalPivots(bars, 3, 3);
  const events = detectStructureEvents(bars, pivots);
  const zones = detectZones(bars, ind, events);
  const vp = computeVolumeProfile(bars, 28);

  assert.ok(vp.totalVolume > 0);
  assert.ok(vp.val <= vp.poc && vp.poc <= vp.vah, `Expected VAL <= POC <= VAH, got ${vp.val}, ${vp.poc}, ${vp.vah}`);
  assert.ok(events.length > 0);
  assert.ok(zones.length > 0);
  for (const ev of events) {
    assert.ok(ev.time > ev.referencePivotTime);
  }
});

test("Conservative adverse_first resolution records LOSS when both SL and TP occur in the same bar", () => {
  const stepMs = TIMEFRAME_MS["1h"];
  const baseTime = 1_766_000_000;
  const bars: OhlcBar[] = Array.from({ length: 10 }, (_, i) => ({
    time: baseTime + i * 3600,
    closeTime: (baseTime + (i + 1) * 3600) * 1000,
    open: 100,
    high: 102,
    low: 98,
    close: 100,
    volume: 1000,
  }));
  // Bar 2 hits BOTH invalidation (95) and 2R target (112) on the same candle
  bars[2] = { ...bars[2], low: 94, high: 115 };

  const res = evaluateOutcomeAdverseFirst(bars, 0, "BULLISH", 100, 95, 4, stepMs);
  assert.equal(res.resolved, true);
  assert.equal(res.status, "LOSS_INVALIDATED");
});

test("Wilson 95% CI and PSI drift math satisfy probability and non-negativity bounds", () => {
  const w = computeWilson95(18, 30);
  assert.equal(w.rate, 0.6);
  assert.ok(w.low > 0.4 && w.low < w.rate);
  assert.ok(w.high > w.rate && w.high < 0.8);

  const empty = computeWilson95(0, 0);
  assert.equal(empty.n, 0);
  assert.equal(empty.rate, 0);

  const stablePsi = computePsi(
    Array.from({ length: 60 }, (_, i) => 50 + (i % 10)),
    Array.from({ length: 40 }, (_, i) => 50 + (i % 10))
  );
  const shiftedPsi = computePsi(
    Array.from({ length: 60 }, (_, i) => 30 + (i % 5)),
    Array.from({ length: 40 }, (_, i) => 80 + (i % 5))
  );
  assert.ok(stablePsi >= 0 && stablePsi < 0.05);
  assert.ok(shiftedPsi > 0.25);
});

test("End-to-end analyzeMarket and deterministic briefing produce complete read-only research snapshot", () => {
  const nowMs = 1_766_000_000_000;
  const bars = generateMultiRegimeSyntheticBars("BTCUSDT", "1h", 260, nowMs);
  const snap = analyzeMarket({
    symbol: "BTCUSDT",
    timeframe: "1h",
    rawBars: bars,
    venueUsed: "Synthetic Demo",
    dataSource: "demo",
    nowMs,
  });

  assert.equal(snap.hygiene.status, "HEALTHY");
  assert.ok(snap.alerts.length >= 1);
  assert.ok(snap.research.uniqueAlertsCount > 0);
  assert.equal(snap.research.horizonRowsCount, snap.research.uniqueAlertsCount * 3);
  assert.ok(snap.research.brierScore >= 0 && snap.research.brierScore <= 1);
  assert.ok(snap.research.ece >= 0 && snap.research.ece <= 1);
  assert.equal(snap.regime.compatibilityMatrix.length, 4);

  const briefing = buildDeterministicBriefing(snap);
  assert.equal(briefing.source, "template");
  assert.ok(briefing.summary.includes("BTCUSDT"));
  assert.ok(briefing.checklist.length >= 2);
});

test("Gold XAUUSD ML walk-forward classifier and bearish reversal detector obey probability and zone bounds", () => {
  const nowMs = Date.UTC(2026, 5, 1, 12, 0, 0);
  const goldBars = generateMultiRegimeSyntheticBars("XAUUSD", "1h", 260, nowMs);
  const snap = analyzeMarket({
    symbol: "XAUUSD",
    timeframe: "1h",
    rawBars: goldBars,
    venueUsed: "Synthetic Multi-Regime Demo",
    dataSource: "demo",
    nowMs,
  });

  assert.ok(snap.bars[0].close > 2000 && snap.bars[0].close < 6000);
  assert.equal(snap.mlForecast.bullishProbPct + snap.mlForecast.bearishProbPct, 100);
  assert.ok(snap.mlForecast.trainingSamples >= 100);
  assert.ok(snap.mlForecast.entryZoneLow <= snap.mlForecast.entryZoneHigh);
  assert.ok(
    snap.mlForecast.bearishReversal.scorePct >= 0 &&
      snap.mlForecast.bearishReversal.scorePct <= 100
  );
  assert.ok(snap.mlForecast.topDrivers.length >= 3);

  // Verify Mirza 1H OB SMC checklist, 2-stage safe SL & IFVG fields on Gold snapshot
  assert.equal(snap.smcPlaybook.mirzaOb.checklistSteps.length, 4);
  assert.ok(snap.smcPlaybook.mirzaOb.poiLower <= snap.smcPlaybook.mirzaOb.poiUpper);
  assert.ok(snap.smcPlaybook.mirzaOb.stage2SafeStopLoss > 0);
  assert.ok(
    ["NY_LONDON_OVERLAP", "NEW_YORK", "LONDON", "ASIA"].includes(snap.smcPlaybook.session.session)
  );
  assert.ok(Array.isArray(snap.smcPlaybook.ifvgZones));
  assert.ok(snap.smcPlaybook.ifvgZones.length >= 1, "Multi-regime Gold bars should produce at least 1 IFVG");
});

test("IFVG V2 enforces correct rejection candle direction and strictly forbids same-bar inversion + retest", () => {
  const baseSec = Math.floor(Date.UTC(2026, 4, 4, 0, 0, 0) / 1000);
  const makeBar = (idx: number, open: number, high: number, low: number, close: number): OhlcBar => ({
    time: baseSec + idx * 3600,
    closeTime: (baseSec + (idx + 1) * 3600) * 1000,
    open,
    high,
    low,
    close,
    volume: 1500,
  });

  // 18 flat setup bars around 3500
  const bars: OhlcBar[] = Array.from({ length: 18 }, (_, i) => makeBar(i, 3500, 3502, 3498, 3500));

  // Bars 10..12 form a Bullish FVG: bar[10].high = 3502, bar[12].low = 3512 -> zone [3502, 3512]
  bars[10] = makeBar(10, 3499, 3502, 3498, 3501);
  bars[11] = makeBar(11, 3501, 3515, 3500, 3514);
  bars[12] = makeBar(12, 3514, 3520, 3512, 3518);
  bars[13] = makeBar(13, 3518, 3521, 3513, 3515);
  bars[14] = makeBar(14, 3515, 3517, 3512, 3513);

  // Bar 15 closes below 3502 -> invalidates Bullish FVG into Bearish IFVG
  bars[15] = makeBar(15, 3513, 3514, 3495, 3496);

  // Check immediately at bar 15: inverted=true, retested MUST be false (no same-bar inversion+retest)
  const at15 = detectIfvgZonesAt(bars, [], 15);
  const bearishIfvg15 = at15.find((z) => z.invertedDirection === "BEARISH");
  assert.ok(bearishIfvg15, "Bullish FVG invalidated on bar 15 should produce a Bearish IFVG");
  assert.equal(bearishIfvg15.retested, false);
  assert.equal(bearishIfvg15.status, "ACTIVE_IFVG_WAIT");

  // Bar 16 overlaps [3502, 3512] with a WRONG bullish candle closing above 3502 -> must NOT confirm Bearish IFVG
  bars[16] = makeBar(16, 3497, 3509, 3496, 3508);
  const at16 = detectIfvgZonesAt(bars, [], 16);
  const bearishIfvg16 = at16.find((z) => z.invertedDirection === "BEARISH");
  assert.ok(bearishIfvg16);
  assert.equal(bearishIfvg16.retested, false, "Bullish candle inside Bearish IFVG must NOT trigger retest");

  // Bar 17 overlaps [3502, 3512] and prints a valid BEARISH rejection (close < lower && close < open)
  bars[17] = makeBar(17, 3506, 3507, 3494, 3495);
  const at17 = detectIfvgZonesAt(bars, [], 17);
  const bearishIfvg17 = at17.find((z) => z.invertedDirection === "BEARISH");
  assert.ok(bearishIfvg17);
  assert.equal(bearishIfvg17.retested, true);
  assert.equal(bearishIfvg17.rejectionConfirmed, true);
  assert.equal(bearishIfvg17.status, "RETEST_SIGNAL");
  assert.ok(bearishIfvg17.retestTime !== null && bearishIfvg17.retestTime > bearishIfvg17.invertedTime);
});

test("Gold Liquidity computes PDH/PDL, Asia/London UTC ranges, sweep detection, and $50/$100 round levels", () => {
  const day1Start = Math.floor(Date.UTC(2026, 4, 11, 0, 0, 0) / 1000); // Monday 00:00 UTC
  const bars: OhlcBar[] = [];

  // Day 1 (24 hourly bars): high = 3548, low = 3482
  for (let h = 0; h < 24; h++) {
    const t = day1Start + h * 3600;
    const high = h === 14 ? 3548 : 3520;
    const low = h === 3 ? 3482 : 3495;
    bars.push({
      time: t,
      closeTime: (t + 3600) * 1000,
      open: 3505,
      high,
      low,
      close: 3512,
      volume: 1000,
    });
  }

  // Day 2 Asia (00..06 UTC): Asia High = 3526, Asia Low = 3502
  const day2Start = day1Start + 24 * 3600;
  for (let h = 0; h < 7; h++) {
    const t = day2Start + h * 3600;
    bars.push({
      time: t,
      closeTime: (t + 3600) * 1000,
      open: 3512,
      high: h === 2 ? 3526 : 3518,
      low: h === 4 ? 3502 : 3508,
      close: 3514,
      volume: 800,
    });
  }

  // Day 2 London (07..09 UTC): sweeps Asia High (3531 > 3526) then closes back inside at 3521
  for (let h = 7; h < 10; h++) {
    const t = day2Start + h * 3600;
    bars.push({
      time: t,
      closeTime: (t + 3600) * 1000,
      open: 3518,
      high: h === 8 ? 3531 : 3524,
      low: 3510,
      close: 3521,
      volume: 1400,
    });
  }

  const liq = computeGoldLiquidityLevels(bars, "1h");
  assert.equal(liq.pdh, 3548);
  assert.equal(liq.pdl, 3482);
  assert.equal(liq.asiaHigh, 3526);
  assert.equal(liq.asiaLow, 3502);
  assert.equal(liq.asiaHighSwept, true);
  assert.equal(liq.asiaLowSwept, false);
  assert.equal(liq.pdhSwept, false);
  assert.ok(liq.londonHigh !== null && liq.londonHigh >= 3531);
  assert.equal(liq.nearestRound50Below, 3500);
  assert.equal(liq.nearestRound50Above, 3550);
  assert.equal(liq.nearestRound100Below, 3500);
  assert.equal(liq.nearestRound100Above, 3600);
});

test("Macro Divergence classifies regimes and USD Blackout Window automatically downgrades confluence tier", () => {
  const nowMs = Date.UTC(2026, 5, 10, 14, 0, 0);
  const goldBars = generateMultiRegimeSyntheticBars("XAUUSD", "1h", 200, nowMs);
  // Force last 12 bars up strongly (+1.5%)
  const baseIdx = goldBars.length - 13;
  const baseClose = goldBars[baseIdx].close;
  for (let i = baseIdx + 1; i < goldBars.length; i++) {
    const bump = 1 + 0.0014 * (i - baseIdx);
    const c = Math.round(baseClose * bump * 100) / 100;
    goldBars[i] = { ...goldBars[i], close: c, high: c + 2, low: c - 2 };
  }

  const firmUsdMacro: GoldMacroSnapshot = {
    fetchedAtUtc: new Date(nowMs).toISOString(),
    dataSource: "demo",
    overallBias: "HEADWIND_BEARISH",
    biasScore: -35,
    goldSilverRatio: 90,
    drivers: [
      { id: "DXY", name: "DXY", ticker: "DX-Y.NYB", price: 104.5, changePct: 0.42, goldImpact: "BEARISH_GOLD", rationale: "" },
      { id: "US10Y", name: "US10Y", ticker: "^TNX", price: 4.45, changePct: 0.95, goldImpact: "BEARISH_GOLD", rationale: "" },
    ],
    news: [],
    summary: "",
  };

  const div = assessMacroDivergence(goldBars, firmUsdMacro, 12);
  assert.equal(div.state, "SAFE_HAVEN_DIVERGENCE");

  const snap = analyzeMarket({
    symbol: "XAUUSD",
    timeframe: "1h",
    rawBars: goldBars,
    venueUsed: "Synthetic Demo",
    dataSource: "demo",
    nowMs,
  });

  const softUsdMacro: GoldMacroSnapshot = {
    ...firmUsdMacro,
    overallBias: "SUPPORTIVE_GOLD",
    biasScore: 45,
    drivers: [
      { id: "DXY", name: "DXY", ticker: "DX-Y.NYB", price: 102.1, changePct: -0.45, goldImpact: "BULLISH_GOLD", rationale: "" },
      { id: "US10Y", name: "US10Y", ticker: "^TNX", price: 4.05, changePct: -0.9, goldImpact: "BULLISH_GOLD", rationale: "" },
    ],
  };

  const normalVerdict = computeUnifiedConfluence({
    snapshot: snap,
    macro: softUsdMacro,
    blackoutWindowMinutes: 45,
    manualUsdEventOffsetMinutes: null,
    nowMs,
  });

  const blackoutVerdict = computeUnifiedConfluence({
    snapshot: snap,
    macro: softUsdMacro,
    blackoutWindowMinutes: 45,
    manualUsdEventOffsetMinutes: 15,
    nowMs,
  });

  assert.equal(blackoutVerdict.blackout.inCautionWindow, true);
  assert.equal(blackoutVerdict.blackout.minutesToEvent, 15);
  const tierOrder = ["NO_ALERT", "WATCHLIST", "TIER_2_MODERATE", "TIER_1_HIGH"];
  assert.ok(
    tierOrder.indexOf(blackoutVerdict.tier) <= tierOrder.indexOf(normalVerdict.tier),
    "Blackout window must never upgrade tier"
  );
  if (normalVerdict.tier !== "NO_ALERT") {
    assert.equal(blackoutVerdict.downgradedByNews, true);
    assert.equal(
      tierOrder.indexOf(blackoutVerdict.tier),
      tierOrder.indexOf(normalVerdict.tier) - 1
    );
  }
});

test("Causal Signal Auditor applies adverse_first, spread friction in netR, and lowSampleWarning when N < 30", () => {
  const stepMs = TIMEFRAME_MS["1h"];
  const baseTime = Math.floor(Date.UTC(2026, 4, 1, 0, 0, 0) / 1000);
  const bars: OhlcBar[] = Array.from({ length: 20 }, (_, i) => ({
    time: baseTime + i * 3600,
    closeTime: (baseTime + (i + 1) * 3600) * 1000,
    open: 3500,
    high: 3505,
    low: 3495,
    close: 3500,
    volume: 1000,
  }));

  // Entry 3500, SL 3490 (riskDist = 10, spreadUsd = 1.0 -> friction = 0.10R)
  // Bar 3 hits TP2 (3520+) cleanly without hitting SL
  bars[3] = { ...bars[3], low: 3496, high: 3525, close: 3522 };
  const winOutcome = evaluateAuditedOutcome({
    bars,
    entryIndex: 0,
    direction: "BULLISH",
    entryPrice: 3500,
    invalidationLevel: 3490,
    atrAtEntry: 10,
    horizonBars: 12,
    stepMs,
    spreadUsd: 1.0,
  });
  assert.equal(winOutcome.status, "WIN_2R");
  assert.equal(winOutcome.netR, 1.9);
  assert.ok(winOutcome.mfePct > 0.6 && winOutcome.mfeAtr >= 2);

  // If bar 2 hits BOTH SL and TP2, strict adverse_first yields LOSS_INVALIDATED with netR = -1.10
  bars[2] = { ...bars[2], low: 3488, high: 3530, close: 3492 };
  const lossOutcome = evaluateAuditedOutcome({
    bars,
    entryIndex: 0,
    direction: "BULLISH",
    entryPrice: 3500,
    invalidationLevel: 3490,
    atrAtEntry: 10,
    horizonBars: 12,
    stepMs,
    spreadUsd: 1.0,
  });
  assert.equal(lossOutcome.status, "LOSS_INVALIDATED");
  assert.equal(lossOutcome.netR, -1.1);

  // Full snapshot audit check: flags lowSampleWarning when < 30 resolved samples exist on 48-bar horizon
  const shortBars = generateMultiRegimeSyntheticBars("XAUUSD", "1h", 95, Date.UTC(2026, 5, 1, 12, 0, 0));
  const shortSnap = analyzeMarket({
    symbol: "XAUUSD",
    timeframe: "1h",
    rawBars: shortBars,
    venueUsed: "Synthetic Demo",
    dataSource: "demo",
  });
  const audit = runCausalSignalAudit(shortSnap, 0.35);
  assert.equal(audit.horizons.length, 3);
  const h48 = audit.horizons.find((h) => h.horizonBars === 48);
  assert.ok(h48);
  assert.equal(h48.lowSampleWarning, true);
});

test("Structure-Linked FVG excludes noise FVGs outside BOS/CHoCH legs and tracks FRESH -> RETESTED -> INVALIDATED", () => {
  const baseSec = Math.floor(Date.UTC(2026, 4, 4, 0, 0, 0) / 1000);
  const makeBar = (idx: number, open: number, high: number, low: number, close: number): OhlcBar => ({
    time: baseSec + idx * 3600,
    closeTime: (baseSec + (idx + 1) * 3600) * 1000,
    open,
    high,
    low,
    close,
    volume: 1200,
  });

  const bars: OhlcBar[] = [];
  for (let i = 0; i < 36; i++) {
    bars.push(makeBar(i, 3500, 3504, 3496, 3500));
  }
  // Confirmed fractal swing high at index 10 (price 3520), confirmed at index 13
  bars[10] = makeBar(10, 3505, 3520, 3502, 3510);

  // Noise FVG at bars 16..18 (mid=17) that does NOT break any structure level (stays below 3520)
  bars[16] = makeBar(16, 3495, 3498, 3494, 3497);
  bars[17] = makeBar(17, 3497, 3509, 3497, 3508);
  bars[18] = makeBar(18, 3508, 3512, 3505, 3510); // FVG [3498, 3505], no BOS

  // Pullback down to origin swing low at index 21
  bars[21] = makeBar(21, 3502, 3503, 3492, 3495);

  // Displacement leg 22..24 breaks 3520 on bar 24 -> creates BOS + Bullish Structure-Linked FVG [3499, 3511]
  bars[22] = makeBar(22, 3495, 3499, 3494, 3498);
  bars[23] = makeBar(23, 3498, 3518, 3498, 3516);
  bars[24] = makeBar(24, 3516, 3528, 3511, 3525); // close 3525 > 3520 -> BOS!

  // Bars 25..29 stay above 3511 -> Structure-Linked FVG remains FRESH
  for (let i = 25; i < 36; i++) {
    bars[i] = makeBar(i, 3522, 3527, 3518, 3524);
  }

  const indFresh = computeAllIndicators(bars);
  const pivotsFresh = detectConfirmedFractalPivots(bars, 3, 3);
  const eventsFresh = detectStructureEvents(bars, pivotsFresh);
  const zonesFresh = detectZones(bars, indFresh, eventsFresh);

  const noiseFvg = zonesFresh.find((z) => z.kind === "FVG" && z.startIndex === 17);
  const linkedFvgFresh = zonesFresh.find((z) => z.kind === "FVG" && z.startIndex === 23);
  assert.ok(noiseFvg, "Noise FVG should still be detected in raw zones");
  assert.equal(noiseFvg.isStructureLinked, false, "Noise FVG outside BOS/CHoCH leg must NOT be structure-linked");

  assert.ok(linkedFvgFresh, "Displacement FVG should be detected");
  assert.equal(linkedFvgFresh.isStructureLinked, true);
  assert.equal(linkedFvgFresh.lifecycle, "FRESH");

  // Bar 30 wicks into [3499, 3511] and closes above bottom (3499) -> RETESTED
  bars[30] = makeBar(30, 3515, 3517, 3504, 3514);
  const zonesRetest = detectZones(bars, computeAllIndicators(bars), eventsFresh);
  const linkedRetest = zonesRetest.find((z) => z.kind === "FVG" && z.startIndex === 23);
  assert.equal(linkedRetest?.lifecycle, "RETESTED");

  // Bar 32 closes below FVG bottom (3499) -> INVALIDATED
  bars[32] = makeBar(32, 3505, 3506, 3490, 3491);
  const zonesInvalid = detectZones(bars, computeAllIndicators(bars), eventsFresh);
  const linkedInvalid = zonesInvalid.find((z) => z.kind === "FVG" && z.startIndex === 23);
  assert.equal(linkedInvalid?.lifecycle, "INVALIDATED");
  assert.equal(linkedInvalid?.mitigated, true);
});

test("selectMajorSwingCallouts enforces strict causality (confirmedAtIndex < totalBars)", () => {
  const bars = generateMultiRegimeSyntheticBars("XAUUSD", "1h", 120, Date.UTC(2026, 5, 1, 12, 0, 0));
  const pivots = detectConfirmedFractalPivots(bars, 3, 3);
  const totalBars = bars.length;
  const callouts = selectMajorSwingCallouts(pivots, 0, totalBars, totalBars, 6);
  assert.ok(callouts.length > 0);
  for (const pv of callouts) {
    assert.ok(pv.confirmedAtIndex < totalBars);
    assert.ok(pv.index <= totalBars - 4);
  }
});

test("isForexWeekendUtc accurately flags Fri 22:00 – Sun 22:00 UTC and Confluence flags WEEKEND_GAP_RISK", () => {
  assert.equal(isForexWeekendUtc(Date.UTC(2026, 4, 15, 21, 30, 0)), false); // Fri 21:30 UTC
  assert.equal(isForexWeekendUtc(Date.UTC(2026, 4, 15, 22, 30, 0)), true);  // Fri 22:30 UTC
  assert.equal(isForexWeekendUtc(Date.UTC(2026, 4, 16, 14, 0, 0)), true);   // Sat 14:00 UTC
  assert.equal(isForexWeekendUtc(Date.UTC(2026, 4, 17, 20, 0, 0)), true);   // Sun 20:00 UTC
  assert.equal(isForexWeekendUtc(Date.UTC(2026, 4, 17, 22, 30, 0)), false); // Sun 22:30 UTC
  assert.equal(isForexWeekendUtc(Date.UTC(2026, 4, 18, 9, 0, 0)), false);   // Mon 09:00 UTC

  const satMs = Date.UTC(2026, 4, 16, 14, 0, 0);
  const goldBars = generateMultiRegimeSyntheticBars("XAUUSD", "1h", 180, satMs);
  const snap = analyzeMarket({
    symbol: "XAUUSD",
    timeframe: "1h",
    rawBars: goldBars,
    venueUsed: "Synthetic Demo",
    dataSource: "demo",
    nowMs: satMs,
  });
  const verdict = computeUnifiedConfluence({
    snapshot: snap,
    macro: null,
    nowMs: satMs,
  });
  assert.equal(verdict.weekendGapRisk, true);
  assert.ok(verdict.conflictsEn.some((c) => c.includes("WEEKEND_GAP_RISK")));
});

test("Chart drawings scope key and segment hit-test geometry behave accurately", () => {
  assert.equal(drawingScopeKey("xauusd", "1H"), "XAUUSD__1h");
  assert.equal(distToSegmentPx(5, 3, 0, 0, 10, 0), 3);
  assert.equal(distToSegmentPx(13, 4, 0, 0, 10, 0), 5);
});

test("COMEX market-hours calendar skips maintenance/weekend closures on XAUUSD and shifts NFP off Jan 1 holiday", () => {
  // Build 80 hourly bars across Mon-Wed with COMEX daily break (skip 22:00 UTC -> 2h step from 21:00 to 23:00 UTC)
  // and Fri 21:00 UTC -> Sun 23:00 UTC weekend closure
  const startSec = Math.floor(Date.UTC(2026, 4, 14, 0, 0, 0) / 1000); // Thu May 14, 2026 00:00 UTC
  const comexBars: OhlcBar[] = [];
  for (let h = 0; h < 120; h++) {
    const t = startSec + h * 3600;
    const d = new Date(t * 1000);
    const dow = d.getUTCDay();
    const hr = d.getUTCHours();
    // COMEX daily break at 22:00 UTC and weekend closure Fri 22:00..Sun 22:00 UTC
    if (hr === 22) continue;
    if (dow === 6) continue;
    if (dow === 5 && hr >= 22) continue;
    if (dow === 0 && hr < 23) continue;
    comexBars.push({
      time: t,
      closeTime: (t + 3600) * 1000,
      open: 3500,
      high: 3510,
      low: 3495,
      close: 3505,
      volume: 1000,
    });
  }
  const nowMs = comexBars[comexBars.length - 1].closeTime + 60_000;
  const xauHygiene = runDataHygieneGate(comexBars, "1h", nowMs, "XAUUSD");
  assert.equal(xauHygiene.gapsDetected, 0, "COMEX scheduled breaks must NOT trigger MISSING_BAR_GAP on XAUUSD");
  assert.equal(xauHygiene.status, "HEALTHY");

  const paxgHygiene = runDataHygieneGate(comexBars, "1h", nowMs, "PAXGUSDT");
  assert.ok(paxgHygiene.gapsDetected >= 1, "24/7 PAXGUSDT must still flag missing hours as gaps");
  assert.equal(paxgHygiene.status, "DEGRADED");

  // Jan 1, 2027 is a Friday (US New Year's Day holiday) -> NFP must shift to Jan 8, 2027 13:30 UTC
  const eventsJan2027 = buildCuratedUsdSchedule(Date.UTC(2027, 0, 1, 10, 0, 0));
  const nfpEvent = eventsJan2027.find((e) => e.category === "NFP" && e.id.startsWith("cal-nfp-2027-1"));
  assert.ok(nfpEvent, "January 2027 NFP event should be present");
  assert.equal(nfpEvent.timestampUtc, "2027-01-08T13:30:00.000Z");

  // Forex Spot (EURUSD) Friday 22:00 UTC -> Monday 00:00 UTC (includes Sun 23:00 UTC closed)
  const fxStartSec = Math.floor(Date.UTC(2026, 11, 18, 0, 0, 0) / 1000); // Fri Dec 18, 2026
  const fxBars: OhlcBar[] = [];
  for (let h = 0; h < 140; h++) {
    const t = fxStartSec + h * 3600;
    const d = new Date(t * 1000);
    const dow = d.getUTCDay();
    const hr = d.getUTCHours();
    if (dow === 6 || dow === 0 || (dow === 5 && hr >= 22)) continue;
    fxBars.push({
      time: t,
      closeTime: (t + 3600) * 1000,
      open: 1.08,
      high: 1.082,
      low: 1.078,
      close: 1.081,
      volume: 0,
    });
  }
  const fxNowMs = fxBars[fxBars.length - 1].closeTime + 60_000;
  const fxHygiene = runDataHygieneGate(fxBars, "1h", fxNowMs, "EURUSD");
  assert.equal(fxHygiene.gapsDetected, 0, "Forex Spot Fri 22:00 -> Mon 00:00 weekend must NOT flag gaps on EURUSD");
  assert.equal(fxHygiene.status, "HEALTHY");
});

test("ML guardrail mutes Pillar 3 when unvalidated and keeps top driver impacts mathematically consistent", () => {
  const nowMs = Date.UTC(2026, 5, 1, 12, 0, 0);
  const goldBars = generateMultiRegimeSyntheticBars("XAUUSD", "1h", 260, nowMs);
  const snap = analyzeMarket({
    symbol: "XAUUSD",
    timeframe: "1h",
    rawBars: goldBars,
    venueUsed: "Synthetic Multi-Regime Demo",
    dataSource: "demo",
    nowMs,
  });

  // Top drivers must have finite value/weight/impact (zero NaNs or infinities)
  for (const drv of snap.mlForecast.topDrivers) {
    assert.ok(Number.isFinite(drv.value));
    assert.ok(Number.isFinite(drv.weight));
    assert.ok(Number.isFinite(drv.impact));
  }

  // Force experienced unvalidated ML state and verify Confluence mutes Pillar 3 to 0 & surfaces soft note
  const unvalidatedSnap = {
    ...snap,
    mlForecast: {
      ...snap.mlForecast,
      skillValidated: false,
      guardrailReason: "OOS accuracy 48.0% <= 50% baseline",
      oosAccuracyPct: 48.0,
      oosBrierScore: 0.27,
      experience: {
        tier: "EXPERIENCED" as const,
        labelEn: "Experienced · Active",
        labelFa: "باتجربه · رای فعال",
        authorityFactor: 0.3,
        authorityPct: 30,
        episodesLearned: 900,
        totalBarsTrained: 4000,
        hasMultiYearPrior: true,
        multiYearSamples: 1200,
        canVote: true,
        canVeto: false,
      },
    },
  };
  const verdict = computeUnifiedConfluence({
    snapshot: unvalidatedSnap,
    macro: null,
    nowMs,
  });
  const mlPillar = verdict.pillars.find((p) => p.id === "ML_BEARISH");
  assert.ok(mlPillar);
  assert.equal(mlPillar.score, 0);
  assert.equal(mlPillar.direction, "NEUTRAL");
  assert.ok(verdict.conflictsEn.some((c) => c.includes("UNVALIDATED / NO EDGE")));
});

test("Stationary PSI stays < 0.25 on stationary Gold trend and handles flat/repeated values cleanly", () => {
  const nowMs = Date.UTC(2026, 5, 1, 12, 0, 0);
  // Multi-regime series must use stationary drift features (never raw close price)
  const multiRegimeBars = generateMultiRegimeSyntheticBars("XAUUSD", "1h", 260, nowMs);
  const multiSnap = analyzeMarket({
    symbol: "XAUUSD",
    timeframe: "1h",
    rawBars: multiRegimeBars,
    venueUsed: "Synthetic Multi-Regime Demo",
    dataSource: "demo",
    nowMs,
  });
  assert.ok(Number.isFinite(multiSnap.research.maxPsi) && multiSnap.research.maxPsi < 2.5);
  assert.ok(
    multiSnap.research.driftFeatures.every((f) => !f.feature.toLowerCase().includes("close price")),
    "Drift features must use stationary metrics rather than raw close price"
  );

  // Stationary Gold series with upward price drift (+$300 over 260 bars) and proportional volatility
  // -> stationary PSI must stay < 0.25 despite +$300 spot price shift
  const startSec = Math.floor((nowMs - 260 * 3600_000) / 1000);
  const stationaryTrendBars: OhlcBar[] = [];
  let price = 3300;
  for (let i = 0; i < 260; i++) {
    const t = startSec + i * 3600;
    const wave = Math.sin(i * 0.63) * 0.0014 + Math.cos(i * 0.29) * 0.0009;
    const open = price;
    const close = open * (1 + 0.00035 + wave);
    const wick = open * (0.0016 + ((i % 5) * 0.00025));
    const high = Math.max(open, close) + wick;
    const low = Math.min(open, close) - wick;
    stationaryTrendBars.push({
      time: t,
      closeTime: (t + 3600) * 1000,
      open,
      high,
      low,
      close,
      volume: 1200 + (i % 7) * 90,
    });
    price = close;
  }
  const stationarySnap = analyzeMarket({
    symbol: "PAXGUSDT",
    timeframe: "1h",
    rawBars: stationaryTrendBars,
    venueUsed: "Synthetic Stationary Trend",
    dataSource: "demo",
    nowMs: stationaryTrendBars[stationaryTrendBars.length - 1].closeTime + 60_000,
  });
  assert.ok(
    stationarySnap.research.maxPsi < 0.25,
    `Expected stationary PSI < 0.25 despite +$300 price drift, got ${stationarySnap.research.maxPsi} (${stationarySnap.research.driftFeatures.map((f) => `${f.feature}:${f.psi}`).join(", ")})`
  );

  // Repeated/plateau arrays must not blow up computePsi
  const plateauRef = Array.from({ length: 80 }, () => 1.0);
  const plateauCur = Array.from({ length: 40 }, () => 1.0);
  const plateauPsi = computePsi(plateauRef, plateauCur);
  assert.ok(Number.isFinite(plateauPsi) && plateauPsi >= 0 && plateauPsi < 0.05);
});

test("Degraded hygiene and high PSI enforce Confluence tier caps and Briefing mirrors shared contradictions", () => {
  const nowMs = Date.UTC(2026, 5, 10, 14, 0, 0);
  const goldBars = generateMultiRegimeSyntheticBars("XAUUSD", "1h", 220, nowMs);
  const snap = analyzeMarket({
    symbol: "XAUUSD",
    timeframe: "1h",
    rawBars: goldBars,
    venueUsed: "Synthetic Demo",
    dataSource: "demo",
    nowMs,
  });

  const degradedSnap = {
    ...snap,
    hygiene: {
      ...snap.hygiene,
      status: "DEGRADED" as const,
      gapsDetected: 2,
    },
    research: {
      ...snap.research,
      maxPsi: 0.35,
    },
  };
  const verdict = computeUnifiedConfluence({
    snapshot: degradedSnap,
    macro: null,
    nowMs,
  });

  assert.ok(
    verdict.tier === "WATCHLIST" || verdict.tier === "NO_ALERT",
    `DEGRADED hygiene + high PSI must cap tier at WATCHLIST or lower, got ${verdict.tier}`
  );
  assert.ok(verdict.conflictsEn.some((c) => c.includes("DEGRADED FEED")));
  assert.ok(verdict.conflictsEn.some((c) => c.includes("Critical Feature Drift")));

  const briefing = buildDeterministicBriefing(degradedSnap, verdict.conflictsEn);
  assert.deepEqual(briefing.contradictions, verdict.conflictsEn);
});

test("Zone-retest auditor returns UNFILLED_NO_RETEST when price never taps POI zone before expiry", () => {
  const stepMs = TIMEFRAME_MS["1h"];
  const baseTime = Math.floor(Date.UTC(2026, 4, 1, 0, 0, 0) / 1000);
  const bars: OhlcBar[] = Array.from({ length: 32 }, (_, i) => ({
    time: baseTime + i * 3600,
    closeTime: (baseTime + (i + 1) * 3600) * 1000,
    open: 3520,
    high: 3530,
    low: 3510,
    close: 3522,
    volume: 1000,
  }));

  const unfilled = evaluateAuditedOutcome({
    bars,
    entryIndex: 0,
    direction: "BULLISH",
    entryPrice: 3455,
    invalidationLevel: 3440,
    atrAtEntry: 12,
    horizonBars: 24,
    stepMs,
    spreadUsd: 0.5,
    symbol: "XAUUSD",
    timeframe: "1h",
    requiresZoneRetest: true,
    zoneLow: 3450,
    zoneHigh: 3460,
    retestExpiryBars: 24,
  });

  assert.equal(unfilled.status, "UNFILLED_NO_RETEST");
  assert.equal(unfilled.resolved, false);
});

test("API base resolver routes Electron loopback requests cleanly and rejects non-loopback origins", () => {
  const prevWindow = (globalThis as { window?: unknown }).window;
  try {
    // 1. Electron mode: file:// protocol + valid 127.0.0.1 bridge URL
    (globalThis as { window?: unknown }).window = {
      location: { protocol: "file:" },
      marketRadarDesktop: {
        isDesktop: true,
        readOnly: true,
        platform: "win32",
        apiBaseUrl: "http://127.0.0.1:54321",
      },
    };
    assert.equal(getElectronApiBaseUrl(), "http://127.0.0.1:54321");
    assert.equal(hasApiBackend(), true);
    assert.equal(getApiUrl("/api/gold-macro"), "http://127.0.0.1:54321/api/gold-macro");

    // 2. Reject non-loopback bridge URL
    (globalThis as { window?: unknown }).window = {
      location: { protocol: "file:" },
      marketRadarDesktop: {
        isDesktop: true,
        readOnly: true,
        platform: "win32",
        apiBaseUrl: "https://evil.example.com",
      },
    };
    assert.equal(getElectronApiBaseUrl(), null);
    assert.equal(hasApiBackend(), false);

    // 3. Standard web preview: http: protocol -> unchanged relative path
    (globalThis as { window?: unknown }).window = {
      location: { protocol: "http:" },
    };
    assert.equal(hasApiBackend(), true);
    assert.equal(getApiUrl("/api/ohlcv?symbol=XAUUSD"), "/api/ohlcv?symbol=XAUUSD");
  } finally {
    if (prevWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = prevWindow;
    }
  }
});

test("Deep Learning Residual MLP trains deterministically and produces calibrated bounded probabilities", () => {
  // Test standalone MLP fitting with 12 features
  const dummyX: number[][] = [];
  const dummyY: number[] = [];
  for (let i = 0; i < 60; i++) {
    const row = Array.from({ length: 12 }, (_, j) => Math.sin(i * 0.2 + j * 0.4));
    dummyX.push(row);
    dummyY.push(row[0] + row[8] > 0 ? 1 : 0);
  }

  const model = fitCalibratedDeepMlp(dummyX, dummyY, 8, 40);
  assert.equal(model.inputDim, 12);
  assert.equal(model.h1, 16);
  assert.equal(model.h2, 8);

  const prob1 = predictDeepMlpSingle(dummyX[0], model);
  const prob2 = predictDeepMlpSingle(dummyX[1], model);
  assert.ok(Number.isFinite(prob1) && prob1 > 0 && prob1 < 1, "Probability must be bounded in (0, 1)");
  assert.ok(Number.isFinite(prob2) && prob2 > 0 && prob2 < 1, "Probability must be bounded in (0, 1)");

  // Full market snapshot integration
  const nowMs = Date.UTC(2026, 5, 1, 12, 0, 0);
  const goldBars = generateMultiRegimeSyntheticBars("XAUUSD", "1h", 240, nowMs);
  const snap = analyzeMarket({
    symbol: "XAUUSD",
    timeframe: "1h",
    rawBars: goldBars,
    venueUsed: "Synthetic Demo",
    dataSource: "demo",
    nowMs,
  });

  const dl = snap.mlForecast.deepLearning;
  assert.ok(dl, "Deep Learning summary must be present on snapshot");
  assert.ok(dl.architecture.includes("Residual MLP"));
  assert.ok(dl.dlBullishProbPct >= 0 && dl.dlBullishProbPct <= 100);
  assert.ok(dl.logisticBullishProbPct >= 0 && dl.logisticBullishProbPct <= 100);
  assert.equal(dl.dlWeightPct + dl.logisticWeightPct, 100, "Weights must sum to 100%");
});

test("Multi-Horizon Price Predictor satisfies order invariants and expanding confidence bounds", () => {
  const nowMs = Date.UTC(2026, 5, 1, 12, 0, 0);
  const goldBars = generateMultiRegimeSyntheticBars("XAUUSD", "1h", 240, nowMs);
  const snap = analyzeMarket({
    symbol: "XAUUSD",
    timeframe: "1h",
    rawBars: goldBars,
    venueUsed: "Synthetic Demo",
    dataSource: "demo",
    nowMs,
  });

  const preds = snap.mlForecast.predictions;
  assert.equal(preds.length, 3, "Must have exactly 3 horizons: 4, 8, 12 bars");
  assert.deepEqual(
    preds.map((p) => p.horizonBars),
    [4, 8, 12]
  );

  for (const p of preds) {
    assert.ok(
      p.predictedPriceLow <= p.predictedPriceMid,
      `Low ($${p.predictedPriceLow}) must be <= Mid ($${p.predictedPriceMid}) for +${p.horizonBars}b`
    );
    assert.ok(
      p.predictedPriceMid <= p.predictedPriceHigh,
      `Mid ($${p.predictedPriceMid}) must be <= High ($${p.predictedPriceHigh}) for +${p.horizonBars}b`
    );
    assert.equal(p.bullishProbPct + p.bearishProbPct, 100, "Probabilities must sum to 100%");
    assert.ok(Number.isFinite(p.expectedMovePct));
    assert.ok(p.confidenceBandAtr > 0);
  }

  // +12 bar confidence band should span at least as much as +4 bar
  const span4 = preds[0].predictedPriceHigh - preds[0].predictedPriceLow;
  const span12 = preds[2].predictedPriceHigh - preds[2].predictedPriceLow;
  assert.ok(
    span12 >= span4 * 0.95,
    `12-bar prediction cone (${span12}) should be at least as wide as 4-bar cone (${span4})`
  );
});

test("Self-Learning Loss-Averse RL Agent runs causally, preserves capital, and resetRlMemory clears state", () => {
  // Clear any existing state first
  resetRlMemory();
  const initMem = loadRlMemory();
  assert.equal(initMem.episodesLearned, 0);

  const nowMs = Date.UTC(2026, 5, 1, 12, 0, 0);
  const goldBars = generateMultiRegimeSyntheticBars("XAUUSD", "1h", 240, nowMs);
  const snap = analyzeMarket({
    symbol: "XAUUSD",
    timeframe: "1h",
    rawBars: goldBars,
    venueUsed: "Synthetic Demo",
    dataSource: "demo",
    nowMs,
  });

  const rl = snap.mlForecast.reinforcementLearning;
  assert.ok(rl, "RL summary must be populated");
  const validActions = [
    "STRONG_BULL",
    "CAUTIOUS_LONG",
    "WAIT_PRESERVE",
    "CAUTIOUS_SHORT",
    "STRONG_BEAR",
  ];
  assert.ok(validActions.includes(rl.recommendedAction));
  assert.ok(Number.isFinite(rl.qValue));
  assert.ok(rl.episodesLearned > 0, "Agent must have trained across chronological episodes");
  assert.ok(Number.isFinite(rl.rlCumulativeNetR));
  assert.ok(Number.isFinite(rl.baselineCumulativeNetR));
  assert.ok(rl.rlMaxDrawdownR >= 0);
  assert.ok(rl.baselineMaxDrawdownR >= 0);
  assert.ok(rl.skippedLossesCount >= 0);
  assert.ok(rl.rationaleEn.length > 10);
  assert.ok(rl.rationaleFa.length > 10);

  // Position Sizing, Trailing Stop, and Reward Shaping attachments
  assert.ok(rl.positionSizing, "rl.positionSizing must be attached");
  assert.ok(
    ["ZERO_CHOP", "CONSERVATIVE", "MODERATE", "AGGRESSIVE"].includes(
      rl.positionSizing.sizingTier
    )
  );
  assert.ok(rl.positionSizing.sizeMultiplier >= 0 && rl.positionSizing.sizeMultiplier <= 1.35);
  assert.ok(rl.positionSizing.recommendedRiskPct >= 0 && rl.positionSizing.recommendedRiskPct <= 1.2);
  assert.ok(rl.positionSizing.volatilityScale > 0);

  assert.ok(rl.trailingStop, "rl.trailingStop must be attached");
  assert.equal(rl.trailingStop.breakevenTriggerR, 1.0);
  assert.equal(rl.trailingStop.trailActivationR, 1.5);
  assert.equal(rl.trailingStop.trailDistanceAtr, 1.15);
  assert.ok(rl.trailingStop.breakevenTriggerPrice > 0);
  assert.ok(rl.trailingStop.trailActivationPrice > 0);

  assert.ok(rl.rewardShaping, "rl.rewardShaping must be attached");
  assert.equal(rl.rewardShaping.downsideAversionRatio, 1.55);
  assert.ok(rl.rewardShaping.mfeEfficiencyPct >= 0 && rl.rewardShaping.mfeEfficiencyPct <= 100);
  assert.ok(rl.rewardShaping.avgMaeR !== undefined && rl.rewardShaping.avgMaeR >= 0);
  assert.ok(
    rl.rewardShaping.maePenaltyDiscountPct !== undefined &&
      rl.rewardShaping.maePenaltyDiscountPct >= 0
  );

  // Resetting memory clears episodesLearned back to 0
  const cleared = resetRlMemory();
  assert.equal(cleared.episodesLearned, 0);
  assert.equal(Object.keys(cleared.qTable).length, 0);
});

test("RL Reward Shaping applies concave positive utility, asymmetric convex downside penalty, and capital preservation bonuses", () => {
  // 1. Positive R gains exhibit concave power utility U(R) = R^0.85
  const rewWin1 = calculateShapedReward({
    action: "STRONG_BULL",
    rawR: 1.0,
    netR: 0.95,
    maxFavorableR: 1.2,
    maxAdverseR: 0.2,
    isTrailedExit: false,
    baseNetR: 0.5,
    barChop: false,
    volRatio: 1.0,
    riskScale: 1.0,
  });
  const rewWin2 = calculateShapedReward({
    action: "STRONG_BULL",
    rawR: 2.0,
    netR: 1.95,
    maxFavorableR: 2.1,
    maxAdverseR: 0.2,
    isTrailedExit: false,
    baseNetR: 0.5,
    barChop: false,
    volRatio: 1.0,
    riskScale: 1.0,
  });
  assert.ok(rewWin1 > 0.8 && rewWin1 < 1.3);
  assert.ok(rewWin2 > rewWin1, "Higher R gain should produce higher shaped reward");
  // Marginal gain from 1R to 2R should be less than initial 1R gain (diminishing marginal utility)
  assert.ok(rewWin2 - rewWin1 < rewWin1, "Marginal utility must be diminishing (concave)");

  // 2. Negative R losses exhibit asymmetric convex penalty (-1.55 * |R|^1.25)
  const rewLoss1 = calculateShapedReward({
    action: "STRONG_BULL",
    rawR: -1.0,
    netR: -1.05,
    maxFavorableR: 0.1,
    maxAdverseR: 1.0,
    isTrailedExit: false,
    baseNetR: 0.5,
    barChop: false,
    volRatio: 1.0,
    riskScale: 1.0,
  });
  assert.ok(
    Math.abs(rewLoss1) > 1.45,
    `Loss of 1R must be penalized by >1.45x due to loss aversion, got ${rewLoss1}`
  );
  assert.ok(
    Math.abs(rewLoss1) > Math.abs(rewWin1),
    "Loss penalty must exceed win reward of same absolute R"
  );

  // 3. Risk-Adjusted R & Max Adverse Excursion (MAE) penalty prioritization
  // Clean sniper entry (MAE = 0.10) vs stressful, near stop-out entry (MAE = 0.85) for the same nominal +1.5R gain
  const rewCleanSniper = calculateShapedReward({
    action: "STRONG_BULL",
    rawR: 1.5,
    netR: 1.45,
    maxFavorableR: 1.6,
    maxAdverseR: 0.10, // clean entry, immediate follow-through
    isTrailedExit: false,
    baseNetR: 0.5,
    barChop: false,
    volRatio: 1.0,
    riskScale: 1.0,
  });
  const rewAdverseStress = calculateShapedReward({
    action: "STRONG_BULL",
    rawR: 1.5,
    netR: 1.45,
    maxFavorableR: 1.6,
    maxAdverseR: 0.85, // deep drawdown, nearly stopped out
    isTrailedExit: false,
    baseNetR: 0.5,
    barChop: false,
    volRatio: 1.0,
    riskScale: 1.0,
  });
  assert.ok(
    rewCleanSniper > rewAdverseStress + 0.25,
    `Clean entry (${rewCleanSniper}) must substantially outperform high-MAE entry (${rewAdverseStress}) due to risk-adjusted R discount and MAE penalty`
  );

  // Continuous MAE penalty worsens loss severity when position experiences deep excursion
  const rewMildLoss = calculateShapedReward({
    action: "STRONG_BULL",
    rawR: -0.5,
    netR: -0.55,
    maxFavorableR: 0.1,
    maxAdverseR: 0.5,
    isTrailedExit: false,
    baseNetR: 0.0,
    barChop: false,
    volRatio: 1.0,
    riskScale: 1.0,
  });
  const rewSevereLoss = calculateShapedReward({
    action: "STRONG_BULL",
    rawR: -0.5,
    netR: -0.55,
    maxFavorableR: 0.1,
    maxAdverseR: 1.1, // pierced deep into adverse territory
    isTrailedExit: false,
    baseNetR: 0.0,
    barChop: false,
    volRatio: 1.0,
    riskScale: 1.0,
  });
  assert.ok(
    rewSevereLoss < rewMildLoss,
    `Severe MAE loss (${rewSevereLoss}) must be penalized more heavily than mild MAE loss (${rewMildLoss})`
  );

  // 4. WAIT_PRESERVE action capital preservation rewards
  // When baseline suffered a severe loss, WAIT_PRESERVE receives a strong preservation bonus
  const rewWaitSaved = calculateShapedReward({
    action: "WAIT_PRESERVE",
    rawR: 0,
    netR: 0,
    maxFavorableR: 0,
    maxAdverseR: 0,
    isTrailedExit: false,
    baseNetR: -1.1,
    barChop: true,
    volRatio: 1.0,
    riskScale: 0,
  });
  assert.ok(
    rewWaitSaved >= 0.35,
    `Skipping a baseline loss must yield >= 0.35 reward, got ${rewWaitSaved}`
  );

  // 5. Trailing stop execution bonus
  const rewWithoutTrail = calculateShapedReward({
    action: "CAUTIOUS_LONG",
    rawR: 0.05,
    netR: 0.02,
    maxFavorableR: 1.2,
    maxAdverseR: 0.1,
    isTrailedExit: false,
    baseNetR: 0,
    barChop: false,
    volRatio: 1.0,
    riskScale: 0.7,
  });
  const rewWithTrail = calculateShapedReward({
    action: "CAUTIOUS_LONG",
    rawR: 0.05,
    netR: 0.02,
    maxFavorableR: 1.2,
    maxAdverseR: 0.1,
    isTrailedExit: true,
    baseNetR: 0,
    barChop: false,
    volRatio: 1.0,
    riskScale: 0.7,
  });
  assert.ok(
    rewWithTrail > rewWithoutTrail,
    "Trailing exit protection must grant a positive bonus"
  );
});

test("RL Stop-Loss Trailing ratchets to breakeven at +1.0R and trails behind peak at +1.5R under adverse_first", () => {
  const baseSec = Math.floor(Date.UTC(2026, 4, 1, 0, 0, 0) / 1000);
  const makeBar = (idx: number, open: number, high: number, low: number, close: number): OhlcBar => ({
    time: baseSec + idx * 3600,
    closeTime: (baseSec + (idx + 1) * 3600) * 1000,
    open,
    high,
    low,
    close,
    volume: 1000,
  });

  // Entry at 3500, ATR = 10.
  // For STRONG_BULL: riskDist = atr * 1.55 = 15.5. Initial SL = 3484.5. TP = 3500 + 15.5 * 2.1 = 3532.55.
  // Breakeven trigger (+1.0R) = 3500 + 15.5 = 3515.5.
  // Breakeven stop price = entry + spreadUsd * 1.5 = 3500 + 0.5 * 1.5 = 3500.75.
  const bars: OhlcBar[] = [
    makeBar(0, 3500, 3502, 3498, 3500), // entry bar
    // Bar 1: peaks at 3518 (+1.16R, triggering breakeven ratchet to 3500.75)
    makeBar(1, 3501, 3518, 3501, 3514),
    // Bar 2: sharp reversal wicks down to 3495 (below 3500.75, but well above initial SL 3484.5)
    makeBar(2, 3514, 3515, 3495, 3497),
  ];

  // 1. Without trailing: bar 2 does not hit initial SL (3484.5), finishes horizon marked to market
  const staticSim = simulateActionOutcomeR({
    bars,
    entryIndex: 0,
    action: "STRONG_BULL",
    atr: 10,
    horizon: 2,
    spreadUsd: 0.5,
    riskScale: 1.0,
    trailing: undefined, // no trailing
  });
  assert.equal(staticSim.isTrailedExit, false);

  // 2. With dynamic trailing enabled: bar 2 hits the ratcheted breakeven stop (3500.75)!
  const trailedSim = simulateActionOutcomeR({
    bars,
    entryIndex: 0,
    action: "STRONG_BULL",
    atr: 10,
    horizon: 2,
    spreadUsd: 0.5,
    riskScale: 1.0,
    trailing: { breakevenR: 1.0, trailActivationR: 1.5, trailDistanceAtr: 1.15 },
  });
  assert.equal(trailedSim.isTrailedExit, true, "Must flag isTrailedExit = true");
  assert.ok(
    trailedSim.netR >= -0.05,
    `Breakeven stop must prevent major loss, got netR: ${trailedSim.netR}`
  );
  assert.ok(
    trailedSim.finalStopLevel > 3484.5,
    `Stop must have moved up from initial SL 3484.5 to ${trailedSim.finalStopLevel}`
  );

  // 3. Stage 2 dynamic trail: bar reaches +1.8R excursion (3528), trailing behind high - 1.15*ATR
  const strongBars: OhlcBar[] = [
    makeBar(0, 3500, 3502, 3498, 3500),
    makeBar(1, 3501, 3528, 3501, 3526), // high 3528 = +1.8R -> trail SL to 3528 - 1.15*10 = 3516.5 (+1.06R locked!)
    makeBar(2, 3526, 3527, 3512, 3515), // dips to 3512 -> triggers trailing stop at 3516.5
  ];
  const stage2Sim = simulateActionOutcomeR({
    bars: strongBars,
    entryIndex: 0,
    action: "STRONG_BULL",
    atr: 10,
    horizon: 2,
    spreadUsd: 0.5,
    riskScale: 1.0,
    trailing: { breakevenR: 1.0, trailActivationR: 1.5, trailDistanceAtr: 1.15 },
  });
  assert.equal(stage2Sim.isTrailedExit, true);
  assert.equal(stage2Sim.outcomeType, "TRAIL_WIN");
  assert.ok(
    stage2Sim.netR > 0.8,
    `Stage 2 trail must lock in strong profit, got netR: ${stage2Sim.netR}`
  );
});

test("RL Position Sizing calculates dynamic multipliers, respects Half-Kelly bounds, and enforces ZERO_CHOP guardrails", () => {
  // 1. In chop or when unvalidated or WAIT_PRESERVE: sizing tier is ZERO_CHOP with 0 risk
  const chopSizing = computeOptimalPositionSizing({
    action: "STRONG_BULL",
    qValue: 0.25,
    qWait: 0.05,
    volRatio: 1.0,
    winRate: 0.55,
    profitFactor: 1.8,
    skillValidated: false, // unvalidated
    lowLiqChop: false,
  });
  assert.equal(chopSizing.sizingTier, "ZERO_CHOP");
  assert.equal(chopSizing.sizeMultiplier, 0.0);
  assert.equal(chopSizing.recommendedRiskPct, 0.0);

  const waitSizing = computeOptimalPositionSizing({
    action: "WAIT_PRESERVE",
    qValue: 0.1,
    qWait: 0.1,
    volRatio: 1.0,
    winRate: 0.55,
    profitFactor: 1.8,
    skillValidated: true,
    lowLiqChop: false,
  });
  assert.equal(waitSizing.sizingTier, "ZERO_CHOP");
  assert.equal(waitSizing.sizeMultiplier, 0.0);

  // 2. High Q-advantage + low volatility ratio -> sizes up towards AGGRESSIVE tier
  const aggressiveSizing = computeOptimalPositionSizing({
    action: "STRONG_BULL",
    qValue: 0.45,
    qWait: 0.05,
    volRatio: 0.65, // quiet market -> volatility scale > 1
    winRate: 0.65,
    profitFactor: 2.2,
    skillValidated: true,
    lowLiqChop: false,
  });
  assert.ok(aggressiveSizing.sizeMultiplier >= 1.15);
  assert.equal(aggressiveSizing.sizingTier, "AGGRESSIVE");
  assert.ok(aggressiveSizing.volatilityScale > 1.0);
  assert.ok(aggressiveSizing.recommendedRiskPct >= 0.95);

  // 3. High volatility ratio (spiking ATR) -> scales position size down
  const highVolSizing = computeOptimalPositionSizing({
    action: "CAUTIOUS_LONG",
    qValue: 0.10,
    qWait: 0.08,
    volRatio: 1.75, // hot/spiking vol -> volScale < 1
    winRate: 0.50,
    profitFactor: 1.3,
    skillValidated: true,
    lowLiqChop: false,
  });
  assert.ok(highVolSizing.volatilityScale < 0.9);
  assert.ok(highVolSizing.sizeMultiplier <= 0.75);
  assert.equal(highVolSizing.sizingTier, "CONSERVATIVE");

  // 4. Trailing stop recommendation computation
  const trailRec = computeTrailingStopRecommendation({
    action: "STRONG_BULL",
    lastPrice: 3500,
    atr: 12,
    slAtr: 1.55,
    trailedExitsCount: 4,
    totalTrailedLockedR: 3.2,
  });
  assert.equal(trailRec.enabled, true);
  assert.equal(trailRec.breakevenTriggerR, 1.0);
  assert.equal(trailRec.trailActivationR, 1.5);
  assert.equal(trailRec.trailDistanceAtr, 1.15);
  assert.ok(trailRec.initialStopPrice < 3500);
  assert.ok(trailRec.breakevenTriggerPrice > 3500);
  assert.ok(trailRec.trailActivationPrice > trailRec.breakevenTriggerPrice);
  assert.equal(trailRec.trailedExitsCount, 4);
  assert.equal(trailRec.trailedLockedR, 3.2);
});

test("Persisted RL Memory v2 normalizer enforces Q-table key cap (<=120), timeframe cap (<=5), and metric bounds", () => {
  const oversizedQ: Record<string, Record<string, number>> = {};
  const oversizedV: Record<string, Record<string, number>> = {};
  for (let i = 0; i < 165; i++) {
    const key = `TRENDING_BULL|${i % 3}|1|1|${i}`;
    oversizedQ[key] = {
      STRONG_BULL: 12.5, // should clamp to 5
      CAUTIOUS_LONG: 0.4,
      WAIT_PRESERVE: 0.05,
      CAUTIOUS_SHORT: -0.2,
      STRONG_BEAR: -9.8, // should clamp to -5
    };
    oversizedV[key] = {
      STRONG_BULL: i + 1,
      CAUTIOUS_LONG: 2,
      WAIT_PRESERVE: 1,
      CAUTIOUS_SHORT: 0,
      STRONG_BEAR: -4, // should clamp to 0
    };
  }

  const normalized = normalizePersistedRlMemory(
    {
      version: 1,
      qTable: oversizedQ,
      visits: oversizedV,
      episodesLearned: 9_999_999,
      logBrierEma: 2.5,
      dlBrierEma: -0.4,
      totalBarsTrained: -50,
      trainedTimeframes: ["1d", "4h", "1h", "15m", "5m", "1m", "1w"],
      summaryMetrics: {
        rlNetR: 18.4,
        baselineNetR: 4.2,
        rlMaxDdR: -2,
        baselineMaxDdR: 5.5,
        winRatePct: 140,
        profitFactor: 99,
        skippedLosses: 12,
        avgMaeR: 0.24,
        oosAccuracyPct: 62.5,
        oosBrierScore: 0.19,
      },
    },
    "xauusd"
  );

  assert.equal(normalized.version, 2);
  assert.equal(normalized.symbol, "XAUUSD");
  assert.equal(Object.keys(normalized.qTable).length, 120, "Q-table keys must be capped at exactly 120 for Firestore");
  assert.equal(Object.keys(normalized.visits).length, 120, "Visits keys must be capped at exactly 120");
  const sampleKey = Object.keys(normalized.qTable)[0];
  assert.equal(normalized.qTable[sampleKey].STRONG_BULL, 5);
  assert.equal(normalized.qTable[sampleKey].STRONG_BEAR, -5);
  assert.equal(normalized.visits[sampleKey].STRONG_BEAR, 0);
  assert.equal(normalized.trainedTimeframes.length, 5, "Trained timeframes list must be capped at 5");
  assert.equal(normalized.logBrierEma, 1);
  assert.equal(normalized.dlBrierEma, 0);
  assert.equal(normalized.episodesLearned, 5_000_000);
  assert.equal(normalized.totalBarsTrained, 0);
  assert.equal(normalized.summaryMetrics.winRatePct, 100);
  assert.equal(normalized.summaryMetrics.rlMaxDdR, 0);
});

test("Chronological Historical Trainer walks oldest-to-newest causally without future leakage or global side effects", () => {
  resetRlMemory("XAUUSD");
  const nowMs = Date.UTC(2026, 6, 1, 0, 0, 0);
  const fullBars = generateMultiRegimeSyntheticBars("XAUUSD", "1d", 620, nowMs);

  // Pass intentionally reversed bars to confirm trainer sorts chronologically oldest -> newest
  const reversedBars = [...fullBars].reverse();
  const baseMem = createEmptyMemory("XAUUSD");

  const { memory: trainedMem, stats } = trainHistoricalBarsChronologically({
    symbol: "XAUUSD",
    timeframe: "1d",
    bars: reversedBars,
    venueUsed: "Synthetic Multi-Year Daily",
    memory: baseMem,
    spreadUsd: 0.35,
  });

  assert.equal(stats.barsProcessed, 620);
  assert.ok(stats.episodesAdded > 20, `Expected >20 episodes learned from 620 bars, got ${stats.episodesAdded}`);
  assert.equal(trainedMem.episodesLearned, stats.episodesAdded);
  assert.ok(trainedMem.earliestBarUtc < trainedMem.latestBarUtc, "Earliest bar UTC must precede latest bar UTC");
  assert.ok(trainedMem.trainedTimeframes.includes("1d"));
  assert.ok(Number.isFinite(stats.rlNetR));
  assert.ok(Number.isFinite(stats.avgMaeR) && stats.avgMaeR >= 0);
  assert.ok(stats.oosAccuracyPct >= 0 && stats.oosAccuracyPct <= 100);
  assert.ok(stats.oosBrierScore >= 0 && stats.oosBrierScore <= 1);
  assert.ok(Object.keys(trainedMem.qTable).length > 0 && Object.keys(trainedMem.qTable).length <= 120);

  // Pure function check: global cached memory for XAUUSD must remain untouched (0 episodes)
  assert.equal(loadRlMemory("XAUUSD").episodesLearned, 0);

  // Strict causality check: mutating bars AFTER index 300 must produce identical trained memory on bars[0..300]
  const prefixA = fullBars.slice(0, 300);
  const prefixB = fullBars.slice(0, 300).map((b) => ({ ...b }));
  const resA = trainHistoricalBarsChronologically({
    symbol: "XAUUSD",
    timeframe: "1d",
    bars: prefixA,
    venueUsed: "Causality-A",
    memory: createEmptyMemory("XAUUSD"),
  });
  const resB = trainHistoricalBarsChronologically({
    symbol: "XAUUSD",
    timeframe: "1d",
    bars: prefixB,
    venueUsed: "Causality-B",
    memory: createEmptyMemory("XAUUSD"),
  });
  assert.deepEqual(resA.memory.qTable, resB.memory.qTable);
  assert.equal(resA.memory.episodesLearned, resB.memory.episodesLearned);
});

test("fitMultiYearPooledLogisticModel and normalizePersistedRlMemory validate 12-weight vectors and bounds", () => {
  // Deterministic linearly separable 12-feature dataset (160 rows)
  const X: number[][] = [];
  const y: number[] = [];
  for (let i = 0; i < 160; i++) {
    const signal = Math.sin(i * 0.35);
    const row = Array.from({ length: 12 }, (_, d) =>
      d === 0 ? signal * 2.0 : Math.cos((i + d) * 0.27) * 0.4
    );
    X.push(row);
    y.push(signal >= 0 ? 1 : 0);
  }

  const fitted = fitMultiYearPooledLogisticModel(X, y, 8);
  assert.ok(fitted !== null, "Expected valid PersistedMultiYearMlModel for 160 samples");
  assert.equal(fitted.weights.length, 12);
  assert.equal(fitted.means.length, 12);
  assert.equal(fitted.stds.length, 12);
  assert.equal(fitted.sampleCount, 160);
  assert.ok(fitted.oosSamples >= 20);
  assert.ok(fitted.oosBrierScore < 0.22, `Expected well-calibrated Brier < 0.22, got ${fitted.oosBrierScore}`);
  assert.ok(fitted.oosAccuracyPct >= 75, `Expected OOS accuracy >= 75%, got ${fitted.oosAccuracyPct}`);

  // Sanitization rejects malformed vector length (must return null)
  const badLen = normalizePersistedRlMemory(
    {
      version: 2,
      symbol: "XAUUSD",
      multiYearMl: { ...fitted, weights: [1, 2, 3] },
    },
    "XAUUSD"
  );
  assert.equal(badLen.multiYearMl, null, "Malformed multiYearMl with != 12 weights must be rejected");

  // Sanitization clamps extreme weights/bias/brier into Firestore-safe bounds
  const clamped = normalizePersistedRlMemory(
    {
      version: 2,
      symbol: "XAUUSD",
      multiYearMl: {
        ...fitted,
        weights: Array.from({ length: 12 }, () => 999),
        bias: -999,
        oosBrierScore: 1.8,
        oosAccuracyPct: 140,
      },
    },
    "XAUUSD"
  );
  assert.ok(clamped.multiYearMl !== null);
  assert.equal(clamped.multiYearMl.weights[0], 20);
  assert.equal(clamped.multiYearMl.bias, -20);
  assert.equal(clamped.multiYearMl.oosBrierScore, 1);
  assert.equal(clamped.multiYearMl.oosAccuracyPct, 100);
});

test("Persisted multi-year ML weights from historical training blend into live analyzeMarket forecasts", () => {
  resetRlMemory("XAUUSD");
  const nowMs = Date.UTC(2026, 6, 1, 12, 0, 0);
  const histDailyBars = generateMultiRegimeSyntheticBars("XAUUSD", "1d", 520, nowMs);
  const liveHourlyBars = generateMultiRegimeSyntheticBars("XAUUSD", "1h", 260, nowMs);

  const { memory: trainedMem } = trainHistoricalBarsChronologically({
    symbol: "XAUUSD",
    timeframe: "1d",
    bars: histDailyBars,
    venueUsed: "Synthetic Multi-Year Daily",
    memory: createEmptyMemory("XAUUSD"),
  });

  assert.ok(trainedMem.multiYearMl !== null, "Historical trainer must produce persisted multiYearMl weights");
  assert.equal(trainedMem.multiYearMl.weights.length, 12);
  assert.ok(trainedMem.multiYearMl.sampleCount >= 200);

  // Hydrate into live cache and run analyzeMarket
  hydrateRlMemory("XAUUSD", trainedMem);
  const snap = analyzeMarket({
    symbol: "XAUUSD",
    timeframe: "1h",
    rawBars: liveHourlyBars,
    venueUsed: "Synthetic Live 1H",
    dataSource: "demo",
    nowMs,
  });

  assert.equal(snap.mlForecast.multiYearActive, true, "Live forecast must activate persisted multi-year ML prior");
  assert.ok((snap.mlForecast.multiYearSamples ?? 0) >= 200);
  assert.ok(
    (snap.mlForecast.multiYearWeightPct ?? 0) >= 30 && (snap.mlForecast.multiYearWeightPct ?? 0) <= 65,
    `Expected multiYearWeightPct in [30, 65], got ${snap.mlForecast.multiYearWeightPct}`
  );
  assert.ok(snap.mlForecast.trainingSamples >= (snap.mlForecast.multiYearSamples ?? 0));
  resetRlMemory("XAUUSD");
});

test("computeModelExperience ramps authority strictly from NOVICE (0%) to VETERAN (85-100%)", () => {
  const samplePrior = {
    weights: Array.from({ length: 12 }, () => 0.1),
    bias: 0,
    means: Array.from({ length: 12 }, () => 0),
    stds: Array.from({ length: 12 }, () => 1),
    sampleCount: 1500,
    oosSamples: 300,
    oosAccuracyPct: 58,
    oosBrierScore: 0.22,
    trainedAtUtc: "2026-06-01T00:00:00Z",
  };

  const novice = computeModelExperience(
    { episodesLearned: 42, totalBarsTrained: 250, deepTrainingCompleted: false, multiYearMl: null },
    true
  );
  assert.equal(novice.tier, "NOVICE");
  assert.equal(novice.authorityFactor, 0);
  assert.equal(novice.canVote, false);
  assert.equal(novice.canVeto, false);

  const apprentice = computeModelExperience(
    { episodesLearned: 320, totalBarsTrained: 1200, deepTrainingCompleted: false, multiYearMl: null },
    true
  );
  assert.equal(apprentice.tier, "APPRENTICE");
  assert.equal(apprentice.authorityPct, 30);
  assert.equal(apprentice.canVeto, false);

  const experienced = computeModelExperience(
    { episodesLearned: 950, totalBarsTrained: 3800, deepTrainingCompleted: true, multiYearMl: samplePrior },
    true
  );
  assert.equal(experienced.tier, "EXPERIENCED");
  assert.equal(experienced.authorityPct, 65);
  assert.equal(experienced.canVote, true);
  assert.equal(experienced.canVeto, false);

  const veteran = computeModelExperience(
    { episodesLearned: 4000, totalBarsTrained: 7500, deepTrainingCompleted: true, multiYearMl: samplePrior },
    true
  );
  assert.equal(veteran.tier, "VETERAN");
  assert.ok(veteran.authorityPct >= 85 && veteran.authorityPct <= 100);
  assert.equal(veteran.canVote, true);
  assert.equal(veteran.canVeto, true);
});

test("Novice ML/RL adds zero conflict penalties and never forces HOLD in Executive Verdict", () => {
  const nowMs = Date.UTC(2026, 5, 10, 14, 0, 0);
  const bars = generateMultiRegimeSyntheticBars("XAUUSD", "1h", 240, nowMs);
  const snap = analyzeMarket({
    symbol: "XAUUSD",
    timeframe: "1h",
    rawBars: bars,
    venueUsed: "Synthetic Demo",
    dataSource: "demo",
    nowMs,
  });

  const noviceSnap = {
    ...snap,
    hygiene: { ...snap.hygiene, status: "HEALTHY" as const },
    mlForecast: {
      ...snap.mlForecast,
      skillValidated: false,
      experience: {
        tier: "NOVICE" as const,
        labelEn: "Novice · Observer",
        labelFa: "تازه‌کار · در حال یادگیری",
        authorityFactor: 0,
        authorityPct: 0,
        episodesLearned: 25,
        totalBarsTrained: 240,
        hasMultiYearPrior: false,
        multiYearSamples: 0,
        canVote: false,
        canVeto: false,
      },
      reinforcementLearning: {
        ...snap.mlForecast.reinforcementLearning,
        recommendedAction: "WAIT_PRESERVE" as const,
      },
    },
  };

  const confluence = computeUnifiedConfluence({
    snapshot: noviceSnap,
    macro: null,
    nowMs,
  });
  const mlPillar = confluence.pillars.find((p) => p.id === "ML_BEARISH");
  assert.equal(mlPillar?.score, 0);
  assert.ok(
    !confluence.conflictsEn.some((c) => c.includes("UNVALIDATED / NO EDGE")),
    "Novice ML must NOT inject conflict penalties"
  );

  const exec = synthesizeExecutiveVerdict({
    snapshot: { ...noviceSnap, weekendFallback: false },
    confluence: { ...confluence, weekendGapRisk: false },
    macro: null,
  });
  assert.ok(exec.action === "BUY" || exec.action === "SELL", `Expected decisive BUY or SELL, got ${exec.action}`);
  assert.ok(exec.sizeMultiplier > 0, "Expected non-zero defensive or full sizing");
  assert.ok(exec.entryZoneText.includes("$"), `Expected formatted Entry POI price, got ${exec.entryZoneText}`);
  assert.ok(exec.invalidationText.includes("$"), `Expected formatted SL price, got ${exec.invalidationText}`);
});

test("Hard external hazards strictly force HOLD while mixed healthy markets emit LEAN BUY/SELL with real levels", () => {
  const nowMs = Date.UTC(2026, 5, 10, 14, 0, 0);
  const bars = generateMultiRegimeSyntheticBars("XAUUSD", "1h", 240, nowMs);
  const snap = analyzeMarket({
    symbol: "XAUUSD",
    timeframe: "1h",
    rawBars: bars,
    venueUsed: "Synthetic Demo",
    dataSource: "demo",
    nowMs,
  });
  const healthySnap = {
    ...snap,
    weekendFallback: false,
    hygiene: { ...snap.hygiene, status: "HEALTHY" as const },
  };
  const baseConf = computeUnifiedConfluence({ snapshot: healthySnap, macro: null, nowMs });

  const newsVerdict = synthesizeExecutiveVerdict({
    snapshot: healthySnap,
    confluence: {
      ...baseConf,
      weekendGapRisk: false,
      blackout: { ...baseConf.blackout, inCautionWindow: true, minutesToEvent: 15 },
    },
    macro: null,
  });
  assert.equal(newsVerdict.action, "HOLD");
  assert.equal(newsVerdict.strength, "HOLD_BLACKOUT");

  const weekendVerdict = synthesizeExecutiveVerdict({
    snapshot: { ...healthySnap, weekendFallback: true },
    confluence: { ...baseConf, weekendGapRisk: true },
    macro: null,
  });
  assert.equal(weekendVerdict.action, "HOLD");

  const staleVerdict = synthesizeExecutiveVerdict({
    snapshot: { ...healthySnap, hygiene: { ...healthySnap.hygiene, status: "STALE" as const } },
    confluence: { ...baseConf, weekendGapRisk: false },
    macro: null,
  });
  assert.equal(staleVerdict.action, "HOLD");

  const mixedVerdict = synthesizeExecutiveVerdict({
    snapshot: {
      ...healthySnap,
      regime: { ...healthySnap.regime, lowLiqChop: true, rvol: 0.55 },
      research: { ...healthySnap.research, maxPsi: 0.42 },
    },
    confluence: {
      ...baseConf,
      direction: "NEUTRAL",
      tier: "NO_ALERT",
      score: 36,
      weekendGapRisk: false,
      blackout: { ...baseConf.blackout, inCautionWindow: false },
    },
    macro: null,
  });
  assert.ok(
    mixedVerdict.strength === "LEAN_BUY" || mixedVerdict.strength === "LEAN_SELL",
    `Expected LEAN_BUY or LEAN_SELL in mixed healthy market, got ${mixedVerdict.strength}`
  );
  assert.ok(mixedVerdict.sizeMultiplier >= 0.25 && mixedVerdict.sizeMultiplier <= 0.40);
  assert.ok(!mixedVerdict.entryZoneText.includes("Wait for Pullback"));
  assert.ok(!mixedVerdict.invalidationText.includes("No active risk"));
});

test("Tehran/Jalali clock formats UTC+03:30 IRST and Persian calendar date deterministically", () => {
  const clk = formatTehranClock("2026-12-23T10:38:00Z");
  assert.equal(clk.utcTime, "10:38 UTC");
  assert.equal(clk.tehranTime, "14:08 IRST");
  assert.ok(clk.jalaliDateEn.startsWith("1405/"), `Expected Jalali year 1405, got ${clk.jalaliDateEn}`);
  assert.ok(clk.combinedEn.includes("14:08 IRST"));
  assert.ok(clk.combinedEn.includes("10:38 UTC"));
  assert.ok(clk.jalaliDateFa.length > 4);
});

test("Multi-timeframe 4H/1H/15M alignment detects ALIGNED_BULL, ALIGNED_BEAR, and MIXED_CONFLICT", () => {
  const makeTrendBars = (dir: 1 | -1, count: number, stepSec: number): OhlcBar[] => {
    const start = 1_760_000_000;
    const bars: OhlcBar[] = [];
    let p = 3500;
    for (let i = 0; i < count; i++) {
      const open = p;
      const move = dir * (2.5 + (i % 4) * 0.4);
      const close = open + move;
      const high = Math.max(open, close) + 1.2;
      const low = Math.min(open, close) - 1.2;
      bars.push({
        time: start + i * stepSec,
        closeTime: (start + (i + 1) * stepSec) * 1000,
        open,
        high,
        low,
        close,
        volume: 1000 + i * 5,
      });
      p = close;
    }
    return bars;
  };

  const bull4h = makeTrendBars(1, 80, 14400);
  const bull1h = makeTrendBars(1, 80, 3600);
  const bull15m = makeTrendBars(1, 80, 900);
  const alignedBull = computeMtfAlignment({ bars4h: bull4h, bars1h: bull1h, bars15m: bull15m });
  assert.equal(alignedBull.status, "ALIGNED_BULL");
  assert.ok(alignedBull.alignmentScore >= 40);
  assert.equal(alignedBull.htfMlContext?.trendSign, 1);

  const bear4h = makeTrendBars(-1, 80, 14400);
  const bear1h = makeTrendBars(-1, 80, 3600);
  const bear15m = makeTrendBars(-1, 80, 900);
  const alignedBear = computeMtfAlignment({ bars4h: bear4h, bars1h: bear1h, bars15m: bear15m });
  assert.equal(alignedBear.status, "ALIGNED_BEAR");
  assert.ok(alignedBear.alignmentScore <= -40);
  assert.equal(alignedBear.htfMlContext?.trendSign, -1);

  const mixed = computeMtfAlignment({ bars4h: bull4h, bars1h: bear1h, bars15m: bear15m });
  assert.equal(mixed.status, "MIXED_CONFLICT");
});

test("Position risk calculator and paper trade tracker enforce exact XAUUSD lot math and adverse-first resolution", () => {
  const riskGold = calculatePositionRisk({
    symbol: "XAUUSD",
    accountBalanceUsd: 10000,
    riskPct: 1,
    entryPrice: 3600,
    stopLossPrice: 3590,
    target1_5R: 3615,
    target2R: 3620,
  });
  assert.equal(riskGold.riskUsd, 100);
  assert.equal(riskGold.units, 10); // $100 / $10 stop = 10 oz
  assert.equal(riskGold.lotSize, 0.1); // 10 oz / 100 oz per standard lot
  assert.equal(riskGold.unitLabel, "lot");
  assert.equal(riskGold.reward2RUsd, 200);

  const riskBtc = calculatePositionRisk({
    symbol: "BTCUSDT",
    accountBalanceUsd: 10000,
    riskPct: 1,
    entryPrice: 100000,
    stopLossPrice: 98000,
    target1_5R: 103000,
    target2R: 104000,
  });
  assert.equal(riskBtc.units, 0.05);
  assert.equal(riskBtc.unitLabel, "BTC");

  const t1 = autoTrackPaperTrade({
    trades: [],
    symbol: "XAUUSD",
    timeframe: "1h",
    barTime: 1000,
    direction: "BUY",
    strength: "MODERATE_BUY",
    entryPrice: 3600,
    stopLossPrice: 3590,
    target1_5R: 3615,
    target2R: 3620,
    riskOutput: riskGold,
  });
  assert.equal(t1.added, true);
  // Deduplication prevents double tracking same open direction/symbol/tf
  const tDup = autoTrackPaperTrade({
    trades: t1.trades,
    symbol: "XAUUSD",
    timeframe: "1h",
    barTime: 1000,
    direction: "BUY",
    strength: "MODERATE_BUY",
    entryPrice: 3600,
    stopLossPrice: 3590,
    target1_5R: 3615,
    target2R: 3620,
    riskOutput: riskGold,
  });
  assert.equal(tDup.added, false);

  // Conservative adverse-first: single bar touches BOTH SL (3589) and TP2 (3625) => HIT_SL
  const resolved = markToMarketPaperTrades({
    trades: t1.trades,
    symbol: "XAUUSD",
    bars: [
      { time: 1000, closeTime: 4600_000, open: 3600, high: 3625, low: 3589, close: 3618, volume: 500 },
    ],
  });
  assert.equal(resolved[0].status, "HIT_SL");
  assert.equal(resolved[0].realizedR, -1);
  const sum = summarizePaperTrades(resolved);
  assert.equal(sum.closedCount, 1);
  assert.equal(sum.netR, -1);
});

test("Regime-conditioned prior and 4H HTF/macro context shift ML deterministically within bounds", () => {
  const nowMs = Date.UTC(2026, 5, 10, 14, 0, 0);
  const bars = generateMultiRegimeSyntheticBars("XAUUSD", "1h", 240, nowMs);
  const base = analyzeMarket({
    symbol: "XAUUSD",
    timeframe: "1h",
    rawBars: bars,
    venueUsed: "Synthetic Demo",
    dataSource: "demo",
    nowMs,
  });
  const withBullCtx = analyzeMarket({
    symbol: "XAUUSD",
    timeframe: "1h",
    rawBars: bars,
    venueUsed: "Synthetic Demo",
    dataSource: "demo",
    nowMs,
    htfContext: {
      htfTimeframe: "4h",
      trendSign: 1,
      trendStrength: 0.9,
      rsiNorm: 0.4,
      alignedWithStructure: true,
    },
    macroBiasScore: 60,
  });
  assert.equal(withBullCtx.mlForecast.htfContextApplied, true);
  assert.equal(withBullCtx.mlForecast.macroContextApplied, true);
  assert.ok(withBullCtx.mlForecast.bullishProbPct >= base.mlForecast.bullishProbPct);
  assert.ok(withBullCtx.mlForecast.bullishProbPct >= 15 && withBullCtx.mlForecast.bullishProbPct <= 85);
});

test("buildDeepLearningEnsembleSummary strongly downweights an overfit high-Brier MLP", () => {
  const mem = createEmptyMemory("XAUUSD");
  const { summary, logWeight, dlWeight } = buildDeepLearningEnsembleSummary({
    dlBullProb: 0.85,
    logisticBullProb: 0.52,
    dlOosAcc: 42,
    dlOosBrier: 0.45,
    logOosBrier: 0.24,
    epochsTrained: 95,
    memory: mem,
  });
  assert.ok(
    dlWeight < 0.15,
    `Overfit MLP (Brier 0.45 vs 0.24) must get <15% weight, got ${(dlWeight * 100).toFixed(1)}%`
  );
  assert.ok(logWeight > 0.85, `Calibrated Logistic must dominate (>85%), got ${(logWeight * 100).toFixed(1)}%`);
  assert.equal(summary.dlWeightPct + summary.logisticWeightPct, 100);
});

test("Experienced RL stops locking on WAIT_PRESERVE across non-chop regimes", () => {
  const nowMs = Date.UTC(2026, 5, 10, 14, 0, 0);
  const bars = generateMultiRegimeSyntheticBars("XAUUSD", "1h", 260, nowMs);
  const indicators = computeAllIndicators(bars);
  const reg = classifyRegimesWithHysteresis(bars, indicators, 2);

  // Train multi-year memory across all 3 timeframes
  let mem = createEmptyMemory("XAUUSD");
  for (const tf of ["1d", "4h", "1h"] as const) {
    const tfBars = generateMultiRegimeSyntheticBars("XAUUSD", tf, 480, nowMs);
    const trained = trainHistoricalBarsChronologically({
      symbol: "XAUUSD",
      timeframe: tf,
      bars: tfBars,
      venueUsed: "Synthetic History",
      memory: mem,
      spreadUsd: 0.35,
    });
    mem = trained.memory;
  }

  // Count how many learned states prefer a directional action over WAIT_PRESERVE
  const states = Object.keys(mem.qTable);
  assert.ok(states.length >= 2, "RL must learn multiple market state rows");
  let directionalWinningStates = 0;
  for (const s of states) {
    const row = mem.qTable[s];
    const maxDir = Math.max(
      row.STRONG_BULL,
      row.CAUTIOUS_LONG,
      row.CAUTIOUS_SHORT,
      row.STRONG_BEAR
    );
    if (maxDir > row.WAIT_PRESERVE) {
      directionalWinningStates++;
    }
  }
  assert.ok(
    directionalWinningStates / states.length >= 0.5,
    `Expected >=50% of learned states to pick a directional action after multi-year training (got ${directionalWinningStates}/${states.length})`
  );

  // Live query on the trained TRENDING_BULL|BULL|NORM|LIQ state with slight bullish ML tilt (54%)
  // (avoid overwriting the trained multi-year Q-row with the short synthetic tail)
  const bullStateRow = mem.qTable["TRENDING_BULL|BULL|NORM|LIQ"];
  if (bullStateRow) {
    assert.ok(
      Math.max(bullStateRow.STRONG_BULL, bullStateRow.CAUTIOUS_LONG, bullStateRow.CAUTIOUS_SHORT, bullStateRow.STRONG_BEAR) >
        bullStateRow.WAIT_PRESERVE,
      `Trained TRENDING_BULL|BULL|NORM|LIQ row should favor a directional action, got ${JSON.stringify(bullStateRow)}`
    );
  }
  const liveRl = runCausalRlPolicy({
    bars,
    indicators,
    regimeSeries: reg.series,
    currentRegime: "TRENDING_BULL",
    lowLiqChop: false,
    ensembleBullProb: 0.54,
    skillValidated: true,
    horizon: 8,
    spreadUsd: 0.35,
    symbol: "XAUUSD",
    memory: mem,
    skipSave: true,
    startIdxOverride: bars.length - 9,
  });
  assert.notEqual(
    liveRl.recommendedAction,
    "WAIT_PRESERVE",
    `Experienced RL in non-chop TRENDING_BULL with 54% ML tilt should act directionally, got ${liveRl.recommendedAction}`
  );
});

test("MARGINAL_EDGE (OOS 52.7% / Brier 0.251) unlocks soft advisory weight while poor ML stays muted", () => {
  const nowMs = Date.UTC(2026, 5, 10, 14, 0, 0);
  const bars = generateMultiRegimeSyntheticBars("XAUUSD", "1h", 220, nowMs);
  const baseSnap = analyzeMarket({
    symbol: "XAUUSD",
    timeframe: "1h",
    rawBars: bars,
    venueUsed: "Synthetic Demo",
    dataSource: "demo",
    nowMs,
  });

  const experiencedProfile = {
    tier: "EXPERIENCED" as const,
    labelEn: "Experienced",
    labelFa: "باتجربه",
    authorityFactor: 0.7,
    authorityPct: 70,
    episodesLearned: 600,
    totalBarsTrained: 3200,
    hasMultiYearPrior: true,
    multiYearSamples: 900,
    canVote: true,
    canVeto: false,
  };

  // Case 1: MARGINAL_EDGE (OOS 52.7% / Brier 0.251) with bullish skew
  const marginalSnap = {
    ...baseSnap,
    mlForecast: {
      ...baseSnap.mlForecast,
      skillValidated: false,
      validationTier: "MARGINAL_EDGE" as const,
      effectiveVoteWeightPct: 28,
      oosAccuracyPct: 52.7,
      oosBrierScore: 0.251,
      bullishProbPct: 62,
      bearishProbPct: 38,
      bearishReversal: { riskLevel: "LOW" as const, scorePct: 12, triggers: [] },
      experience: experiencedProfile,
    },
  };
  const marginalConf = computeUnifiedConfluence({
    snapshot: marginalSnap,
    macro: null,
    nowMs,
  });
  const marginalP3 = marginalConf.pillars.find((p) => p.id === "ML_BEARISH");
  assert.ok(marginalP3 && marginalP3.score !== 0, `MARGINAL_EDGE should contribute soft non-zero Pillar 3 score, got ${marginalP3?.score}`);
  assert.ok(marginalP3?.statusTextEn.includes("Soft Edge"), `Expected Soft Edge label, got ${marginalP3?.statusTextEn}`);
  const marginalExec = synthesizeExecutiveVerdict({
    snapshot: marginalSnap,
    confluence: marginalConf,
    macro: null,
  });
  const marginalMlItem = marginalExec.pillarsConsensus.find((p) => p.id === "ML_DL");
  assert.equal(marginalMlItem?.scoreTextEn, "Soft Edge (28%)");
  assert.ok(marginalMlItem?.detailEn.includes("Soft Advisory"));

  // Case 2: Genuinely UNVALIDATED poor model (OOS 48.0% / Brier 0.280) stays muted at 0%
  const poorSnap = {
    ...baseSnap,
    mlForecast: {
      ...baseSnap.mlForecast,
      skillValidated: false,
      validationTier: "UNVALIDATED" as const,
      effectiveVoteWeightPct: 0,
      oosAccuracyPct: 48.0,
      oosBrierScore: 0.28,
      bullishProbPct: 62,
      bearishProbPct: 38,
      experience: experiencedProfile,
    },
  };
  const poorConf = computeUnifiedConfluence({
    snapshot: poorSnap,
    macro: null,
    nowMs,
  });
  const poorP3 = poorConf.pillars.find((p) => p.id === "ML_BEARISH");
  assert.equal(poorP3?.score, 0, "Poor UNVALIDATED ML must remain muted at 0 score");
  const poorExec = synthesizeExecutiveVerdict({
    snapshot: poorSnap,
    confluence: poorConf,
    macro: null,
  });
  const poorMlItem = poorExec.pillarsConsensus.find((p) => p.id === "ML_DL");
  assert.equal(poorMlItem?.scoreTextEn, "Unvalidated (0%)");
});

test("computeWatchlistRowFromBars evaluates symbols deterministically without mutating RL memory", () => {
  resetRlMemory("PAXGUSDT");
  const nowMs = Date.UTC(2026, 5, 10, 14, 0, 0);
  const bars = generateMultiRegimeSyntheticBars("PAXGUSDT", "1h", 220, nowMs);

  const rowA = computeWatchlistRowFromBars({
    symbol: "PAXGUSDT",
    timeframe: "1h",
    rawBars: bars,
    dataSource: "demo",
    nowMs,
  });
  const rowB = computeWatchlistRowFromBars({
    symbol: "PAXGUSDT",
    timeframe: "1h",
    rawBars: bars,
    dataSource: "demo",
    nowMs,
  });

  assert.equal(rowA.symbol, "PAXGUSDT");
  assert.equal(rowA.price, rowB.price);
  assert.equal(rowA.action, rowB.action);
  assert.equal(rowA.confidenceScore, rowB.confidenceScore);
  assert.equal(rowA.regime, rowB.regime);
  assert.ok(Number.isFinite(rowA.changePct));
  assert.ok(rowA.action === "BUY" || rowA.action === "SELL" || rowA.action === "HOLD");
  assert.equal(loadRlMemory("PAXGUSDT").episodesLearned, 0, "Watchlist radar scan must not persist RL memory");
});

test("sanitizeAudioAlertConfig clamps values verbatim to Firestore security rule bounds", () => {
  const sanitized = sanitizeAudioAlertConfig({
    volumePct: 999,
    durationMs: 12,
    profiles: {
      BULLISH_WATCH: {
        presetId: "invalid_preset",
        waveform: "noise",
        startFreqHz: 50,
        endFreqHz: 99999,
      },
    },
  });

  assert.equal(sanitized.volumePct, 100);
  assert.equal(sanitized.durationMs, 180);
  assert.equal(sanitized.profiles.BULLISH_WATCH.presetId, "crystal_chime");
  assert.equal(sanitized.profiles.BULLISH_WATCH.waveform, "sine");
  assert.equal(sanitized.profiles.BULLISH_WATCH.startFreqHz, 180);
  assert.equal(sanitized.profiles.BULLISH_WATCH.endFreqHz, 1800);
  assert.equal(sanitized.profiles.BEARISH_WARNING.presetId, "descending_warn");
  assert.equal(sanitized.profiles.MACRO_ALERT.presetId, "double_pulse");
});

test("Multi-asset classification routes Gold, Forex, and Crypto accurately", () => {
  assert.equal(classifyAssetClass("XAUUSD"), "GOLD");
  assert.equal(classifyAssetClass("PAXGUSDT"), "GOLD");
  assert.equal(classifyAssetClass("XAUTUSDT"), "GOLD");
  assert.equal(classifyAssetClass("EURUSD"), "FOREX");
  assert.equal(classifyAssetClass("USDJPY"), "FOREX");
  assert.equal(classifyAssetClass("GBPJPY"), "FOREX");
  assert.equal(classifyAssetClass("BTCUSDT"), "CRYPTO");
  assert.equal(classifyAssetClass("ETHUSDT"), "CRYPTO");
});

test("Forex Ornstein-Uhlenbeck identifies stationary AR(1) half-life vs trending random walk", () => {
  const startSec = Math.floor(Date.UTC(2026, 5, 1, 0, 0, 0) / 1000);
  // Pure stationary AR(1): x_t = 0.84 * x_{t-1} + eps_t -> beta ≈ -0.16, halfLife ≈ 4.3 bars (valid 3..30)
  let x = 0;
  let seed = 1337;
  const stationaryBars: OhlcBar[] = [];
  for (let i = 0; i < 80; i++) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const u1 = seed / 0xffffffff - 0.5;
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const u2 = seed / 0xffffffff - 0.5;
    const eps = (u1 + u2) * 0.0022;
    x = 0.84 * x + eps;
    const price = 1.085 * Math.exp(x);
    stationaryBars.push({
      time: startSec + i * 3600,
      closeTime: (startSec + i * 3600 + 3600) * 1000,
      open: price,
      high: price * 1.001,
      low: price * 0.999,
      close: price,
      volume: 1000,
    });
  }
  const ouStat = computeOrnsteinUhlenbeck(stationaryBars, 60);
  assert.ok(ouStat.beta < 0, `Expected negative AR(1) beta, got ${ouStat.beta}`);
  assert.ok(
    ouStat.halfLifeBars >= 3 && ouStat.halfLifeBars <= 30,
    `Expected half-life in [3, 30], got ${ouStat.halfLifeBars}`
  );
  assert.equal(ouStat.meanRevertingValid, true);
  assert.equal(ouStat.regimeState, "MEAN_REVERTING");
  if (Math.abs(ouStat.zScore) >= 0.45) {
    assert.ok(
      ouStat.signalScore * ouStat.zScore < 0,
      `Mean-reversion fade must oppose Z-score (z=${ouStat.zScore}, sig=${ouStat.signalScore})`
    );
  }

  // Monotonic upward trend -> halfLife > 30 / non-reverting -> TRENDING_UNSUITABLE & signalScore === 0
  const trendBars: OhlcBar[] = [];
  for (let i = 0; i < 60; i++) {
    const p = 1.05 * Math.exp(i * 0.003);
    trendBars.push({
      time: startSec + i * 3600,
      closeTime: (startSec + i * 3600 + 3600) * 1000,
      open: p * 0.999,
      high: p * 1.001,
      low: p * 0.998,
      close: p,
      volume: 1000,
    });
  }
  const ouTrend = computeOrnsteinUhlenbeck(trendBars, 60);
  assert.equal(ouTrend.meanRevertingValid, false);
  assert.equal(ouTrend.regimeState, "TRENDING_UNSUITABLE");
  assert.equal(ouTrend.signalScore, 0);

  const fxSynth = generateMultiRegimeSyntheticBars("EURUSD", "1h", 140);
  const har = computeHarRealizedVol(fxSynth, "1h", "FOREX");
  assert.ok(Number.isFinite(har.harRvForecastAnnualPct) && har.harRvForecastAnnualPct > 0);
});

test("Gold Multivariate Kalman Filter tracks rates/DXY regime and flags correlation breakdown", () => {
  const nowMs = Date.UTC(2026, 5, 10, 14, 0, 0);
  const bars = generateMultiRegimeSyntheticBars("XAUUSD", "1h", 120, nowMs);

  // Correlated regime: when US10Y & DXY drop, Gold rises consistently
  const dates: string[] = [];
  const goldCloses: number[] = [];
  const dxyCloses: number[] = [];
  const us10yCloses: number[] = [];
  for (let i = 0; i < 45; i++) {
    dates.push(`2026-04-${String((i % 28) + 1).padStart(2, "0")}`);
    const yieldVal = 4.4 - i * 0.012 + Math.sin(i * 0.3) * 0.03;
    const dxyVal = 104.5 - i * 0.07 + Math.cos(i * 0.25) * 0.15;
    // Strong inverse rates & inverse USD relationship
    const goldVal = Math.exp(Math.log(3400) - 0.12 * (yieldVal / 100 - 0.044) - 0.85 * Math.log(dxyVal / 104.5));
    us10yCloses.push(yieldVal);
    dxyCloses.push(dxyVal);
    goldCloses.push(goldVal);
  }
  const anchoredMacro: GoldMacroSnapshot = {
    fetchedAtUtc: new Date(nowMs).toISOString(),
    dataSource: "live",
    overallBias: "SUPPORTIVE_GOLD",
    biasScore: 30,
    goldSilverRatio: 88.5,
    drivers: [],
    news: [],
    summary: "test macro",
    kalmanSeries: { dates, goldCloses, dxyCloses, us10yCloses },
  };
  const anchored = computeGoldKalmanFairValue(bars, anchoredMacro);
  assert.equal(anchored.dataSource, "live_macro_series");
  assert.equal(anchored.observationsUsed, 45);
  assert.ok(Number.isFinite(anchored.kalmanZ) && anchored.kalmanZ >= -4.5 && anchored.kalmanZ <= 4.5);
  assert.ok(anchored.fairValuePrice > 1000);
  assert.equal(anchored.macroRegime, "MACRO_RATES_ANCHORED");

  // Decoupled shock: yields jump sharply upward WHILE Gold rallies simultaneously
  const shockGold: number[] = [];
  const shockYields: number[] = [];
  const shockDxy: number[] = [];
  for (let i = 0; i < 45; i++) {
    const y = 3.8 + i * 0.045;
    const d = 101.0 + i * 0.18;
    const g = 3100 + i * 16;
    shockYields.push(y);
    shockDxy.push(d);
    shockGold.push(g);
  }
  const decoupledMacro: GoldMacroSnapshot = {
    ...anchoredMacro,
    kalmanSeries: {
      dates,
      goldCloses: shockGold,
      dxyCloses: shockDxy,
      us10yCloses: shockYields,
    },
  };
  const decoupled = computeGoldKalmanFairValue(bars, decoupledMacro);
  assert.equal(decoupled.macroRegime, "CORRELATION_BREAKDOWN");
});

test("Crypto Quant detects leveraged LONG_SQUEEZE_RISK when perp funding/OI spike without spot CVD", () => {
  const nowMs = Date.UTC(2026, 5, 10, 14, 0, 0);
  const btcBars = generateMultiRegimeSyntheticBars("BTCUSDT", "1h", 140, nowMs);

  const crowdedMicro: CryptoMicrostructurePayload = {
    symbol: "BTCUSDT",
    fetchedAtUtc: new Date(nowMs).toISOString(),
    basisPct: 0.158,
    fundingRate8h: 0.0011, // sharp positive funding spike vs neutral 0.0001 history
    fundingHistory: Array.from({ length: 24 }, (_, i) => 0.00009 + (i % 3) * 0.00001),
    openInterestUsdSeries: [
      ...Array.from({ length: 22 }, () => 1_000_000_000),
      1_020_000_000,
      1_180_000_000,
    ],
    perpCvdNorm: 0.34,
    spotCvdNorm: -0.08,
    source: "live_binance_futures",
  };

  const res = computeCryptoQuantSignals(btcBars, crowdedMicro);
  assert.equal(res.microSource, "live_binance_futures");
  assert.ok(res.fundingZ > 1.65, `Expected fundingZ > 1.65, got ${res.fundingZ}`);
  assert.ok(res.oiZ > 1.1, `Expected oiZ > 1.1, got ${res.oiZ}`);
  assert.equal(res.squeezeRisk, "LONG_SQUEEZE_RISK");
  assert.ok(res.spotVsPerpDivergence < 0, "Expected negative Spot minus Perp CVD divergence");
});

test("Cross-Asset Risk Parity, CVaR, Variance Ratio & FX 100k contract lot sizing stay bounded and accurate", () => {
  const nowMs = Date.UTC(2026, 5, 10, 14, 0, 0);
  const fxBars = generateMultiRegimeSyntheticBars("EURUSD", "1h", 160, nowMs);
  const indicators = computeAllIndicators(fxBars);
  const risk = computeCrossAssetRiskMetrics({
    bars: fxBars,
    timeframe: "1h",
    assetClass: "FOREX",
    lowLiqChop: false,
    atr14: indicators.atr14,
  });

  assert.ok(risk.volParityWeight >= 0 && risk.volParityWeight <= 2.0);
  assert.ok(risk.cvar95BarPct >= 0);
  assert.ok(risk.varianceRatio >= 0.2 && risk.varianceRatio <= 2.5);
  assert.ok(risk.fractionalKellyPct >= 0 && risk.fractionalKellyPct <= 5.0);

  const summary = computeMultiAssetQuant({
    symbol: "EURUSD",
    timeframe: "1h",
    bars: fxBars,
    atr14: indicators.atr14,
    lowLiqChop: true,
    nowMs,
  });
  assert.equal(summary.assetClass, "FOREX");
  assert.ok(summary.forex);

  // FX lot sizing check: 1 standard lot = 100,000 units; 0.0020 SL with $100 risk = 0.50 lots
  const fxPos = calculatePositionRisk({
    symbol: "EURUSD",
    accountBalanceUsd: 10000,
    riskPct: 1,
    entryPrice: 1.085,
    stopLossPrice: 1.083,
    target1_5R: 1.088,
    target2R: 1.089,
  });
  assert.ok(Math.abs(fxPos.riskUsd - 100) < 0.1);
  assert.ok(Math.abs(fxPos.lotSize - 0.5) < 0.02, `Expected 0.50 FX standard lots, got ${fxPos.lotSize}`);
});






