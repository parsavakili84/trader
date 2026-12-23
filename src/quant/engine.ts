/**
 * Market Radar Master Deterministic Analysis Orchestrator & Data Fetcher.
 * Strictly READ-ONLY: zero order placement, zero private API keys.
 */

import { getApiUrl, hasApiBackend } from "./apiBase";
import { runDataHygieneGate } from "./hygiene";
import { computeAllIndicators } from "./indicators";
import { runMlDirectionalForecast } from "./mlModel";
import { classifyRegimesWithHysteresis } from "./regime";
import { computeResearchAnalytics } from "./researchStats";
import { computeGoldLiquidityLevels } from "./liquidity";
import { buildSmcPlaybookSnapshot } from "./smcPlaybook";
import { classifyAssetClass, computeMultiAssetQuant } from "./multiAssetQuant";
import {
  computeVolumeProfile,
  detectConfirmedFractalPivots,
  detectStructureEvents,
  detectZones,
} from "./structure";
import { generateMultiRegimeSyntheticBars, roundPrice, TIMEFRAME_MS } from "./syntheticData";
import type {
  AlertCard,
  AnalysisSnapshot,
  BriefingResult,
  CryptoMicrostructurePayload,
  DataMode,
  Direction,
  FeedHealthItem,
  GoldMacroSnapshot,
  HtfMlContext,
  OhlcBar,
  Timeframe,
  TimeframeProfileId,
  UserConfig,
  Venue,
} from "./types";

export const JARGON_GLOSSARY: Record<string, string> = {
  BOS: "Break of Structure — a closed candle beyond a prior confirmed swing pivot in the direction of the prevailing trend.",
  CHoCH:
    "Change of Character — the first confirmed structural break in the opposite direction of the previous trend.",
  FVG: "Fair Value Gap — a 3-candle price imbalance where candle 1 and candle 3 wicks do not overlap.",
  OB: "Order Block — the last opposing candle before a strong structural displacement impulse.",
  RVOL: "Relative Volume — current bar volume divided by the trailing 20-bar average volume (1.0x = normal).",
  POC: "Point of Control — the price level with the highest traded volume inside the lookback window.",
  VAH: "Value Area High — upper price boundary of the zone containing 70% of traded volume.",
  VAL: "Value Area Low — lower price boundary of the zone containing 70% of traded volume.",
  "MFE / MAE":
    "Max Favorable / Max Adverse Excursion — furthest hypothetical move in your favor or against you before horizon expiry, measured in R multiples.",
  PSI: "Population Stability Index — measures distribution shift between baseline and recent feature windows (<0.10 stable, >=0.25 drift warning).",
};

export const PROFILE_TIMEFRAMES: Record<
  TimeframeProfileId,
  { label: string; timeframes: Timeframe[]; defaultTf: Timeframe }
> = {
  swing: { label: "Swing (4H / 1H / 15m)", timeframes: ["4h", "1h", "15m"], defaultTf: "1h" },
  intraday: { label: "Intraday (1H / 15m / 5m)", timeframes: ["1h", "15m", "5m"], defaultTf: "15m" },
  position: { label: "Position (1D / 4H / 1H)", timeframes: ["1d", "4h", "1h"], defaultTf: "4h" },
};

export const SYMBOL_LABELS: Record<string, string> = {
  XAUUSD: "Gold Spot / COMEX (oz)",
  PAXGUSDT: "PAX Gold 24/7 (1:1 oz)",
  XAUTUSDT: "Tether Gold 24/7 (1:1 oz)",
  XAGUSD: "Silver Spot (oz)",
  EURUSD: "EUR / USD Forex Spot",
  GBPUSD: "GBP / USD Forex Spot",
  USDJPY: "USD / JPY Forex Spot",
  AUDUSD: "AUD / USD Forex Spot",
  USDCAD: "USD / CAD Forex Spot",
  USDCHF: "USD / CHF Forex Spot",
  NZDUSD: "NZD / USD Forex Spot",
  EURJPY: "EUR / JPY Forex Cross",
  GBPJPY: "GBP / JPY Forex Cross",
  BTCUSDT: "Bitcoin / USDT",
  ETHUSDT: "Ethereum / USDT",
  SOLUSDT: "Solana / USDT",
};

export const DEFAULT_USER_CONFIG: UserConfig = {
  wizardCompleted: false,
  watchlistPreset: "gold_focus",
  symbols: ["XAUUSD", "PAXGUSDT", "XAUTUSDT"],
  primaryVenue: "binance",
  timeframeProfile: "swing",
  scanIntervalSec: 900,
  preferredMode: "live",
};

function formatPriceStr(price: number, symbol?: string): string {
  const d = price >= 1000 ? 2 : price >= 10 ? 3 : 5;
  const pfx = symbol && classifyAssetClass(symbol) === "FOREX" ? "" : "$";
  return `${pfx}${price.toLocaleString("en-US", {
    minimumFractionDigits: d,
    maximumFractionDigits: d,
  })}`;
}

export function buildPlainEnglishAlerts(
  symbol: string,
  timeframe: Timeframe,
  bars: OhlcBar[],
  indicators: ReturnType<typeof computeAllIndicators>,
  structureEvents: ReturnType<typeof detectStructureEvents>,
  zones: ReturnType<typeof detectZones>,
  volumeProfile: ReturnType<typeof computeVolumeProfile>,
  regime: ReturnType<typeof classifyRegimesWithHysteresis>
): AlertCard[] {
  const n = bars.length;
  if (n < 30) return [];
  const last = n - 1;
  const lastBar = bars[last];
  const price = lastBar.close;
  const atr = indicators.atr14[last] ?? Math.max(price * 0.008, lastBar.high - lastBar.low);
  const rsi = indicators.rsi14[last] ?? 50;
  const rvol = indicators.rvol20[last] ?? 1;
  const e20 = indicators.ema20[last] ?? price;
  const e50 = indicators.ema50[last] ?? price;

  const latestStructure = structureEvents[structureEvents.length - 1] ?? null;
  const activeZones = zones.filter((z) => !z.mitigated);
  const recentDiv = indicators.divergences[indicators.divergences.length - 1] ?? null;

  const primaryDir: Direction =
    latestStructure?.direction ?? (e20 >= e50 ? "BULLISH" : "BEARISH");

  const fmtPx = (px: number) => formatPriceStr(px, symbol);
  const buildCard = (
    id: string,
    direction: Direction,
    setupName: string,
    isSecondary: boolean
  ): AlertCard => {
    const slMult = regime.current === "HIGH_VOL_SHOCK" ? 1.8 : 1.35;
    const rawInv = direction === "BULLISH" ? price - slMult * atr : price + slMult * atr;
    const inv = roundPrice(rawInv, price);
    const riskDist = Math.abs(price - inv);
    const t1 = roundPrice(direction === "BULLISH" ? price + riskDist : price - riskDist, price);
    const t2 = roundPrice(
      direction === "BULLISH" ? price + 2 * riskDist : price - 2 * riskDist,
      price
    );

    const nearMatchingZone = activeZones
      .filter((z) => z.direction === direction && Math.abs((z.top + z.bottom) / 2 - price) <= atr * 4.5)
      .slice(-1)[0];
    const distantZone = !nearMatchingZone
      ? activeZones.filter((z) => z.direction === direction).slice(-1)[0]
      : undefined;
    const whyAlert: string[] = [];
    const termsUsed = new Set<string>(["RVOL", "POC"]);

    if (latestStructure && latestStructure.direction === direction) {
      whyAlert.push(
        `Confirmed ${latestStructure.type} (${direction.toLowerCase()}) closed beyond ${fmtPx(latestStructure.breakLevel)} after strict 3-bar pivot confirmation.`
      );
      termsUsed.add(latestStructure.type);
    } else if ((direction === "BULLISH" && e20 >= e50) || (direction === "BEARISH" && e20 < e50)) {
      whyAlert.push(
        `EMA 20 (${fmtPx(e20)}) sits ${e20 >= e50 ? "above" : "below"} EMA 50 (${fmtPx(e50)}) — aligned with ${direction.toLowerCase()} bias (ADX ${regime.adx.toFixed(1)}).`
      );
    } else {
      whyAlert.push(
        `Counter-EMA setup: EMA 20 (${fmtPx(e20)}) sits ${e20 >= e50 ? "above" : "below"} EMA 50 (${fmtPx(e50)}), so treat as tactical ${isSecondary ? "mean-reversion" : "reaction"} only (ADX ${regime.adx.toFixed(1)}).`
      );
    }

    const dirWordLower = direction === "BULLISH" ? "bullish" : "bearish";
    if (nearMatchingZone) {
      const zLabel = nearMatchingZone.kind === "FVG" ? "FVG" : "OB";
      whyAlert.push(
        `Unmitigated ${dirWordLower} ${zLabel} zone sits nearby between ${fmtPx(nearMatchingZone.bottom)} and ${fmtPx(nearMatchingZone.top)}, offering a clear reference area.`
      );
      termsUsed.add(zLabel);
    } else if (distantZone) {
      const zLabel = distantZone.kind === "FVG" ? "FVG" : "OB";
      whyAlert.push(
        `Distant HTF context: nearest unmitigated ${dirWordLower} ${zLabel} sits far away at ${fmtPx(distantZone.bottom)}–${fmtPx(distantZone.top)} (>4.5 ATR from spot).`
      );
      termsUsed.add(zLabel);
    }

    if (price > volumeProfile.vah) {
      whyAlert.push(
        `Price is trading above Value Area High (${fmtPx(volumeProfile.vah)}) with POC anchored at ${fmtPx(volumeProfile.poc)}.`
      );
      termsUsed.add("VAH");
    } else if (price < volumeProfile.val) {
      whyAlert.push(
        `Price is trading below Value Area Low (${fmtPx(volumeProfile.val)}) with POC anchored at ${fmtPx(volumeProfile.poc)}.`
      );
      termsUsed.add("VAL");
    } else {
      whyAlert.push(
        `Price is rotating inside the 70% Value Area (${fmtPx(volumeProfile.val)}–${fmtPx(volumeProfile.vah)}), near POC at ${fmtPx(volumeProfile.poc)}.`
      );
      termsUsed.add("VAH");
      termsUsed.add("VAL");
    }

    if (recentDiv && last - recentDiv.index <= 16 && recentDiv.direction === direction) {
      whyAlert.push(
        `Confirmed causal ${recentDiv.direction.toLowerCase()} RSI divergence printed recently (RSI ${recentDiv.rsiStart.toFixed(1)} -> ${recentDiv.rsiEnd.toFixed(1)}).`
      );
    }

    const mainRisks: string[] = [];
    if (regime.lowLiqChop) {
      mainRisks.push(
        `LOW_LIQ_CHOP flag is active (RVOL ${rvol.toFixed(2)}x, ADX ${regime.adx.toFixed(1)}); false breakouts are historically elevated.`
      );
    }
    if (regime.current === "HIGH_VOL_SHOCK") {
      mainRisks.push(
        `HIGH_VOL_SHOCK regime (ATR z-score ${regime.atrZScore.toFixed(2)}): sudden wick expansion can trigger invalidation rapidly.`
      );
    }
    if (
      (direction === "BULLISH" && rsi > 68) ||
      (direction === "BEARISH" && rsi < 32)
    ) {
      mainRisks.push(
        `Short-term momentum is stretched (RSI ${rsi.toFixed(1)}), increasing pullback risk before continuation.`
      );
    }
    const pocBlocksPath =
      (direction === "BULLISH" && volumeProfile.poc > price) ||
      (direction === "BEARISH" && volumeProfile.poc < price);
    if (mainRisks.length === 0) {
      if (pocBlocksPath) {
        mainRisks.push(
          `Opposing volume node (POC) ahead at ${fmtPx(volumeProfile.poc)} may slow momentum if RVOL (${rvol.toFixed(2)}x) fades.`
        );
      } else if (direction === "BEARISH" && price < volumeProfile.val) {
        mainRisks.push(
          `Price is stretched below Value Area Low (${fmtPx(volumeProfile.val)}) — fading RVOL (${rvol.toFixed(2)}x) risks a snapback rally toward VAL.`
        );
      } else if (direction === "BULLISH" && price > volumeProfile.vah) {
        mainRisks.push(
          `Price is extended above Value Area High (${fmtPx(volumeProfile.vah)}) — fading RVOL (${rvol.toFixed(2)}x) risks a pullback toward VAH.`
        );
      } else {
        mainRisks.push(
          `Thin conviction in ${regime.current} regime (RVOL ${rvol.toFixed(2)}x, ADX ${regime.adx.toFixed(1)}) — wait for displacement follow-through.`
        );
      }
    }
    mainRisks.push(
      `Hypothetical research setup only: if a ${timeframe.toUpperCase()} candle closes ${direction === "BULLISH" ? "below" : "above"} ${fmtPx(inv)}, the structural thesis is invalidated.`
    );

    let conf = 52;
    if (
      (direction === "BULLISH" && regime.current === "TRENDING_BULL") ||
      (direction === "BEARISH" && regime.current === "TRENDING_BEAR")
    ) {
      conf += 12;
    } else if (regime.current === "SQUEEZE") {
      conf += 6;
    }
    if (rvol >= 1.1) conf += 5;
    if (nearMatchingZone) conf += 4;
    if (regime.lowLiqChop) conf -= 9;
    if (isSecondary) conf -= 11;
    conf = Math.max(32, Math.min(78, Math.round(conf)));

    return {
      id,
      symbol,
      timeframe,
      direction,
      setupName,
      timestamp: lastBar.time,
      confidencePct: conf,
      regime: regime.current,
      lowLiqChop: regime.lowLiqChop,
      entryPrice: price,
      invalidationLevel: inv,
      invalidationCondition: `Closed ${timeframe.toUpperCase()} candle ${direction === "BULLISH" ? "below" : "above"} ${fmtPx(inv)}`,
      target1R: t1,
      target2R: t2,
      riskDistancePct: Math.round((riskDist / price) * 10000) / 100,
      whyAlert,
      mainRisks,
      termsUsed: Array.from(termsUsed),
    };
  };

  const alerts: AlertCard[] = [
    buildCard(
      `primary-${symbol}-${timeframe}-${lastBar.time}`,
      primaryDir,
      latestStructure
        ? `${latestStructure.type} ${primaryDir === "BULLISH" ? "Continuation" : "Breakdown"} Watch`
        : `${primaryDir === "BULLISH" ? "Trend Pullback" : "Markdown Pullback"} Watch`,
      false
    ),
  ];

  // Add secondary contrarian/mean-reversion watch when price sits at Value Area extremes or divergence appears
  const oppositeDir: Direction = primaryDir === "BULLISH" ? "BEARISH" : "BULLISH";
  if (
    price > volumeProfile.vah ||
    price < volumeProfile.val ||
    (recentDiv && recentDiv.direction === oppositeDir)
  ) {
    const secondaryTitle =
      regime.current === "RANGING"
        ? "Alternate Scenario: Value-Area Mean Reversion Watch"
        : "Counter-Trend Value-Area Mean Reversion Watch";
    alerts.push(
      buildCard(
        `secondary-${symbol}-${timeframe}-${lastBar.time}`,
        oppositeDir,
        secondaryTitle,
        true
      )
    );
  }

  return alerts;
}

export function isForexWeekendUtc(nowMs: number = Date.now()): boolean {
  const d = new Date(nowMs);
  const day = d.getUTCDay();
  const hour = d.getUTCHours();
  if (day === 6) return true;
  if (day === 5 && hour >= 22) return true;
  if (day === 0 && hour < 22) return true;
  return false;
}

export function buildFeedHealthList(params: {
  symbol: string;
  venueUsed: string;
  dataSource: DataMode;
  weekendFallback: boolean;
  hygieneStatus: "HEALTHY" | "DEGRADED" | "STALE";
  latestBarTimeSec: number;
}): FeedHealthItem[] {
  const tsUtc = params.latestBarTimeSec
    ? new Date(params.latestBarTimeSec * 1000).toISOString()
    : new Date().toISOString();
  const isDemo = params.dataSource === "demo";
  const isComexActive =
    !isDemo && !params.weekendFallback && params.venueUsed.includes("COMEX");
  const isPaxgActive =
    !isDemo && (params.venueUsed.includes("PAXG") || params.symbol === "PAXGUSDT");
  const isXautActive =
    !isDemo && (params.venueUsed.includes("XAUT") || params.symbol === "XAUTUSDT");

  return [
    {
      id: "XAUUSD_COMEX",
      label: "XAUUSD COMEX (GC=F)",
      status: isDemo
        ? "DEMO"
        : isComexActive
          ? params.hygieneStatus === "STALE"
            ? "STALE"
            : "LIVE"
          : params.weekendFallback
            ? "OFFLINE"
            : "CACHED",
      lastTimestampUtc: tsUtc,
      detail: params.weekendFallback
        ? "Weekend closure (Fri 22:00 – Sun 22:00 UTC)"
        : isComexActive
          ? "Primary futures reference"
          : "Standby / 24-7 proxy active",
    },
    {
      id: "PAXGUSDT",
      label: "PAXGUSDT (24/7 Gold 1:1)",
      status: isDemo ? "DEMO" : isPaxgActive ? "BACKUP_24_7" : "LIVE",
      lastTimestampUtc: tsUtc,
      detail: isPaxgActive ? "Active Binance 1:1 Gold stream" : "Ready 24/7 Gold backup",
    },
    {
      id: "XAUTUSDT",
      label: "XAUTUSDT (Bybit 24/7)",
      status: isDemo ? "DEMO" : isXautActive ? "BACKUP_24_7" : "CACHED",
      lastTimestampUtc: tsUtc,
      detail: isXautActive ? "Active Bybit 1:1 Gold stream" : "Secondary 24/7 backup",
    },
  ];
}

export function analyzeMarket(params: {
  symbol: string;
  timeframe: Timeframe;
  rawBars: OhlcBar[];
  venueUsed: string;
  dataSource: DataMode;
  weekendFallback?: boolean;
  weekendNotice?: string | null;
  fallbackReason?: string | null;
  nowMs?: number;
  htfContext?: HtfMlContext | null;
  macroBiasScore?: number | null;
  macro?: GoldMacroSnapshot | null;
  cryptoMicro?: CryptoMicrostructurePayload | null;
  skipRlSave?: boolean;
}): AnalysisSnapshot {
  const nowMs = params.nowMs ?? Date.now();
  const hygiene = runDataHygieneGate(params.rawBars, params.timeframe, nowMs, params.symbol);
  const bars = hygiene.cleanBars;

  const indicators = computeAllIndicators(bars);
  const pivots = detectConfirmedFractalPivots(bars, 3, 3);
  const structureEvents = detectStructureEvents(bars, pivots);
  const zones = detectZones(bars, indicators, structureEvents);
  const volumeProfile = computeVolumeProfile(bars, 28);
  const regime = classifyRegimesWithHysteresis(bars, indicators, 2);

  const alerts = buildPlainEnglishAlerts(
    params.symbol,
    params.timeframe,
    bars,
    indicators,
    structureEvents,
    zones,
    volumeProfile,
    regime
  );

  const research = computeResearchAnalytics(
    bars,
    params.timeframe,
    indicators,
    structureEvents,
    regime.series,
    hygiene,
    params.symbol
  );

  const mlForecast = runMlDirectionalForecast({
    bars,
    indicators,
    structureEvents,
    volumeProfile,
    regime: regime.current,
    lowLiqChop: regime.lowLiqChop,
    horizonBars: 8,
    regimeSeries: regime.series,
    symbol: params.symbol,
    skipRlSave: params.skipRlSave,
    htfContext: params.htfContext,
    macroBiasScore: params.macroBiasScore,
  });

  const smcPlaybook = buildSmcPlaybookSnapshot(bars, zones, pivots);
  const liquidity = computeGoldLiquidityLevels(bars, params.timeframe);
  const multiAssetQuant = computeMultiAssetQuant({
    symbol: params.symbol,
    timeframe: params.timeframe,
    bars,
    atr14: indicators.atr14,
    lowLiqChop: regime.lowLiqChop,
    macro: params.macro,
    cryptoMicro: params.cryptoMicro,
    nowMs,
  });
  const weekendFallback = Boolean(params.weekendFallback);
  const weekendNotice =
    params.weekendNotice ??
    (params.dataSource === "demo" && isForexWeekendUtc(nowMs) && params.symbol === "XAUUSD"
      ? "Forex/COMEX is currently in weekend hours (Fri 22:00 – Sun 22:00 UTC); synthetic multi-regime model active."
      : null);

  const latestBarTimeSec = bars[bars.length - 1]?.time ?? Math.floor(nowMs / 1000);
  const feedHealth = buildFeedHealthList({
    symbol: params.symbol.toUpperCase(),
    venueUsed: params.venueUsed,
    dataSource: params.dataSource,
    weekendFallback,
    hygieneStatus: hygiene.status,
    latestBarTimeSec,
  });

  return {
    symbol: params.symbol.toUpperCase(),
    timeframe: params.timeframe,
    venueUsed: params.venueUsed,
    dataSource: params.dataSource,
    weekendFallback,
    weekendNotice,
    fallbackReason: params.fallbackReason ?? null,
    scannedAtUtc: new Date(nowMs).toISOString(),
    hygiene,
    bars,
    indicators,
    pivots,
    structureEvents,
    zones,
    volumeProfile,
    regime,
    alerts,
    research,
    mlForecast,
    smcPlaybook,
    liquidity,
    feedHealth,
    multiAssetQuant,
  };
}

export function buildDemoGoldMacroSnapshot(): GoldMacroSnapshot {
  return {
    fetchedAtUtc: new Date().toISOString(),
    dataSource: "demo",
    overallBias: "SUPPORTIVE_GOLD",
    biasScore: 28,
    goldSilverRatio: 92.8,
    drivers: [
      {
        id: "DXY",
        name: "US Dollar Index (DXY)",
        ticker: "DX-Y.NYB",
        price: 103.42,
        changePct: -0.28,
        goldImpact: "BULLISH_GOLD",
        rationale: "Softer USD eases inverse headwind on XAU/USD.",
      },
      {
        id: "US10Y",
        name: "US 10Y Treasury Yield",
        ticker: "^TNX",
        price: 4.18,
        changePct: -0.62,
        goldImpact: "BULLISH_GOLD",
        rationale: "Lower Treasury yields reduce opportunity cost of holding Gold.",
      },
      {
        id: "VIX",
        name: "CBOE Volatility (VIX)",
        ticker: "^VIX",
        price: 17.45,
        changePct: 2.1,
        goldImpact: "BULLISH_GOLD",
        rationale: "Rising equity volatility supports safe-haven Gold demand.",
      },
      {
        id: "SILVER",
        name: "COMEX Silver (oz)",
        ticker: "SI=F",
        price: 38.58,
        changePct: 0.45,
        goldImpact: "BULLISH_GOLD",
        rationale: "Precious-metals complex confirming upside participation.",
      },
    ],
    news: [
      {
        title: "Gold holds firm near highs as Treasury yields ease ahead of central-bank commentary",
        source: "Offline Macro Reference",
        publishedAt: new Date().toISOString(),
        link: "",
        tone: "BULLISH_GOLD",
      },
      {
        title: "Watch US CPI & Fed rate-path expectations for potential DXY rebound headwinds",
        source: "Offline Macro Reference",
        publishedAt: new Date().toISOString(),
        link: "",
        tone: "NEUTRAL",
      },
    ],
    summary:
      "Offline reference snapshot: softer DXY and 10Y yields provide a constructive fundamental backdrop for Gold (XAU/USD), while elevated sensitivity around US inflation releases remains a key reversal risk.",
  };
}

export async function fetchGoldMacroSnapshot(): Promise<GoldMacroSnapshot> {
  if (hasApiBackend()) {
    try {
      const res = await fetch(getApiUrl("/api/gold-macro"), { credentials: "include" });
      if (res.ok) {
        const data = (await res.json()) as { ok?: boolean; macro?: GoldMacroSnapshot };
        if (data.ok && data.macro) return data.macro;
      }
    } catch {
      // Fallback below
    }
  }
  return buildDemoGoldMacroSnapshot();
}

export function buildDeterministicBriefing(
  snapshot: AnalysisSnapshot,
  sharedContradictions?: string[]
): BriefingResult {
  const topAlert = snapshot.alerts[0];
  const latestBar = snapshot.bars[snapshot.bars.length - 1];
  const priceStr = latestBar ? formatPriceStr(latestBar.close, snapshot.symbol) : "N/A";

  const contradictions: string[] = [];
  if (sharedContradictions !== undefined) {
    contradictions.push(...sharedContradictions);
  } else {
    if (topAlert) {
      if (
        (topAlert.direction === "BULLISH" && snapshot.regime.current === "TRENDING_BEAR") ||
        (topAlert.direction === "BEARISH" && snapshot.regime.current === "TRENDING_BULL")
      ) {
        contradictions.push(
          `Alert bias (${topAlert.direction}) opposes the broader hysteresis regime (${snapshot.regime.current}).`
        );
      }
    }
    if (!snapshot.mlForecast.skillValidated) {
      contradictions.push(
        `ML Skill Guardrail: UNVALIDATED / NO EDGE (OOS Acc ${snapshot.mlForecast.oosAccuracyPct.toFixed(1)}%, Brier ${snapshot.mlForecast.oosBrierScore.toFixed(3)}) — ML weight muted to 0.`
      );
    }
    if (snapshot.hygiene.status !== "HEALTHY") {
      contradictions.push(
        `Feed Hygiene is ${snapshot.hygiene.status} (${snapshot.hygiene.gapsDetected} gaps, ${snapshot.hygiene.badTicksRejected} bad ticks).`
      );
    }
    if (snapshot.regime.lowLiqChop) {
      contradictions.push(
        `Relative volume (${snapshot.regime.rvol.toFixed(2)}x) and ADX (${snapshot.regime.adx.toFixed(1)}) flag LOW_LIQ_CHOP — follow-through is weaker in thin sessions.`
      );
    } else if (snapshot.regime.rvol < 0.7) {
      contradictions.push(
        `Low Relative Volume (RVOL ${snapshot.regime.rvol.toFixed(2)}x < 0.70x): thin liquidity reduces structural follow-through.`
      );
    }
    if (snapshot.research.maxPsi >= 0.25) {
      contradictions.push(
        `Feature drift warning: maximum PSI is ${snapshot.research.maxPsi.toFixed(3)} (>= 0.25), indicating recent market behavior differs from the baseline window.`
      );
    }
  }
  if (contradictions.length === 0) {
    contradictions.push(
      "No major cross-pillar conflicts or macro event warnings detected."
    );
  }

  const keyRisks = topAlert
    ? topAlert.mainRisks.slice(0, 3)
    : ["No active directional setup meets criteria; wait for confirmed structural break."];

  const h12 = snapshot.research.horizonStats.find((h) => h.horizonBars === 12);
  const ciText = h12
    ? `${(h12.wilson.rate * 100).toFixed(1)}% (95% CI ${(h12.wilson.low * 100).toFixed(1)}%–${(h12.wilson.high * 100).toFixed(1)}%, N=${h12.wilson.n})`
    : "N/A";

  return {
    source: "template",
    model: "deterministic-template-v1",
    generatedAtUtc: new Date().toISOString(),
    summary: topAlert
      ? `${snapshot.symbol} (${snapshot.timeframe.toUpperCase()}) closed at ${priceStr} inside a ${snapshot.regime.current} regime. Primary research setup is ${topAlert.setupName} (${topAlert.direction}) with invalidation on ${topAlert.invalidationCondition}. Historical 12-bar conservative hit rate is ${ciText}.`
      : `${snapshot.symbol} (${snapshot.timeframe.toUpperCase()}) closed at ${priceStr} in ${snapshot.regime.current} regime with no active directional alert.`,
    contradictions,
    keyRisks,
    checklist: [
      `Confirm feed hygiene status is HEALTHY (currently ${snapshot.hygiene.status}, ${snapshot.hygiene.passRatePct.toFixed(1)}% clean).`,
      topAlert
        ? `Monitor exact close invalidation: ${topAlert.invalidationCondition}.`
        : "Await confirmed 3-bar fractal pivot break before evaluating new setups.",
      `Review Volume Profile boundaries (VAL ${formatPriceStr(snapshot.volumeProfile.val)} · POC ${formatPriceStr(snapshot.volumeProfile.poc)} · VAH ${formatPriceStr(snapshot.volumeProfile.vah)}).`,
    ],
  };
}

function parseBinanceKlines(raw: unknown): OhlcBar[] {
  if (!Array.isArray(raw)) return [];
  const bars: OhlcBar[] = [];
  for (const row of raw) {
    if (!Array.isArray(row) || row.length < 7) continue;
    const openMs = Number(row[0]);
    const closeMs = Number(row[6]);
    bars.push({
      time: Math.floor(openMs / 1000),
      closeTime: closeMs,
      open: Number(row[1]),
      high: Number(row[2]),
      low: Number(row[3]),
      close: Number(row[4]),
      volume: Number(row[5]),
    });
  }
  return bars;
}

function parseBybitKlines(raw: unknown, tf: Timeframe): OhlcBar[] {
  const stepMs = TIMEFRAME_MS[tf];
  const list = (raw as { result?: { list?: unknown[] } } | null)?.result?.list;
  if (!Array.isArray(list)) return [];
  const bars: OhlcBar[] = [];
  for (const row of list) {
    if (!Array.isArray(row) || row.length < 6) continue;
    const openMs = Number(row[0]);
    bars.push({
      time: Math.floor(openMs / 1000),
      closeTime: openMs + stepMs,
      open: Number(row[1]),
      high: Number(row[2]),
      low: Number(row[3]),
      close: Number(row[4]),
      volume: Number(row[5]),
    });
  }
  return bars.sort((a, b) => a.time - b.time);
}

const BYBIT_INTERVAL: Record<Timeframe, string> = {
  "5m": "5",
  "15m": "15",
  "1h": "60",
  "4h": "240",
  "1d": "D",
};

async function fetchDirectPublicVenue(
  venue: Venue,
  symbol: string,
  timeframe: Timeframe,
  limit: number
): Promise<{ bars: OhlcBar[]; label: string }> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 4500);
  try {
    // Map spot Gold XAUUSD to 1:1 physical-gold exchange pair when fetching directly in Electron
    const binanceSym = symbol === "XAUUSD" || symbol === "XAUTUSDT" ? "PAXGUSDT" : symbol;
    const bybitSym = symbol === "XAUUSD" ? "XAUTUSDT" : symbol;

    if (venue === "binance") {
      const url = `https://data-api.binance.vision/api/v3/klines?symbol=${encodeURIComponent(binanceSym)}&interval=${encodeURIComponent(timeframe)}&limit=${limit}`;
      const res = await fetch(url, { signal: controller.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const label =
        binanceSym !== symbol
          ? `Binance ${binanceSym} (Gold 1:1)`
          : "Binance Public REST";
      return { bars: parseBinanceKlines(await res.json()), label };
    }
    const url = `https://api.bybit.com/v5/market/kline?category=spot&symbol=${encodeURIComponent(bybitSym)}&interval=${BYBIT_INTERVAL[timeframe]}&limit=${limit}`;
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const label =
      bybitSym !== symbol
        ? `Bybit ${bybitSym} (Gold 1:1)`
        : "Bybit Public REST";
    return { bars: parseBybitKlines(await res.json(), timeframe), label };
  } finally {
    clearTimeout(timeout);
  }
}

export async function fetchCryptoMicrostructure(
  symbol: string
): Promise<CryptoMicrostructurePayload | null> {
  if (!hasApiBackend() || !symbol.toUpperCase().endsWith("USDT")) return null;
  try {
    const res = await fetch(getApiUrl(`/api/crypto-microstructure?symbol=${encodeURIComponent(symbol.toUpperCase())}`), { credentials: "include" });
    if (!res.ok) return null;
    const data = (await res.json()) as { ok?: boolean; micro?: CryptoMicrostructurePayload };
    return data.ok && data.micro ? data.micro : null;
  } catch {
    return null;
  }
}

export async function fetchAndAnalyzeSymbol(params: {
  symbol: string;
  timeframe: Timeframe;
  primaryVenue: Venue;
  mode: DataMode;
  htfContext?: HtfMlContext | null;
  macroBiasScore?: number | null;
  macro?: GoldMacroSnapshot | null;
  skipRlSave?: boolean;
}): Promise<AnalysisSnapshot> {
  const symbol = params.symbol.toUpperCase().replace(/[^A-Z0-9]/g, "") || "XAUUSD";
  const backupVenue: Venue = params.primaryVenue === "binance" ? "bybit" : "binance";
  const assetClass = classifyAssetClass(symbol);

  if (params.mode === "demo") {
    const synth = generateMultiRegimeSyntheticBars(symbol, params.timeframe, 260);
    return analyzeMarket({
      symbol,
      timeframe: params.timeframe,
      rawBars: synth,
      venueUsed: "Synthetic Multi-Regime Demo",
      dataSource: "demo",
      fallbackReason: null,
      htfContext: params.htfContext,
      macroBiasScore: params.macroBiasScore,
      macro: params.macro,
      skipRlSave: params.skipRlSave,
    });
  }

  // Fetch crypto perpetual microstructure concurrently when symbol is a live Crypto pair
  const microPromise =
    assetClass === "CRYPTO" && !params.skipRlSave
      ? fetchCryptoMicrostructure(symbol)
      : Promise.resolve(null);

  // 1. Prefer server-side read-only proxy when running over HTTP(S) or Electron local server
  if (hasApiBackend()) {
    try {
      const [resp, cryptoMicro] = await Promise.all([
        fetch(
          getApiUrl(
            `/api/ohlcv?venue=${encodeURIComponent(params.primaryVenue)}&backup=${encodeURIComponent(backupVenue)}&symbol=${encodeURIComponent(symbol)}&interval=${encodeURIComponent(params.timeframe)}&limit=260`
          ),
          { credentials: "include" }
        ),
        microPromise,
      ]);
      if (resp.ok) {
        const data = (await resp.json()) as {
          ok: boolean;
          venueUsed?: string;
          bars?: OhlcBar[];
          weekendFallback?: boolean;
          weekendNotice?: string | null;
          fallbackReason?: string;
        };
        if (data.ok && Array.isArray(data.bars) && data.bars.length >= 60) {
          return analyzeMarket({
            symbol,
            timeframe: params.timeframe,
            rawBars: data.bars,
            venueUsed: data.venueUsed ?? params.primaryVenue,
            dataSource: "live",
            weekendFallback: Boolean(data.weekendFallback),
            weekendNotice: data.weekendNotice ?? null,
            fallbackReason: null,
            htfContext: params.htfContext,
            macroBiasScore: params.macroBiasScore,
            macro: params.macro,
            cryptoMicro,
            skipRlSave: params.skipRlSave,
          });
        }
      }
    } catch {
      // Fall through to direct public fetch / synthetic fallback
    }
  }

  // 2. Direct public read-only exchange fetch (skip for pure Forex spot pairs that lack Binance/Bybit spot pairs)
  const venues: Venue[] =
    assetClass === "FOREX"
      ? []
      : symbol === "XAUTUSDT"
        ? ["bybit", "binance"]
        : [params.primaryVenue, backupVenue];
  const isWknd = isForexWeekendUtc();
  let lastErr = assetClass === "FOREX" ? "Forex spot market closed or offline" : "Exchange endpoints unreachable";
  for (const v of venues) {
    try {
      const [result, cryptoMicro] = await Promise.all([
        fetchDirectPublicVenue(v, symbol, params.timeframe, 260),
        microPromise,
      ]);
      if (result.bars.length >= 60) {
        return analyzeMarket({
          symbol,
          timeframe: params.timeframe,
          rawBars: result.bars,
          venueUsed: result.label,
          dataSource: "live",
          weekendFallback: isWknd && symbol === "XAUUSD",
          weekendNotice:
            isWknd && symbol === "XAUUSD"
              ? "Forex/COMEX Gold weekend closure (Fri 22:00 – Sun 22:00 UTC) — routed to 24/7 Gold proxy."
              : null,
          fallbackReason: null,
          htfContext: params.htfContext,
          macroBiasScore: params.macroBiasScore,
          macro: params.macro,
          cryptoMicro,
          skipRlSave: params.skipRlSave,
        });
      }
    } catch (err) {
      lastErr = err instanceof Error ? err.message : "Network or CORS blocked";
    }
  }

  // 3. Automatic offline/geo-restriction fallback to deterministic multi-regime synthetic data
  const synth = generateMultiRegimeSyntheticBars(symbol, params.timeframe, 260);
  return analyzeMarket({
    symbol,
    timeframe: params.timeframe,
    rawBars: synth,
    venueUsed: "Synthetic Multi-Regime Demo (Auto-Fallback)",
    dataSource: "demo",
    fallbackReason: `Public exchange feed unavailable (${lastErr}); switched automatically to deterministic multi-regime demo dataset.`,
    htfContext: params.htfContext,
    macroBiasScore: params.macroBiasScore,
    macro: params.macro,
    skipRlSave: params.skipRlSave,
  });
}

export async function fetchSiblingTimeframeBars(params: {
  symbol: string;
  timeframe: "4h" | "1h" | "15m";
  primaryVenue: Venue;
  mode: DataMode;
  limit?: number;
}): Promise<{ bars: OhlcBar[]; dataSource: DataMode }> {
  const symbol = params.symbol.toUpperCase().replace(/[^A-Z0-9]/g, "") || "XAUUSD";
  const limit = params.limit ?? 140;
  const backupVenue: Venue = params.primaryVenue === "binance" ? "bybit" : "binance";

  if (params.mode === "demo") {
    return {
      bars: generateMultiRegimeSyntheticBars(symbol, params.timeframe, limit),
      dataSource: "demo",
    };
  }

  if (hasApiBackend()) {
    try {
      const resp = await fetch(
        getApiUrl(
          `/api/ohlcv?venue=${encodeURIComponent(params.primaryVenue)}&backup=${encodeURIComponent(backupVenue)}&symbol=${encodeURIComponent(symbol)}&interval=${encodeURIComponent(params.timeframe)}&limit=${limit}`
        ),
        { credentials: "include" }
      );
      if (resp.ok) {
        const data = (await resp.json()) as { ok?: boolean; bars?: OhlcBar[] };
        if (data.ok && Array.isArray(data.bars) && data.bars.length >= 30) {
          return { bars: data.bars, dataSource: "live" };
        }
      }
    } catch {
      // fall through
    }
  }

  const assetClass = classifyAssetClass(symbol);
  const venues: Venue[] =
    assetClass === "FOREX"
      ? []
      : symbol === "XAUTUSDT"
        ? ["bybit", "binance"]
        : [params.primaryVenue, backupVenue];
  for (const v of venues) {
    try {
      const result = await fetchDirectPublicVenue(v, symbol, params.timeframe, limit);
      if (result.bars.length >= 30) {
        return { bars: result.bars, dataSource: "live" };
      }
    } catch {
      // try next venue
    }
  }

  return {
    bars: generateMultiRegimeSyntheticBars(symbol, params.timeframe, limit),
    dataSource: "demo",
  };
}
