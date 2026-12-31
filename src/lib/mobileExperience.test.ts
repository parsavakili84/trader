import test from "node:test";
import assert from "node:assert/strict";
import {
  compactSnapshotForOfflineCache,
  computeSheetDragOffset,
  cycleWatchlistSymbol,
  formatCachedAgeLabel,
  shouldDismissSheetDrag,
  sortSymbolsWithPins,
  startSmoothViewTransition,
} from "./mobileExperience";
import type { AnalysisSnapshot } from "../quant/types";

function makeMinimalSnapshot(barCount: number): AnalysisSnapshot {
  const bars = Array.from({ length: barCount }, (_, idx) => ({
    time: 1_700_000_000 + idx * 3600,
    open: 2650 + idx * 0.1,
    high: 2652 + idx * 0.1,
    low: 2648 + idx * 0.1,
    close: 2651 + idx * 0.1,
    volume: 1000 + idx,
  }));

  return {
    symbol: "XAUUSD",
    timeframe: "1h",
    venueUsed: "TestProvider",
    dataSource: "live",
    weekendFallback: false,
    weekendNotice: null,
    fallbackReason: null,
    scannedAtUtc: "2026-12-30T10:00:00.000Z",
    bars,
    alerts: Array.from({ length: 20 }, (_, i) => ({ id: `a${i}` })) as unknown as AnalysisSnapshot["alerts"],
    feedHealth: Array.from({ length: 14 }, (_, i) => ({ id: `f${i}` })) as unknown as AnalysisSnapshot["feedHealth"],
  } as unknown as AnalysisSnapshot;
}

test("compactSnapshotForOfflineCache preserves bar/indicator alignment while capping alerts & feedHealth", () => {
  const snap = makeMinimalSnapshot(180);
  const compacted = compactSnapshotForOfflineCache(snap, 10);

  assert.equal(compacted.bars.length, 180);
  assert.equal(compacted.alerts.length, 10);
  assert.equal(compacted.feedHealth.length, 8);
});

test("formatCachedAgeLabel formats Persian and English relative cache timestamps", () => {
  const now = Date.parse("2026-12-30T12:00:00.000Z");

  assert.equal(
    formatCachedAgeLabel("2026-12-30T11:59:40.000Z", "fa", now),
    "لحظاتی پیش"
  );
  assert.equal(
    formatCachedAgeLabel("2026-12-30T11:59:40.000Z", "en", now),
    "just now"
  );
  assert.equal(
    formatCachedAgeLabel("2026-12-30T11:45:00.000Z", "fa", now),
    "15 دقیقه پیش"
  );
  assert.equal(
    formatCachedAgeLabel("2026-12-30T11:45:00.000Z", "en", now),
    "15m ago"
  );
  assert.equal(
    formatCachedAgeLabel("2026-12-30T09:00:00.000Z", "fa", now),
    "3 ساعت پیش"
  );
  assert.equal(
    formatCachedAgeLabel("2026-12-28T12:00:00.000Z", "en", now),
    "2d ago"
  );
});

test("sortSymbolsWithPins places pinned favorite symbols first while preserving relative order", () => {
  const symbols = ["XAUUSD", "BTCUSDT", "ETHUSDT", "EURUSD"];
  assert.deepEqual(sortSymbolsWithPins(symbols, ["EURUSD", "BTCUSDT"]), [
    "BTCUSDT",
    "EURUSD",
    "XAUUSD",
    "ETHUSDT",
  ]);
  assert.deepEqual(sortSymbolsWithPins(symbols, []), symbols);
});

test("cycleWatchlistSymbol wraps seamlessly forward and backward", () => {
  const symbols = ["XAUUSD", "BTCUSDT", "ETHUSDT"];
  assert.equal(cycleWatchlistSymbol(symbols, "XAUUSD", 1), "BTCUSDT");
  assert.equal(cycleWatchlistSymbol(symbols, "ETHUSDT", 1), "XAUUSD");
  assert.equal(cycleWatchlistSymbol(symbols, "XAUUSD", -1), "ETHUSDT");
});

test("draggable bottom sheet drag offset applies upward rubber-band resistance and velocity dismiss", () => {
  assert.equal(computeSheetDragOffset(80), 80);
  const resisted = computeSheetDragOffset(-100);
  assert.ok(resisted < 0 && resisted > -40);

  assert.equal(shouldDismissSheetDrag(110, 0.1), true);
  assert.equal(shouldDismissSheetDrag(45, 0.7), true);
  assert.equal(shouldDismissSheetDrag(45, 0.2), false);
});

test("startSmoothViewTransition invokes update synchronously when document API is absent", () => {
  let called = false;
  startSmoothViewTransition(() => {
    called = true;
  });
  assert.equal(called, true);
});
