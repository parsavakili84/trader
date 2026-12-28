/**
 * Server Security, Multi-Account Isolation, Fail-Closed Persistence,
 * Durable Lease Fencing, Auth/OTP Persistence, and HTTP Validation Tests.
 */

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import express, { type Request, type Response, type NextFunction } from "express";
import type { MlPersistenceAdapter } from "./ml/mlStore";
import type { AuthMiddlewareBundle, ServerSessionRecord } from "./authRoutes";
import {
  AuthAndSyncStore,
  parseServiceAccountJson,
  resolveProjectConfigFromEnv,
} from "./authStore";
import { AatStore } from "./aat/aatStore";
import { AatService, AatUnavailableError } from "./aat/aatService";
import { registerAatRoutes } from "./aat/aatRoutes";
import { validateMarketSeries } from "../src/aat/dataValidation";
import type { OhlcBar } from "../src/quant/types";

class InMemoryPersistenceAdapter implements MlPersistenceAdapter {
  public readonly docs = new Map<string, Record<string, unknown>>();
  public readCount = 0;
  public writeCount = 0;
  public failAllReads = false;
  public failNextWrite = false;
  public backend: "firestore" | "local-fallback" = "firestore";

  private key(userId: string, sub: string, docId: string): string {
    return `${userId}::${sub}::${docId}`;
  }

  async getStatus() {
    return {
      storageBackend: this.backend,
      storageNotice: this.backend === "firestore" ? null : "Local fallback test adapter",
    };
  }

  async getUserSubDoc(userId: string, subCollection: string, docId: string): Promise<Record<string, unknown> | null> {
    this.readCount += 1;
    if (this.failAllReads) {
      throw new Error("Simulated storage read outage");
    }
    const val = this.docs.get(this.key(userId, subCollection, docId));
    return val ? JSON.parse(JSON.stringify(val)) : null;
  }

  async setUserSubDoc(userId: string, subCollection: string, docId: string, data: Record<string, unknown>): Promise<void> {
    this.writeCount += 1;
    if (this.failNextWrite) {
      this.failNextWrite = false;
      throw new Error("Simulated storage write outage");
    }
    this.docs.set(this.key(userId, subCollection, docId), JSON.parse(JSON.stringify(data)));
  }

  async setUserSubDocsBatch(
    userId: string,
    subCollection: string,
    docs: Array<{ docId: string; data: Record<string, unknown> }>
  ): Promise<void> {
    this.writeCount += 1;
    if (this.failNextWrite) {
      this.failNextWrite = false;
      throw new Error("Simulated batch write failure");
    }
    for (const d of docs) {
      this.docs.set(this.key(userId, subCollection, d.docId), JSON.parse(JSON.stringify(d.data)));
    }
  }

  async listUserSubCollection(userId: string, subCollection: string): Promise<Array<{ id: string; data: Record<string, unknown> }>> {
    this.readCount += 1;
    const prefix = `${userId}::${subCollection}::`;
    const out: Array<{ id: string; data: Record<string, unknown> }> = [];
    for (const [k, v] of this.docs.entries()) {
      if (k.startsWith(prefix)) {
        out.push({ id: k.slice(prefix.length), data: JSON.parse(JSON.stringify(v)) });
      }
    }
    return out;
  }

  async deleteUserSubDoc(userId: string, subCollection: string, docId: string): Promise<void> {
    this.writeCount += 1;
    this.docs.delete(this.key(userId, subCollection, docId));
  }
}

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

test("Account Isolation: User A and User B have completely isolated AAT state, settings, and versions", async () => {
  const adapter = new InMemoryPersistenceAdapter();
  const store = new AatStore(adapter);
  const service = new AatService(store);

  const statusA0 = await service.getStatusPayload("user-alpha");
  const statusB0 = await service.getStatusPayload("user-beta");
  assert.equal(statusA0.accountId, "user-alpha");
  assert.equal(statusB0.accountId, "user-beta");
  assert.equal(statusA0.recoveryState, "READY");
  assert.equal(statusB0.recoveryState, "READY");

  await service.pause("user-alpha");
  await service.suspendSymbol("user-alpha", "ETHUSDT", true);
  await service.updateSettings("user-alpha", { maxOpenPositions: 1 });

  const statusA1 = await service.getStatusPayload("user-alpha");
  const statusB1 = await service.getStatusPayload("user-beta");

  assert.equal(statusA1.agentPaused, true);
  assert.deepEqual(statusA1.config.suspendedSymbols, ["ETHUSDT"]);
  assert.equal(statusA1.config.maxOpenPositions, 1);

  assert.equal(statusB1.agentPaused, false, "User B must not be affected by User A pause");
  assert.deepEqual(statusB1.config.suspendedSymbols ?? [], [], "User B must not share suspended symbols");
  assert.notEqual(statusB1.config.maxOpenPositions, 1, "User B settings must remain isolated");
});

test("Fail-Closed Recovery: storage outage -> STORAGE_UNAVAILABLE, corrupt checksum -> RECOVERY_REQUIRED, mid-cycle failure rolls back RAM", async () => {
  const adapter = new InMemoryPersistenceAdapter();
  const store = new AatStore(adapter);
  const service1 = new AatService(store);

  // 1. Storage outage on initial hydration -> STORAGE_UNAVAILABLE & mutations blocked
  adapter.failAllReads = true;
  const outageStatus = await service1.getStatusPayload("user-outage");
  assert.equal(outageStatus.recoveryState, "STORAGE_UNAVAILABLE");
  await assert.rejects(
    () => service1.pause("user-outage"),
    (err: unknown) => err instanceof AatUnavailableError && err.statusCode === 503
  );
  adapter.failAllReads = false;

  // 2. Corrupt checksum on stored snapshot -> RECOVERY_REQUIRED & mutations blocked
  await service1.updateSettings("user-corrupt", { maxOpenPositions: 2 });
  await service1.flushDirtyAccountsToStorage(true);
  for (const [k, v] of adapter.docs.entries()) {
    if (k.endsWith("::aat::state_core") && v.accountId === "user-corrupt") {
      (v.account as { cashUsd: number }).cashUsd = 999_999;
    }
  }
  const service2 = new AatService(store);
  const corruptStatus = await service2.getStatusPayload("user-corrupt");
  assert.equal(corruptStatus.recoveryState, "RECOVERY_REQUIRED");
  await assert.rejects(
    () => service2.pause("user-corrupt"),
    (err: unknown) => err instanceof AatUnavailableError && err.statusCode === 409
  );

  // 3. Mid-cycle commit failure must roll back RAM to exact pre-cycle state
  const service3 = new AatService(store);
  await service3.updateSettings("user-rollback", { assets: ["BTCUSDT"] }, { flushImmediately: true });
  const before = await service3.getStatusPayload("user-rollback");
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

  const origBatch = adapter.setUserSubDocsBatch.bind(adapter);
  adapter.setUserSubDocsBatch = async () => {
    throw new Error("Simulated mid-cycle commit crash");
  };
  await assert.rejects(() =>
    service3.runAutonomousCycle("user-rollback", {
      trigger: "MANUAL",
      idempotencyKey: "rollback-test-1",
      seriesOverride: [series],
      nowMs,
      flushImmediately: true,
    })
  );
  adapter.setUserSubDocsBatch = origBatch;

  const after = await service3.getStatusPayload("user-rollback");
  assert.equal(after.stateVersion, before.stateVersion, "Version must roll back on failed commit");
  assert.equal(after.lastCycleAtUtc, before.lastCycleAtUtc, "RAM lastCycleAtUtc must roll back on failed commit");
  assert.equal(after.cycles.length, before.cycles.length, "RAM cycles must roll back on failed commit");
});

test("Durable Cycle Lease & Fencing Token: blocks contention, supports expired lease takeover, invalidates stale owner", async () => {
  const adapter = new InMemoryPersistenceAdapter();
  const store = new AatStore(adapter);
  const t0 = 1_700_000_000_000;

  const leaseA = await store.acquireLease("acct-1", "worker-A", "cyc-1", 30_000, t0);
  assert.equal(leaseA.acquired, true);
  assert.equal(leaseA.lease.fencingToken, 1);

  const leaseBBlocked = await store.acquireLease("acct-1", "worker-B", "cyc-2", 30_000, t0 + 10_000);
  assert.equal(leaseBBlocked.acquired, false);
  assert.equal(await store.verifyLease("acct-1", "worker-A", 1, t0 + 10_000), true);

  const leaseBTakeover = await store.acquireLease("acct-1", "worker-B", "cyc-2", 30_000, t0 + 35_000);
  assert.equal(leaseBTakeover.acquired, true);
  assert.equal(leaseBTakeover.lease.fencingToken, 2);

  assert.equal(await store.verifyLease("acct-1", "worker-A", 1, t0 + 35_000), false);
  assert.equal(await store.verifyLease("acct-1", "worker-B", 2, t0 + 36_000), true);

  await store.releaseLease("acct-1", "worker-B", 2);
  assert.equal(await store.verifyLease("acct-1", "worker-B", 2, t0 + 36_000), false);
});

test("AuthAndSyncStore Persistence: sessions, approval tokens, and OTP failure counters survive restarts & auto-reject at 5 attempts", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mr-auth-test-"));
  const storePath = path.join(tmpDir, "store.json");
  try {
    const store1 = new AuthAndSyncStore(storePath);
    await store1.saveSession({
      sid: "sess-123",
      user: {
        userId: "u-1",
        username: "alice",
        email: "alice@example.com",
        displayName: "Alice",
        role: "member",
      },
      createdAtMs: Date.now(),
      expiresAtMs: Date.now() + 60_000,
    });
    await store1.saveApprovalToken("tokhash-abc", "req-1", Date.now() + 60_000);
    const reqRec = await store1.createLoginRequest({
      userId: "u-1",
      username: "alice",
      email: "alice@example.com",
      role: "member",
      ip: "127.0.0.1",
      userAgent: "node-test",
    });

    const store2 = new AuthAndSyncStore(storePath);
    const loadedSess = await store2.getSession("sess-123");
    assert.equal(loadedSess?.user.userId, "u-1");
    const loadedTok = await store2.getApprovalToken("tokhash-abc");
    assert.equal(loadedTok?.requestId, "req-1");

    for (let i = 1; i <= 4; i++) {
      const attempts = await store2.incrementOtpAttempts(reqRec.requestId, 5);
      assert.equal(attempts, i);
      const midReq = await store2.getLoginRequest(reqRec.requestId);
      assert.equal(midReq?.rejected, false);
    }
    const store3 = new AuthAndSyncStore(storePath);
    const fifth = await store3.incrementOtpAttempts(reqRec.requestId, 5);
    assert.equal(fifth, 5);
    const afterReq = await store3.getLoginRequest(reqRec.requestId);
    assert.equal(afterReq?.rejected, true);

    await store3.deleteSession("sess-123");
    const store4 = new AuthAndSyncStore(storePath);
    assert.equal(await store4.getSession("sess-123"), null);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("HTTP Routes: pure liveness zero side effects, cross-account spoofing -> 403, invalid settings -> 400, bad scheduler token -> 401", async () => {
  const adapter = new InMemoryPersistenceAdapter();
  const app = express();
  app.use(express.json());

  const mockAuthGate: AuthMiddlewareBundle = {
    store: {} as unknown as AuthMiddlewareBundle["store"],
    requireCsrfOrigin: (_req: Request, _res: Response, next: NextFunction) => next(),
    requireFullAuth: (req: Request, res: Response, next: NextFunction) => {
      const uid = String(req.headers["x-test-user"] || "");
      if (!uid) {
        res.status(401).json({ ok: false, error: "Auth required" });
        return;
      }
      (req as Request & { authSession?: ServerSessionRecord }).authSession = {
        sid: `sid-${uid}`,
        user: {
          userId: uid,
          username: uid,
          email: `${uid}@example.com`,
          displayName: uid,
          role: uid === "admin-1" ? "admin" : "member",
        },
        createdAtMs: Date.now(),
        expiresAtMs: Date.now() + 60_000,
      };
      next();
    },
    requireAdmin: (req: Request, res: Response, next: NextFunction) => {
      const sess = (req as Request & { authSession?: ServerSessionRecord }).authSession;
      if (sess?.user.role !== "admin") {
        res.status(403).json({ ok: false, error: "Admin required" });
        return;
      }
      next();
    },
    listActiveSessions: async () => [],
    revokeSession: async () => {},
    revokeOtherSessions: async () => 0,
    revokeUserSessions: async () => 0,
    setAuditHook: () => {},
  };

  registerAatRoutes(app, mockAuthGate, adapter);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    adapter.readCount = 0;
    adapter.writeCount = 0;
    const liveRes = await fetch(`${baseUrl}/api/v1/health/live`);
    assert.equal(liveRes.status, 200);
    const liveBody = (await liveRes.json()) as { liveTrading: boolean; executionMode: string };
    assert.equal(liveBody.liveTrading, false);
    assert.equal(liveBody.executionMode, "PAPER_SPOT_LONG_ONLY");
    assert.equal(adapter.readCount, 0, "Liveness probe must not hit storage");
    assert.equal(adapter.writeCount, 0, "Liveness probe must not write to storage");

    const spoofRes = await fetch(`${baseUrl}/api/v1/agent/status?accountId=user-other`, {
      headers: { "x-test-user": "user-a" },
    });
    assert.equal(spoofRes.status, 403);

    const badSettingsRes = await fetch(`${baseUrl}/api/v1/settings`, {
      method: "POST",
      headers: { "x-test-user": "user-a", "Content-Type": "application/json" },
      body: JSON.stringify({ liveTrading: true }),
    });
    assert.equal(badSettingsRes.status, 400);

    const badPageRes = await fetch(`${baseUrl}/api/v1/trades?limit=-5`, {
      headers: { "x-test-user": "user-a" },
    });
    assert.equal(badPageRes.status, 400);

    const unauthCycleRes = await fetch(`${baseUrl}/api/v1/jobs/run-cycle`, {
      method: "POST",
      headers: { Authorization: "Bearer wrong-token", "Content-Type": "application/json" },
      body: JSON.stringify({ idempotencyKey: "k-bad" }),
    });
    assert.equal(unauthCycleRes.status, 401);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("AuthAndSyncStore Firestore Resilience: missing master-env doc and 'No document to update' never trigger local-fallback", async () => {
  // 1. Env/config project & database resolution + private_key newline normalization
  const cfgDefault = resolveProjectConfigFromEnv({}, { projectId: "proj-a", firestoreDatabaseId: "db-named" });
  assert.deepEqual(cfgDefault, { projectId: "proj-a", databaseId: "db-named" });

  const cfgOverride = resolveProjectConfigFromEnv(
    { FIREBASE_PROJECT_ID: "proj-b", FIRESTORE_DATABASE_ID: "db-b" },
    { projectId: "proj-a", firestoreDatabaseId: "db-named" }
  );
  assert.deepEqual(cfgOverride, { projectId: "proj-b", databaseId: "db-b" });

  const cfgSameProjectNoDb = resolveProjectConfigFromEnv(
    { FIREBASE_PROJECT_ID: "proj-a" },
    { projectId: "proj-a", firestoreDatabaseId: "db-named" }
  );
  assert.deepEqual(cfgSameProjectNoDb, { projectId: "proj-a", databaseId: "db-named" });

  const parsedCred = parseServiceAccountJson('{"private_key":"line1\\\\nline2"}');
  assert.equal(parsedCred.private_key, "line1\nline2");

  // 2. recordUserLogin('master-env') skips .update() when doc does not exist, and
  //    'No document to update' errors inside runWithFallback preserve firestore mode.
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mr-fs-resilience-"));
  const storePath = path.join(tmpDir, "store.json");
  try {
    const store = new AuthAndSyncStore(storePath);
    let updateCalled = false;
    const mockDb = {
      collection() {
        return {
          doc() {
            return {
              async get(): Promise<{ exists: boolean; data: () => Record<string, unknown> | undefined }> {
                return { exists: false, data: () => undefined };
              },
              async set() {},
              async update() {
                updateCalled = true;
                throw new Error("5 NOT_FOUND: No document to update");
              },
              async delete() {},
              collection() {
                return {
                  doc() {
                    return {
                      async get() {
                        return { exists: false, data: () => undefined };
                      },
                      async set() {},
                      async delete() {},
                    };
                  },
                  async get() {
                    return { docs: [] };
                  },
                };
              },
            };
          },
          async get() {
            return { docs: [] };
          },
        };
      },
    };
    const internal = store as unknown as {
      db: typeof mockDb | null;
      backendMode: "firestore" | "local-fallback";
    };
    internal.db = mockDb;
    internal.backendMode = "firestore";

    await store.recordUserLogin("master-env");
    assert.equal(updateCalled, false, "recordUserLogin must skip .update() when appUsers/master-env is absent");
    assert.equal((await store.getStatus()).storageBackend, "firestore");

    // Simulate a direct .update() hitting 'No document to update' in runWithFallback
    await store.rejectLoginRequest("req_missing_123"); // getLoginRequest returns null cleanly
    const mockDbWithDoc = {
      ...mockDb,
      collection() {
        return {
          doc() {
            return {
              async get() {
                return { exists: true, data: () => ({ requestId: "req_1", completed: false, rejected: false }) };
              },
              async set() {},
              async update() {
                throw new Error("5 NOT_FOUND: No document to update");
              },
              async delete() {},
              collection() {
                return mockDb.collection().doc().collection();
              },
            };
          },
          async get() {
            return { docs: [] };
          },
        };
      },
    };
    internal.db = mockDbWithDoc;
    await store.completeLoginRequest("req_1");
    assert.equal((await store.getStatus()).storageBackend, "firestore", "'No document to update' must not trigger local-fallback");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Continuous 24/7 Background Scheduler on Render: defaults to master-env and executes in RAM with zero storage writes until flushed", async () => {
  const originalEnvScheduler = process.env.AAT_SCHEDULER_ACCOUNT_IDS;
  const originalEnvSingle = process.env.AAT_SINGLE_OWNER_ACCOUNT_ID;
  delete process.env.AAT_SCHEDULER_ACCOUNT_IDS;
  delete process.env.AAT_SINGLE_OWNER_ACCOUNT_ID;

  try {
    const adapter = new InMemoryPersistenceAdapter();
    const store = new AatStore(adapter);
    const service = new AatService(store);

    // 1. Verify default scheduler account is ["master-env"] for Render continuous learning
    const schedulerAccounts = service.getConfiguredSchedulerAccountIds();
    assert.deepEqual(schedulerAccounts, ["master-env"], "Default scheduler account on Render must be ['master-env']");

    // 2. Health wake ping must complete without any storage writes
    const writesBeforeWake = adapter.writeCount;
    service.wakeFromHealthPing(true);
    assert.equal(adapter.writeCount, writesBeforeWake, "Health wake ping must perform 0 storage writes");

    // 3. Autonomous cycle runs in server RAM (dirty = true) without immediate storage writes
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

    const writesBeforeCycle = adapter.writeCount;
    const cycleRes = await service.runAutonomousCycle("master-env", {
      trigger: "SCHEDULER",
      seriesOverride: [series],
      nowMs,
      flushImmediately: false,
    });

    assert.equal(cycleRes.ok, true, "Cycle must succeed");
    assert.equal(service.isDirty("master-env"), true, "Account must be marked dirty in RAM");
    assert.equal(adapter.writeCount, writesBeforeCycle, "RAM-first cycle must not write to storage immediately");

    // 4. Flushing dirty state writes to storage and resets dirty flag
    const flushedRes = await service.flushDirtyAccountsToStorage(true);
    assert.equal(flushedRes.flushedAccounts, 1, "Must flush the dirty account");
    assert.equal(service.isDirty("master-env"), false, "Account dirty flag must reset after flush");
    assert.ok(adapter.writeCount > writesBeforeCycle, "Flush must persist state to storage");

    // 5. Subsequent clean flush skips storage writes completely
    const writesAfterFlush = adapter.writeCount;
    const skippedRes = await service.flushDirtyAccountsToStorage(false);
    assert.equal(skippedRes.flushedAccounts, 0, "Clean flush must skip");
    assert.equal(adapter.writeCount, writesAfterFlush, "Skipped flush must not perform storage writes");
  } finally {
    if (originalEnvScheduler !== undefined) process.env.AAT_SCHEDULER_ACCOUNT_IDS = originalEnvScheduler;
    if (originalEnvSingle !== undefined) process.env.AAT_SINGLE_OWNER_ACCOUNT_ID = originalEnvSingle;
  }
});
