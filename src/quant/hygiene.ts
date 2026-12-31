/**
 * Data Hygiene Gate:
 * 1. Closed candles only (drops any forming bar whose closeTime > nowMs)
 * 2. Bad-tick detection (NaN, non-positive prices, broken OHLC bounds, extreme spike)
 * 3. Missing-bar gap detection (timestamps spaced > 1.1 * timeframe step)
 * 4. Feed staleness check (latest closed candle age > 2.5 * timeframe step)
 */

import { getMarketSchedule, isMetalsMarketCurrentlyClosed, isScheduledMarketClosure } from "./marketSchedule";
import { TIMEFRAME_MS } from "./syntheticData";
import type { HygieneIssue, HygieneReport, OhlcBar, Timeframe } from "./types";

function median(values: number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

export function runDataHygieneGate(
  rawBars: OhlcBar[],
  timeframe: Timeframe,
  nowMs = Date.now(),
  symbol = "BTCUSDT"
): HygieneReport {
  const stepMs = TIMEFRAME_MS[timeframe];
  const issues: HygieneIssue[] = [];

  // Sort chronologically and deduplicate by open timestamp
  const dedupMap = new Map<number, OhlcBar>();
  for (const b of rawBars) {
    dedupMap.set(b.time, b);
  }
  const ordered = Array.from(dedupMap.values()).sort((a, b) => a.time - b.time);

  // Compute median bar range for outlier spike check
  const ranges = ordered
    .map((b) => Math.abs(b.high - b.low))
    .filter((r) => Number.isFinite(r) && r > 0);
  const medRange = median(ranges);
  const spikeCap = medRange > 0 ? medRange * 12 : Infinity;

  let unclosedDropped = 0;
  let badTicksRejected = 0;
  const cleanBars: OhlcBar[] = [];

  for (const bar of ordered) {
    // 1. Closed-candle enforcement
    const barCloseMs = bar.closeTime > 0 ? bar.closeTime : bar.time * 1000 + stepMs;
    if (barCloseMs > nowMs) {
      unclosedDropped += 1;
      issues.push({
        code: "UNCLOSED_CANDLE_DROPPED",
        severity: "info",
        message: "Dropped forming (unclosed) candle to prevent look-ahead bias.",
        barTime: bar.time,
      });
      continue;
    }

    // 2. Bad-tick validation
    const valuesValid =
      Number.isFinite(bar.open) &&
      Number.isFinite(bar.high) &&
      Number.isFinite(bar.low) &&
      Number.isFinite(bar.close) &&
      Number.isFinite(bar.volume) &&
      bar.open > 0 &&
      bar.high > 0 &&
      bar.low > 0 &&
      bar.close > 0 &&
      bar.volume >= 0;

    const boundsValid =
      bar.high >= Math.max(bar.open, bar.close) &&
      bar.low <= Math.min(bar.open, bar.close) &&
      bar.high >= bar.low;

    const range = bar.high - bar.low;
    const spikeViolation = range > spikeCap && medRange > 0;

    if (!valuesValid || !boundsValid || spikeViolation) {
      badTicksRejected += 1;
      issues.push({
        code: "BAD_TICK_REJECTED",
        severity: "warn",
        message: spikeViolation
          ? `Rejected anomalous price spike bar (range ${range.toFixed(2)} > 12x median).`
          : "Rejected malformed OHLCV tick failing price/bound invariants.",
        barTime: bar.time,
      });
      continue;
    }

    cleanBars.push({ ...bar, closeTime: barCloseMs });
  }

  // 3. Missing-bar gap detection (instrument-aware: skips scheduled COMEX/Forex closures)
  const schedule = getMarketSchedule(symbol);
  const recentWindowStartIdx = Math.max(1, cleanBars.length - 48);
  let gapsDetected = 0;
  let recentGapsDetected = 0;
  for (let i = 1; i < cleanBars.length; i++) {
    const deltaMs = (cleanBars[i].time - cleanBars[i - 1].time) * 1000;
    if (deltaMs > stepMs * 1.1) {
      if (isScheduledMarketClosure(symbol, cleanBars[i - 1].time, cleanBars[i].time, timeframe)) {
        continue;
      }
      gapsDetected += 1;
      if (i >= recentWindowStartIdx) {
        recentGapsDetected += 1;
      }
      const missingCount = Math.max(1, Math.round(deltaMs / stepMs) - 1);
      issues.push({
        code: "MISSING_BAR_GAP",
        severity: "warn",
        message: `Detected ${missingCount} missing bar(s) during open market hours.`,
        barTime: cleanBars[i].time,
      });
    }
  }

  // 4. Stale feed check (respects scheduled COMEX daily maintenance & weekend closures)
  const lastBar = cleanBars[cleanBars.length - 1];
  const feedAgeSec = lastBar ? Math.max(0, Math.round((nowMs - lastBar.closeTime) / 1000)) : Infinity;
  const scheduledClosedNow = isMetalsMarketCurrentlyClosed(symbol, nowMs);
  const staleThresholdSec = scheduledClosedNow
    ? Math.max(Math.round((stepMs / 1000) * 2.5), 54 * 3600)
    : Math.round((stepMs / 1000) * 2.5);
  const isStale = !lastBar || feedAgeSec > staleThresholdSec;

  if (!lastBar || cleanBars.length < 60) {
    issues.push({
      code: "INSUFFICIENT_BARS",
      severity: "error",
      message: `Insufficient clean closed bars (${cleanBars.length}; minimum 60 required for reliable indicators).`,
    });
  } else if (isStale) {
    issues.push({
      code: "STALE_FEED",
      severity: "error",
      message: `Feed stale: latest closed bar ended ${Math.round(feedAgeSec / 60)}m ago.`,
      barTime: lastBar.time,
    });
  }

  const denominator = Math.max(1, ordered.length - unclosedDropped);
  const passRatePct = Math.round(((denominator - badTicksRejected) / denominator) * 1000) / 10;

  // On 24/7 crypto feeds, any gap degrades feed health.
  // On scheduled-session COMEX/Forex feeds, an isolated historical regional holiday gap
  // (>48 bars ago) does not degrade live execution as long as the recent 48 bars are clean.
  const materialGaps =
    schedule.kind === "CRYPTO_24_7"
      ? gapsDetected > 0
      : recentGapsDetected > 0 || gapsDetected > 2;

  let status: HygieneReport["status"] = "HEALTHY";
  if (isStale || cleanBars.length < 60) {
    status = "STALE";
  } else if (badTicksRejected > 0 || materialGaps) {
    status = "DEGRADED";
  }

  return {
    status,
    rawCount: ordered.length,
    cleanCount: cleanBars.length,
    unclosedDropped,
    badTicksRejected,
    gapsDetected,
    feedAgeSec: Number.isFinite(feedAgeSec) ? feedAgeSec : 0,
    passRatePct,
    issues,
    cleanBars,
  };
}
