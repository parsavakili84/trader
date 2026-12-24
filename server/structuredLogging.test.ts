import test from "node:test";
import assert from "node:assert/strict";
import { logger } from "./logger";
import { AuthAndSyncStore } from "./authStore";

test("logger prefixes output with ISO timestamp and standardized tags", () => {
  const originalLog = console.log;
  const calls: string[] = [];
  console.log = (msg: unknown) => {
    calls.push(String(msg));
  };
  try {
    logger.boot("Test boot message", { port: 3000 });
    assert.equal(calls.length, 1);
    assert.match(
      calls[0],
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z \[boot\] Test boot message \{"port":3000\}$/
    );
  } finally {
    console.log = originalLog;
  }
});

test("logger formats storage, sync, scheduler, and health tags correctly", () => {
  const originalLog = console.log;
  const calls: string[] = [];
  console.log = (msg: unknown) => {
    calls.push(String(msg));
  };
  try {
    logger.storage("Turso connected", { backend: "turso" });
    logger.syncFlush("Flush done", { totalDocsWritten: 3 });
    logger.syncSkip("no dirty state", { reason: "periodic" });
    logger.schedulerInit("Scheduler active", { accounts: ["master-env"] });
    logger.health("ok", { uptimeSec: 100 });

    assert.equal(calls.length, 5);
    assert.ok(calls[0].includes("[storage] Turso connected"));
    assert.ok(calls[1].includes("[sync:flush] Flush done"));
    assert.ok(calls[2].includes("[sync:skip] no dirty state"));
    assert.ok(calls[3].includes("[scheduler:init] Scheduler active"));
    assert.ok(calls[4].includes("[health] ok"));
  } finally {
    console.log = originalLog;
  }
});

test("logger extracts error details with codes and stacks in error tags", () => {
  const originalError = console.error;
  const calls: string[] = [];
  console.error = (msg: unknown) => {
    calls.push(String(msg));
  };
  try {
    const customErr = new Error("Connection failed");
    (customErr as unknown as { code: string }).code = "ECONNREFUSED";

    logger.storageError("Storage init failed", customErr);
    logger.syncError("Sync write failed", customErr);
    logger.learnError("Learning loop error", customErr);
    logger.apiError("500 internal error", customErr);
    logger.fatal("Fatal process crash", customErr);

    assert.equal(calls.length, 5);
    assert.ok(calls[0].includes("[storage:error] Storage init failed"));
    assert.ok(calls[0].includes("ECONNREFUSED"));
    assert.ok(calls[1].includes("[sync:error] Sync write failed"));
    assert.ok(calls[2].includes("[learn:error] Learning loop error"));
    assert.ok(calls[3].includes("[api:error] 500 internal error"));
    assert.ok(calls[4].includes("[process:fatal] Fatal process crash"));
  } finally {
    console.error = originalError;
  }
});

test("logDiagnostics in AuthAndSyncStore logs environment presence strictly as booleans without leaking values", async () => {
  const originalLog = console.log;
  const calls: string[] = [];
  console.log = (msg: unknown) => {
    calls.push(String(msg));
  };
  try {
    const store = new AuthAndSyncStore();
    await store.logDiagnostics();

    const bootCall = calls.find((c) => c.includes("[boot] Storage & Runtime Diagnostics"));
    assert.ok(bootCall !== undefined, "bootCall must exist");
    const payload = JSON.parse(bootCall.split("[boot] Storage & Runtime Diagnostics ")[1]);

    assert.ok("backendMode" in payload);
    assert.ok("envConfigured" in payload);
    assert.equal(typeof payload.envConfigured.TURSO_DATABASE_URL, "boolean");
    assert.equal(typeof payload.envConfigured.TURSO_AUTH_TOKEN, "boolean");
    assert.equal(typeof payload.envConfigured.FIRESTORE_DATABASE_ID, "boolean");
    assert.equal(typeof payload.envConfigured.FIREBASE_PROJECT_ID, "boolean");
    // Ensure no secret strings or tokens are present in payload
    assert.ok(!JSON.stringify(payload).includes("ey"));
  } finally {
    console.log = originalLog;
  }
});
