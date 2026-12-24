import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createClient } from "@libsql/client";
import {
  AuthAndSyncStore,
  TursoKvFirestoreAdapter,
  stripUndefined,
} from "./authStore";
import { AatStore, sanitizeAatAccountId } from "./aat/aatStore";
import { AatService } from "./aat/aatService";
import { validateMarketSeries } from "../src/aat/dataValidation";
import type { OhlcBar } from "../src/quant/types";

function makeBars(count: number, startSec: number): OhlcBar[] {
  const bars: OhlcBar[] = [];
  let px = 60_000;
  for (let i = 0; i < count; i++) {
    const time = startSec + i * 3600;
    const close = px + Math.sin(i * 0.3) * 180 + 25;
    bars.push({
      time,
      closeTime: (time + 3600) * 1000 - 1,
      open: px,
      high: Math.max(px, close) * 1.002,
      low: Math.min(px, close) * 0.998,
      close,
      volume: 150,
    });
    px = close;
  }
  return bars;
}

test("Turso stripUndefined: recursively removes undefined values while preserving nulls, arrays, and objects", () => {
  const input = {
    a: "valid",
    b: undefined,
    c: {
      nested1: 42,
      nested2: undefined,
      nestedArray: [1, undefined, { deep: "ok", bad: undefined }],
    },
    d: null,
  };
  const cleaned = stripUndefined(input);
  assert.equal(cleaned.a, "valid");
  assert.equal("b" in cleaned, false);
  assert.equal(cleaned.c.nested1, 42);
  assert.equal("nested2" in cleaned.c, false);
  assert.equal(cleaned.c.nestedArray[0], 1);
  assert.equal(cleaned.c.nestedArray[1], null);
  assert.equal((cleaned.c.nestedArray[2] as any).deep, "ok");
  assert.equal("bad" in (cleaned.c.nestedArray[2] as any), false);
  assert.equal(cleaned.d, null);
});

test("TursoKvFirestoreAdapter: CRUD, merge, subcollections, batches, and not-found semantics in kv_store table", async () => {
  const client = createClient({ url: ":memory:" });
  await client.execute(`CREATE TABLE IF NOT EXISTS kv_store (
    collection TEXT NOT NULL,
    doc_id TEXT NOT NULL,
    data TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (collection, doc_id)
  )`);

  const adapter = new TursoKvFirestoreAdapter(client);

  // 1. Root collection set & get
  await adapter.collection("testCol").doc("doc1").set({ foo: "bar", num: 123 });
  const snap1 = await adapter.collection("testCol").doc("doc1").get();
  assert.equal(snap1.exists, true);
  assert.deepEqual(snap1.data(), { foo: "bar", num: 123 });

  // 2. Set with merge: true
  await adapter.collection("testCol").doc("doc1").set({ num: 456, extra: "yes" }, { merge: true });
  const snap2 = await adapter.collection("testCol").doc("doc1").get();
  assert.deepEqual(snap2.data(), { foo: "bar", num: 456, extra: "yes" });

  // 3. Update existing doc
  await adapter.collection("testCol").doc("doc1").update({ updated: true });
  const snap3 = await adapter.collection("testCol").doc("doc1").get();
  assert.equal(snap3.data()?.updated, true);

  // 4. Update missing doc throws 'No document to update'
  await assert.rejects(
    () => adapter.collection("testCol").doc("missingDoc").update({ fail: true }),
    (err: unknown) => err instanceof Error && err.message.includes("No document to update")
  );

  // 5. Subcollections: users/{userId}/{subCollection}/{docId}
  await adapter
    .collection("users")
    .doc("user_42")
    .collection("preferences")
    .doc("user_prefs")
    .set({ theme: "charcoal_gold", lang: "fa" });

  const subSnap = await adapter
    .collection("users")
    .doc("user_42")
    .collection("preferences")
    .doc("user_prefs")
    .get();
  assert.equal(subSnap.exists, true);
  assert.equal(subSnap.data()?.theme, "charcoal_gold");

  // 6. List subcollection
  await adapter
    .collection("users")
    .doc("user_42")
    .collection("preferences")
    .doc("audio_prefs")
    .set({ enabled: true });

  const list = await adapter.collection("users").doc("user_42").collection("preferences").get();
  assert.equal(list.docs.length, 2);
  const ids = list.docs.map((d) => d.id).sort();
  assert.deepEqual(ids, ["audio_prefs", "user_prefs"]);

  // 7. Atomic WriteBatch commit
  const batch = adapter.batch();
  const ref1 = adapter.collection("users").doc("user_42").collection("aat").doc("state_core");
  const ref2 = adapter.collection("users").doc("user_42").collection("aat").doc("state_positions");
  batch.set(ref1, { cash: 10_000 });
  batch.set(ref2, { positions: [] });
  await batch.commit();

  const aatCore = await ref1.get();
  assert.equal(aatCore.data()?.cash, 10_000);

  // 8. Delete
  await adapter.collection("testCol").doc("doc1").delete();
  const snapDeleted = await adapter.collection("testCol").doc("doc1").get();
  assert.equal(snapDeleted.exists, false);
});

test("AuthAndSyncStore with Turso backend: status is 'turso', user auth, sub-documents, and AAT durability", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mr-turso-test-"));
  const tmpStorePath = path.join(tmpDir, ".market-radar-store.json");

  try {
    const client = createClient({ url: ":memory:" });
    await client.execute(`CREATE TABLE IF NOT EXISTS kv_store (
      collection TEXT NOT NULL,
      doc_id TEXT NOT NULL,
      data TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (collection, doc_id)
    )`);

    const store = new AuthAndSyncStore(tmpStorePath);
    store.setTursoClientForTesting(client);

    // 1. Status indicates durable 'turso' backend
    const status = await store.getStatus();
    assert.equal(status.storageBackend, "turso");
    assert.equal(status.storageNotice, null);

    // 2. Master admin bootstrap in Turso
    const preCheck = await store.getClaimedMasterAdmin();
    assert.equal(preCheck, null);

    const claimRes = await store.claimMasterAdminOnce("TursoAdmin", "SecurePassword123!");
    assert.equal(claimRes.ok, true);

    const master = await store.getClaimedMasterAdmin();
    assert.ok(master !== null);
    assert.equal(master?.username, "tursoadmin");

    // 3. User CRUD in Turso
    const newUser = await store.createUser({
      username: "trader_alice",
      email: "alice@example.com",
      displayName: "Alice",
      plainPassword: "MyStrongPassword123!",
      role: "member",
      createdBy: "tursoadmin",
    });
    assert.equal(newUser.username, "trader_alice");

    const fetched = await store.getUserById(newUser.userId);
    assert.equal(fetched?.email, "alice@example.com");

    const updated = await store.updateUser(newUser.userId, { displayName: "Alice Wonder" });
    assert.equal(updated?.displayName, "Alice Wonder");

    // 4. Sub-document persistence (Arena, AAT, ML, Client Sync)
    await store.setUserSubDoc(newUser.userId, "paperTrades", "trade_001", {
      symbol: "BTCUSDT",
      direction: "LONG",
      entryPrice: 65_000,
      quantity: 0.5,
    });

    const tradeDoc = await store.getUserSubDoc(newUser.userId, "paperTrades", "trade_001");
    assert.equal(tradeDoc?.symbol, "BTCUSDT");
    assert.equal(tradeDoc?.ownerId, newUser.userId);

    // 5. Batch sub-documents
    await store.setUserSubDocsBatch(newUser.userId, "chartDrawings", [
      { docId: "draw_1", data: { type: "FIBONACCI" } },
      { docId: "draw_2", data: { type: "TRENDLINE" } },
    ]);

    const drawingsList = await store.listUserSubCollection(newUser.userId, "chartDrawings");
    assert.equal(drawingsList.length, 2);

    // 6. Direct SQL inspection of kv_store table verifies data was actually stored in Turso!
    const sqlCheck = await client.execute({
      sql: "SELECT collection, doc_id FROM kv_store WHERE collection LIKE 'users::%' ORDER BY doc_id ASC",
    });
    assert.ok(sqlCheck.rows.length >= 3, "Rows must be stored in Turso kv_store table");

    // 7. AAT Store production durability check passes with Turso!
    const aatStore = new AatStore(store);
    const durability = await aatStore.checkProductionDurability();
    assert.equal(durability.ok, true, "Turso must pass production durability check");
    assert.equal(durability.storageBackend, "turso");

    // 8. Run an autonomous AAT cycle against Turso
    const aatService = new AatService(aatStore);
    const startSec = Math.floor(Date.UTC(2026, 3, 1, 0, 0, 0) / 1000);
    const bars = makeBars(180, startSec);
    const nowMs = bars[bars.length - 1].closeTime + 1000;
    const series = validateMarketSeries({
      symbol: "BTCUSDT",
      timeframe: "1h",
      provider: "Binance Public Spot",
      rawBars: bars,
      maxStaleMinutes: 90,
      nowMs,
      sourceClassification: "LIVE",
    });

    const cycleRes = await aatService.runAutonomousCycle("turso-acct-1", {
      trigger: "SCHEDULER",
      seriesOverride: [series],
      nowMs,
      flushImmediately: true, // Persists snapshot directly to Turso
    });

    assert.equal(cycleRes.ok, true);

    // Verify snapshot in Turso
    const ownerDocId = sanitizeAatAccountId("turso-acct-1");
    const aatCoreInTurso = await store.getUserSubDoc(ownerDocId, "aat", "state_core");
    assert.ok(aatCoreInTurso !== null, "AAT core state must be saved in Turso");
    assert.equal(aatCoreInTurso?.accountId, "turso-acct-1");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
