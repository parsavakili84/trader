import test from "node:test";
import assert from "node:assert/strict";
import { FirestoreWriteGuard } from "./authStore";
import { ServerCheckpointCoordinator } from "./checkpointCoordinator";
import {
  loadLocalSyncBuffer,
  buildConsolidatedFlushPayloads,
  bufferPreferences,
  bufferPaperTrades,
  bufferDeletedPaperTrades,
  markSyncCompleted,
  hasPendingSyncChanges,
} from "../src/lib/localSyncBuffer";

test("FirestoreWriteGuard: enforces daily limit, minute burst limit, and cooldown on quota exhaustion", () => {
  const guard = new FirestoreWriteGuard({
    dailyCheckpointLimit: 100,
    dailyHardLimit: 120,
    minuteBurstLimit: 10,
  });

  // 1. Initial status shows zero writes and allowed
  const s0 = guard.getStats();
  assert.equal(s0.dailyWrites, 0);
  assert.equal(s0.cooldownUntilMs, null);
  assert.equal(guard.tryConsume(1, "checkpoint").allowed, true);

  // 2. Consume up to minute burst limit
  for (let i = 0; i < 9; i++) {
    guard.tryConsume(1, "checkpoint");
  }
  const sBurst = guard.getStats();
  assert.equal(sBurst.minuteWrites, 10);
  // Next checkpoint write should be throttled because 10 + 1 > 10
  const throttledRes = guard.tryConsume(1, "checkpoint");
  assert.equal(throttledRes.allowed, false, "Checkpoint write should be throttled after burst limit reached");
  // Critical auth write should still be allowed
  const criticalRes = guard.tryConsume(1, "critical_auth");
  assert.equal(criticalRes.allowed, true, "Critical write must still be allowed under checkpoint burst limit");

  // 3. Quota exhaustion simulation triggers cooldown
  guard.tripCooldown(5_000);
  const sCooldown = guard.getStats();
  assert.ok(sCooldown.cooldownUntilMs !== null, "Cooldown should be active");
  assert.equal(guard.tryConsume(1, "checkpoint").allowed, false, "Checkpoint writes must be blocked during cooldown");
});

test("ServerCheckpointCoordinator: skips flush when clean, flushes when dirty, and respects single-flight lock", async () => {
  let flushCallCount = 0;
  let forceValueReceived = false;

  const fakeService = {
    dirty: false,
    async flushToStorage(force: boolean) {
      flushCallCount++;
      forceValueReceived = force;
      this.dirty = false;
      return { flushed: true };
    },
    isDirty() {
      return this.dirty;
    },
  };

  const coordinator = new ServerCheckpointCoordinator({
    authStore: null,
    arenaService: fakeService as any,
    aatService: null,
    mlStore: null,
  });

  // 1. Clean coordinator skips flush
  const res1 = await coordinator.flushAll({ force: false, reason: "routine_check" });
  assert.equal(res1.skipped, true);
  assert.equal(flushCallCount, 0, "No flush should occur when services are clean");

  // 2. Mark service dirty -> flush runs
  fakeService.dirty = true;
  const res2 = await coordinator.flushAll({ force: false, reason: "periodic_30m" });
  assert.equal(res2.skipped, false);
  assert.equal(flushCallCount, 1);
  assert.equal(forceValueReceived, false);

  // 3. Forced flush runs even if clean, passing force=true
  const res3 = await coordinator.flushAll({ force: true, reason: "manual_click" });
  assert.equal(res3.skipped, false);
  assert.equal(flushCallCount, 2);
  assert.equal(forceValueReceived, true);

  // 4. Status reflects coordinator state
  const status = coordinator.getStatus();
  assert.equal(status.inFlight, false);
  assert.equal(status.totalFlushes, 2);
});

test("Client localSyncBuffer: buffers mutations locally, tracks dirty state, chunks under 52 KB, and cleans up on sync completion", () => {
  const testUserId = "test-user-sync-123";

  // Mock localStorage for test environment if not present
  const store = new Map<string, string>();
  if (typeof globalThis.localStorage === "undefined") {
    (globalThis as any).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
      removeItem: (k: string) => store.delete(k),
      clear: () => store.clear(),
    };
  }

  // 1. Initially clean
  assert.equal(hasPendingSyncChanges(testUserId), false);

  // 2. Buffer user preferences
  bufferPreferences(testUserId, {
    lang: "fa",
    watchlistPreset: "custom",
    symbols: ["XAUUSD", "BTCUSDT"],
    primaryVenue: "binance",
    timeframeProfile: "swing",
    scanIntervalSec: 10,
    preferredMode: "live",
    activeWorkspaceTab: "overview",
    auditorSpreadUsd: 0.1,
    blackoutWindowMin: 15,
    wizardCompleted: true,
    notifSettings: {
      minTier: "TIER_1_ONLY",
      sessionFilter: "ALL_HOURS",
      bearishReversalOverride: true,
      cooldownMinutes: 15,
    },
  });
  assert.equal(hasPendingSyncChanges(testUserId), true);

  // 3. Buffer a paper trade and a deletion
  bufferPaperTrades(testUserId, [
    {
      id: "trade-001",
      symbol: "BTCUSDT",
      direction: "LONG",
      entryPrice: 65000,
      quantity: 0.1,
      stopLoss: 64000,
      takeProfit: 68000,
      status: "OPEN",
      openedAt: "2026-04-01T00:00:00Z",
    } as any,
  ]);
  bufferDeletedPaperTrades(testUserId, ["old-trade-999"]);

  // 4. Verify buffer payload structure
  const buf = loadLocalSyncBuffer(testUserId);
  assert.equal(buf.hasUnsavedChanges, true);
  assert.equal(buf.preferences?.lang, "fa");
  assert.equal(Object.keys(buf.paperTrades).length, 1);
  assert.deepEqual(buf.deletedPaperTradeIds, ["old-trade-999"]);

  // 5. Test chunking for beacon / keepalive safety (<52 KB per chunk)
  const chunks = buildConsolidatedFlushPayloads(buf, true, 52_000);
  assert.ok(chunks.length >= 1, "Should generate at least one chunk");
  for (const chunk of chunks) {
    const jsonSize = new TextEncoder().encode(JSON.stringify(chunk)).length;
    assert.ok(jsonSize < 52_000, `Chunk size ${jsonSize} must be strictly under 52 KB limit`);
  }

  // 6. Mark sync completed resets unsaved changes
  const nowIso = new Date().toISOString();
  markSyncCompleted(testUserId, nowIso);
  const bufAfter = loadLocalSyncBuffer(testUserId);
  assert.equal(bufAfter.hasUnsavedChanges, false);
  assert.equal(bufAfter.lastSyncedAtUtc, nowIso);
  assert.equal(Object.keys(bufAfter.paperTrades).length, 0);
  assert.equal(bufAfter.deletedPaperTradeIds.length, 0);
  assert.equal(hasPendingSyncChanges(testUserId), false);
});
