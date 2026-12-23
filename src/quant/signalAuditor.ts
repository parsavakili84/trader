/**
 * Causal Historical Signal Auditor & Persistent LocalStorage Alert Journal.
 *
 * - Replays Mirza 1H OB, IFVG V2, and Unified Confluence signals across loaded closed bars
 *   with zero look-ahead (`confirmedAtIndex <= barIndex`).
 * - Evaluates 12, 24, and 48-bar forward outcomes using conservative `adverse_first` resolution.
 * - Adjusts `netR` for spread/slippage friction (`spreadUsd`).
 * - Computes Wilson 95% confidence intervals and flags N < 30 low-sample warnings honestly.
 */

import { isScheduledMarketClosure } from "./marketSchedule";
import { computeWilson95 } from "./researchStats";
import { detectIfvgZonesAt, evaluateMirzaSmcSetupAt } from "./smcPlaybook";
import { TIMEFRAME_MS } from "./syntheticData";
import type {
  AnalysisSnapshot,
  AuditedSignalRow,
  AuditHorizonBars,
  AuditHorizonSummary,
  ConfluenceTier,
  Direction,
  JournalEntry,
  OhlcBar,
  OutcomeStatus,
  SignalAuditSummary,
  Timeframe,
} from "./types";

const AUDIT_HORIZONS: AuditHorizonBars[] = [12, 24, 48];

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function round4(v: number): number {
  return Math.round(v * 10000) / 10000;
}

function median(vals: number[]): number {
  if (!vals.length) return 0;
  const s = [...vals].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 0 ? (s[mid - 1] + s[mid]) / 2 : s[mid];
}

export function evaluateAuditedOutcome(params: {
  bars: OhlcBar[];
  entryIndex: number;
  direction: Direction;
  entryPrice: number;
  invalidationLevel: number;
  atrAtEntry: number;
  horizonBars: AuditHorizonBars;
  stepMs: number;
  spreadUsd: number;
  symbol?: string;
  timeframe?: Timeframe;
  requiresZoneRetest?: boolean;
  zoneLow?: number;
  zoneHigh?: number;
  retestExpiryBars?: number;
}): {
  status: OutcomeStatus;
  resolved: boolean;
  mfePrice: number;
  maePrice: number;
  mfePct: number;
  maePct: number;
  mfeAtr: number;
  maeAtr: number;
  mfeR: number;
  maeR: number;
  netR: number;
} {
  const {
    bars,
    entryIndex,
    direction,
    entryPrice,
    invalidationLevel,
    atrAtEntry,
    horizonBars,
    stepMs,
    spreadUsd,
    symbol = "BTCUSDT",
    timeframe = "1h",
    requiresZoneRetest = false,
    zoneLow,
    zoneHigh,
    retestExpiryBars = 24,
  } = params;

  const emptyResult = (status: OutcomeStatus) => ({
    status,
    resolved: false,
    mfePrice: 0,
    maePrice: 0,
    mfePct: 0,
    maePct: 0,
    mfeAtr: 0,
    maeAtr: 0,
    mfeR: 0,
    maeR: 0,
    netR: 0,
  });

  // For limit/retest POI signals (Mirza OB), verify price actually taps the zone before invalidating
  let evalIndex = entryIndex;
  let effectiveEntry = entryPrice;
  if (
    requiresZoneRetest &&
    zoneLow !== undefined &&
    zoneHigh !== undefined &&
    zoneHigh >= zoneLow
  ) {
    const startBar = bars[entryIndex];
    const alreadyInZone =
      startBar && startBar.low <= zoneHigh && startBar.high >= zoneLow;

    if (!alreadyInZone) {
      const scanLimit = Math.min(bars.length - 1, entryIndex + Math.max(1, retestExpiryBars));
      let filled = false;
      for (let k = entryIndex + 1; k <= scanLimit; k++) {
        const kb = bars[k];
        const invalidatedFirst =
          direction === "BULLISH" ? kb.close <= invalidationLevel : kb.close >= invalidationLevel;
        if (invalidatedFirst) {
          return emptyResult("UNFILLED_NO_RETEST");
        }
        if (kb.low <= zoneHigh && kb.high >= zoneLow) {
          evalIndex = k;
          effectiveEntry =
            direction === "BULLISH"
              ? Math.min(kb.high, Math.max(kb.low, zoneHigh))
              : Math.max(kb.low, Math.min(kb.high, zoneLow));
          filled = true;
          break;
        }
      }
      if (!filled) {
        return emptyResult("UNFILLED_NO_RETEST");
      }
    }
  }

  const riskDist = Math.abs(effectiveEntry - invalidationLevel);
  if (riskDist <= Math.max(1e-6, spreadUsd * 1.1) || effectiveEntry <= 0) {
    return emptyResult("INCOMPLETE_GAP");
  }

  const endIndex = evalIndex + horizonBars;
  if (endIndex >= bars.length) {
    return emptyResult("PENDING");
  }

  for (let i = evalIndex + 1; i <= endIndex; i++) {
    const deltaMs = (bars[i].time - bars[i - 1].time) * 1000;
    if (deltaMs > stepMs * 1.15) {
      if (isScheduledMarketClosure(symbol, bars[i - 1].time, bars[i].time, timeframe)) {
        continue;
      }
      return emptyResult("INCOMPLETE_GAP");
    }
  }

  const tp1 = direction === "BULLISH" ? effectiveEntry + riskDist : effectiveEntry - riskDist;
  const tp2 = direction === "BULLISH" ? effectiveEntry + 2 * riskDist : effectiveEntry - 2 * riskDist;
  const frictionR = Math.max(0, spreadUsd) / riskDist;
  const safeAtr = Math.max(atrAtEntry, riskDist * 0.5, 1e-6);

  let maxFavPrice = 0;
  let maxAdvPrice = 0;
  let reached1R = false;

  for (let i = evalIndex + 1; i <= endIndex; i++) {
    const b = bars[i];
    const favPrice = direction === "BULLISH" ? b.high - effectiveEntry : effectiveEntry - b.low;
    const advPrice = direction === "BULLISH" ? effectiveEntry - b.low : b.high - effectiveEntry;

    if (favPrice > maxFavPrice) maxFavPrice = favPrice;
    if (advPrice > maxAdvPrice) maxAdvPrice = advPrice;

    const hitInvalidation =
      direction === "BULLISH" ? b.low <= invalidationLevel : b.high >= invalidationLevel;
    const hitTp2 = direction === "BULLISH" ? b.high >= tp2 : b.low <= tp2;
    const hitTp1 = direction === "BULLISH" ? b.high >= tp1 : b.low <= tp1;

    // Strict adverse_first tie-breaking: SL takes precedence over TP on the same candle
    if (hitInvalidation) {
      const mfeP = Math.max(0, maxFavPrice);
      const maeP = Math.max(riskDist, maxAdvPrice);
      return {
        status: "LOSS_INVALIDATED",
        resolved: true,
        mfePrice: round2(mfeP),
        maePrice: round2(maeP),
        mfePct: round2((mfeP / effectiveEntry) * 100),
        maePct: round2((maeP / effectiveEntry) * 100),
        mfeAtr: round2(mfeP / safeAtr),
        maeAtr: round2(maeP / safeAtr),
        mfeR: round2(mfeP / riskDist),
        maeR: round2(maeP / riskDist),
        netR: round2(-(1 + frictionR)),
      };
    }

    if (hitTp2) {
      const mfeP = Math.max(2 * riskDist, maxFavPrice);
      const maeP = Math.max(0, maxAdvPrice);
      return {
        status: "WIN_2R",
        resolved: true,
        mfePrice: round2(mfeP),
        maePrice: round2(maeP),
        mfePct: round2((mfeP / effectiveEntry) * 100),
        maePct: round2((maeP / effectiveEntry) * 100),
        mfeAtr: round2(mfeP / safeAtr),
        maeAtr: round2(maeP / safeAtr),
        mfeR: round2(mfeP / riskDist),
        maeR: round2(maeP / riskDist),
        netR: round2(2.0 - frictionR),
      };
    }

    if (hitTp1) reached1R = true;
  }

  const mfeP = Math.max(0, maxFavPrice);
  const maeP = Math.max(0, maxAdvPrice);
  const endCloseR =
    direction === "BULLISH"
      ? (bars[endIndex].close - effectiveEntry) / riskDist
      : (effectiveEntry - bars[endIndex].close) / riskDist;
  const netR = reached1R ? Math.max(0.5, 1.0 - frictionR) : endCloseR - frictionR;

  return {
    status: reached1R ? "WIN_1R" : "EXPIRED_FLAT",
    resolved: true,
    mfePrice: round2(mfeP),
    maePrice: round2(maeP),
    mfePct: round2((mfeP / effectiveEntry) * 100),
    maePct: round2((maeP / effectiveEntry) * 100),
    mfeAtr: round2(mfeP / safeAtr),
    maeAtr: round2(maeP / safeAtr),
    mfeR: round2(mfeP / riskDist),
    maeR: round2(maeP / riskDist),
    netR: round2(netR),
  };
}

export function runCausalSignalAudit(
  snapshot: AnalysisSnapshot,
  spreadUsd = 0.35
): SignalAuditSummary {
  const bars = snapshot.bars;
  const n = bars.length;
  const stepMs = TIMEFRAME_MS[snapshot.timeframe];
  const cleanSpread = Math.max(0, spreadUsd);

  if (n < 60) {
    return {
      spreadUsd: cleanSpread,
      totalUniqueSignals: 0,
      horizons: AUDIT_HORIZONS.map((h) => ({
        horizonBars: h,
        totalSignals: 0,
        resolvedCount: 0,
        pendingOrGapCount: 0,
        winsCount: 0,
        lossesCount: 0,
        precisionWilson: computeWilson95(0, 0),
        falsePositiveRate: 0,
        avgNetR: 0,
        medianMfePct: 0,
        medianMaePct: 0,
        medianMfeAtr: 0,
        medianMaeAtr: 0,
        lowSampleWarning: true,
      })),
      rows: [],
    };
  }

  interface CandidateSignal {
    barIndex: number;
    barTime: number;
    sourceEngine: "CONFLUENCE" | "MIRZA_OB" | "IFVG";
    tier: ConfluenceTier;
    direction: Direction;
    entryPrice: number;
    invalidationLevel: number;
    target2R: number;
    atrAtEntry: number;
    requiresZoneRetest: boolean;
    zoneLow?: number;
    zoneHigh?: number;
  }

  const candidates: CandidateSignal[] = [];
  const structBars = new Set(snapshot.structureEvents.map((e) => e.index));
  const startBar = Math.max(40, n - 170);
  let lastAcceptedIdx = -10;

  for (let idx = startBar; idx <= n - 2; idx++) {
    // Evaluate on confirmed structure breaks or regular 5-bar checkpoints
    const shouldCheck = structBars.has(idx) || (idx - startBar) % 5 === 0;
    if (!shouldCheck || idx - lastAcceptedIdx < 4) continue;

    const atr = snapshot.indicators.atr14[idx];
    if (atr === null || atr <= 0) continue;

    const closePrice = bars[idx].close;
    const mirza = evaluateMirzaSmcSetupAt(bars, snapshot.zones, snapshot.pivots, idx);
    const ifvgs = detectIfvgZonesAt(bars, snapshot.pivots, idx);
    const activeIfvg = ifvgs.find((z) => z.status === "RETEST_SIGNAL");

    const e20 = snapshot.indicators.ema20[idx] ?? closePrice;
    const e50 = snapshot.indicators.ema50[idx] ?? closePrice;
    const reg = snapshot.regime.series[idx] ?? "RANGING";

    let sourceEngine: CandidateSignal["sourceEngine"] = "CONFLUENCE";
    let direction: Direction = e20 >= e50 ? "BULLISH" : "BEARISH";
    let entryPrice = closePrice;
    let sl = direction === "BULLISH" ? closePrice - atr * 1.35 : closePrice + atr * 1.35;
    let tier: ConfluenceTier = "WATCHLIST";
    let requiresZoneRetest = false;
    let zoneLow: number | undefined;
    let zoneHigh: number | undefined;

    const mirzaMid = (mirza.poiLower + mirza.poiUpper) / 2;
    const mirzaDistAtr = Math.abs(mirzaMid - closePrice) / atr;

    if (activeIfvg && activeIfvg.retestTime === bars[idx].time) {
      sourceEngine = "IFVG";
      direction = activeIfvg.invertedDirection;
      entryPrice = closePrice;
      const ifvgSlDist = Math.abs(entryPrice - activeIfvg.structuralSl);
      sl =
        ifvgSlDist <= atr * 3.5 &&
        ((direction === "BULLISH" && activeIfvg.structuralSl < entryPrice) ||
          (direction === "BEARISH" && activeIfvg.structuralSl > entryPrice))
          ? activeIfvg.structuralSl
          : direction === "BULLISH"
            ? entryPrice - atr * 1.35
            : entryPrice + atr * 1.35;
      tier = activeIfvg.htfContextAligned ? "TIER_1_HIGH" : "TIER_2_MODERATE";
    } else if (structBars.has(idx)) {
      // Breakout / BOS entry at bar close uses structural/ATR-bounded stop (never distant OB stop)
      sourceEngine = "CONFLUENCE";
      const ev = snapshot.structureEvents.find((e) => e.index === idx);
      if (ev) direction = ev.direction;
      entryPrice = closePrice;
      sl = direction === "BULLISH" ? entryPrice - atr * 1.35 : entryPrice + atr * 1.35;
      tier =
        (direction === "BULLISH" && reg === "TRENDING_BULL") ||
        (direction === "BEARISH" && reg === "TRENDING_BEAR")
          ? "TIER_2_MODERATE"
          : "WATCHLIST";
    } else if (
      mirza.active &&
      mirza.thirdCandleRulePassed &&
      (mirza.chochBroken || mirza.idmSwept) &&
      mirzaDistAtr <= 4.5
    ) {
      // Zone Retest setup uses the POI boundary & its own SL — requires price to tap POI first
      sourceEngine = "MIRZA_OB";
      direction = mirza.direction;
      requiresZoneRetest = true;
      zoneLow = mirza.poiLower;
      zoneHigh = mirza.poiUpper;
      entryPrice = mirza.entryLevel;
      const mirzaValidSl =
        direction === "BULLISH"
          ? mirza.stage2SafeStopLoss < entryPrice
          : mirza.stage2SafeStopLoss > entryPrice;
      sl = mirzaValidSl
        ? mirza.stage2SafeStopLoss
        : direction === "BULLISH"
          ? entryPrice - atr * 1.35
          : entryPrice + atr * 1.35;
      tier = mirza.chochBroken && mirza.idmSwept ? "TIER_1_HIGH" : "TIER_2_MODERATE";
    } else {
      continue;
    }

    const risk = Math.abs(entryPrice - sl);
    if (risk < Math.max(cleanSpread * 1.8, entryPrice * 0.0012)) {
      sl = direction === "BULLISH" ? entryPrice - atr * 1.35 : entryPrice + atr * 1.35;
    }

    const finalRisk = Math.abs(entryPrice - sl);
    const target2R =
      direction === "BULLISH" ? entryPrice + 2 * finalRisk : entryPrice - 2 * finalRisk;

    candidates.push({
      barIndex: idx,
      barTime: bars[idx].time,
      sourceEngine,
      tier,
      direction,
      entryPrice: round2(entryPrice),
      invalidationLevel: round2(sl),
      target2R: round2(target2R),
      atrAtEntry: atr,
      requiresZoneRetest,
      zoneLow,
      zoneHigh,
    });
    lastAcceptedIdx = idx;
  }

  const rows: AuditedSignalRow[] = [];
  for (const c of candidates) {
    for (const h of AUDIT_HORIZONS) {
      const outcome = evaluateAuditedOutcome({
        bars,
        entryIndex: c.barIndex,
        direction: c.direction,
        entryPrice: c.entryPrice,
        invalidationLevel: c.invalidationLevel,
        atrAtEntry: c.atrAtEntry,
        horizonBars: h,
        stepMs,
        spreadUsd: cleanSpread,
        symbol: snapshot.symbol,
        timeframe: snapshot.timeframe,
        requiresZoneRetest: c.requiresZoneRetest,
        zoneLow: c.zoneLow,
        zoneHigh: c.zoneHigh,
        retestExpiryBars: 24,
      });

      rows.push({
        id: `audit-${c.barIndex}-${h}`,
        barIndex: c.barIndex,
        barTime: c.barTime,
        sourceEngine: c.sourceEngine,
        tier: c.tier,
        direction: c.direction,
        entryPrice: c.entryPrice,
        invalidationLevel: c.invalidationLevel,
        target2R: c.target2R,
        atrAtEntry: round2(c.atrAtEntry),
        horizonBars: h,
        ...outcome,
      });
    }
  }

  const horizons: AuditHorizonSummary[] = AUDIT_HORIZONS.map((h) => {
    const hRows = rows.filter((r) => r.horizonBars === h);
    const resolved = hRows.filter((r) => r.resolved);
    const wins = resolved.filter((r) => r.status === "WIN_1R" || r.status === "WIN_2R").length;
    const losses = resolved.filter((r) => r.status === "LOSS_INVALIDATED").length;
    const wilson = computeWilson95(wins, resolved.length);
    const fpr = resolved.length > 0 ? round4(1 - wilson.rate) : 0;
    const avgNetR =
      resolved.length > 0
        ? round2(resolved.reduce((acc, r) => acc + r.netR, 0) / resolved.length)
        : 0;

    return {
      horizonBars: h,
      totalSignals: hRows.length,
      resolvedCount: resolved.length,
      pendingOrGapCount: hRows.length - resolved.length,
      winsCount: wins,
      lossesCount: losses,
      precisionWilson: wilson,
      falsePositiveRate: fpr,
      avgNetR,
      medianMfePct: round2(median(resolved.map((r) => r.mfePct))),
      medianMaePct: round2(median(resolved.map((r) => r.maePct))),
      medianMfeAtr: round2(median(resolved.map((r) => r.mfeAtr))),
      medianMaeAtr: round2(median(resolved.map((r) => r.maeAtr))),
      lowSampleWarning: resolved.length < 30,
    };
  });

  return {
    spreadUsd: cleanSpread,
    totalUniqueSignals: candidates.length,
    horizons,
    rows: rows.slice().reverse(),
  };
}

// ---------- Persistent Alert Journal (localStorage + CSV / JSON Export) ----------

const JOURNAL_STORAGE_KEY = "market_radar_alert_journal_v1";

export function loadJournalEntries(): JournalEntry[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(JOURNAL_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as JournalEntry[]) : [];
  } catch {
    return [];
  }
}

export function saveJournalEntries(entries: JournalEntry[]): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(JOURNAL_STORAGE_KEY, JSON.stringify(entries.slice(0, 120)));
  } catch {
    // ignore storage quota errors
  }
}

export function upsertJournalEntriesFromSnapshot(
  existing: JournalEntry[],
  snapshot: AnalysisSnapshot,
  audit: SignalAuditSummary,
  currentVerdict: {
    tier: ConfluenceTier;
    direction: Direction | "NEUTRAL";
    score: number;
    invalidationLevel: number;
    target1_5R: number;
    target2R: number;
    supportingFactorsEn: string[];
    conflictsEn: string[];
  }
): JournalEntry[] {
  const map = new Map<string, JournalEntry>();
  for (const e of existing) map.set(e.id, e);

  const lastBar = snapshot.bars[snapshot.bars.length - 1];

  // Record active confluence signal if Tier 1 or Tier 2 or Watchlist
  if (lastBar && currentVerdict.direction !== "NEUTRAL" && currentVerdict.tier !== "NO_ALERT") {
    const liveId = `${snapshot.symbol}-${snapshot.timeframe}-${lastBar.time}-LIVE`;
    if (!map.has(liveId)) {
      map.set(liveId, {
        id: liveId,
        symbol: snapshot.symbol,
        timeframe: snapshot.timeframe,
        signalTimeSec: lastBar.time,
        sourceEngine: "CONFLUENCE",
        tier: currentVerdict.tier,
        direction: currentVerdict.direction,
        score: currentVerdict.score,
        regime: snapshot.regime.current,
        entryPrice: lastBar.close,
        invalidationLevel: currentVerdict.invalidationLevel,
        target1_5R: currentVerdict.target1_5R,
        target2R: currentVerdict.target2R,
        supportingSummary: currentVerdict.supportingFactorsEn.slice(0, 2).join(" | "),
        conflictSummary: currentVerdict.conflictsEn.slice(0, 2).join(" | ") || "None",
        outcomeStatus: "PENDING",
        netR: null,
        mfeR: null,
        maeR: null,
        recordedAtUtc: new Date().toISOString(),
      });
    }
  }

  // Seed/update recent audited 12-bar outcomes so journal demonstrates resolved + pending rows immediately
  const recentAudited = audit.rows.filter((r) => r.horizonBars === 12).slice(0, 12);
  for (const r of recentAudited) {
    const id = `${snapshot.symbol}-${snapshot.timeframe}-${r.barTime}-${r.sourceEngine}`;
    const prev = map.get(id);
    if (!prev) {
      const riskDist = Math.abs(r.entryPrice - r.invalidationLevel);
      const t15 =
        r.direction === "BULLISH" ? r.entryPrice + riskDist * 1.5 : r.entryPrice - riskDist * 1.5;
      map.set(id, {
        id,
        symbol: snapshot.symbol,
        timeframe: snapshot.timeframe,
        signalTimeSec: r.barTime,
        sourceEngine: r.sourceEngine,
        tier: r.tier,
        direction: r.direction,
        score: r.tier === "TIER_1_HIGH" ? 76 : r.tier === "TIER_2_MODERATE" ? 60 : 46,
        regime: snapshot.regime.current,
        entryPrice: r.entryPrice,
        invalidationLevel: r.invalidationLevel,
        target1_5R: round2(t15),
        target2R: r.target2R,
        supportingSummary: `Causal ${r.sourceEngine} replay at bar #${r.barIndex}`,
        conflictSummary: "Audited with adverse_first + spread friction",
        outcomeStatus: r.status,
        netR: r.resolved ? r.netR : null,
        mfeR: r.resolved ? r.mfeR : null,
        maeR: r.resolved ? r.maeR : null,
        recordedAtUtc: new Date(r.barTime * 1000).toISOString(),
      });
    } else if (prev.outcomeStatus === "PENDING" && r.resolved) {
      map.set(id, {
        ...prev,
        outcomeStatus: r.status,
        netR: r.netR,
        mfeR: r.mfeR,
        maeR: r.maeR,
      });
    }
  }

  return Array.from(map.values())
    .sort((a, b) => b.signalTimeSec - a.signalTimeSec)
    .slice(0, 120);
}

export function journalToCsv(entries: JournalEntry[]): string {
  const esc = (v: unknown) => {
    const s = String(v ?? "");
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const header = [
    "id",
    "symbol",
    "timeframe",
    "utc_time",
    "engine",
    "tier",
    "direction",
    "score",
    "regime",
    "entry_price",
    "invalidation_level",
    "target_1_5R",
    "target_2R",
    "outcome_status",
    "net_R",
    "mfe_R",
    "mae_R",
    "supporting_summary",
    "conflict_summary",
  ].join(",");

  const lines = entries.map((e) =>
    [
      e.id,
      e.symbol,
      e.timeframe,
      new Date(e.signalTimeSec * 1000).toISOString(),
      e.sourceEngine,
      e.tier,
      e.direction,
      e.score,
      e.regime,
      e.entryPrice,
      e.invalidationLevel,
      e.target1_5R,
      e.target2R,
      e.outcomeStatus,
      e.netR ?? "",
      e.mfeR ?? "",
      e.maeR ?? "",
      e.supportingSummary,
      e.conflictSummary,
    ]
      .map(esc)
      .join(",")
  );
  return [header, ...lines].join("\n");
}

export function journalToJson(entries: JournalEntry[]): string {
  return JSON.stringify(entries, null, 2);
}
