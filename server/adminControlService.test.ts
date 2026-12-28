import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import express, { type NextFunction, type Request, type Response } from "express";
import { AuthAndSyncStore, type StoredSessionRecord } from "./authStore";
import {
  AdminControlService,
  createDefaultSiteAdminConfig,
  registerAdminControlRoutes,
} from "./adminControlService";

type AdminDeps = ConstructorParameters<typeof AdminControlService>[0];

function createMockDeps(store: AuthAndSyncStore): AdminDeps {
  return {
    store,
    authGate: {
      store,
      requireCsrfOrigin: (_req: Request, _res: Response, next: NextFunction) => next(),
      requireFullAuth: (req: Request, res: Response, next: NextFunction) => {
        const roleHeader = String(req.headers["x-test-role"] || "");
        if (roleHeader !== "admin" && roleHeader !== "member") {
          res.status(401).json({ ok: false, error: "Auth required" });
          return;
        }
        (req as Request & { authSession?: StoredSessionRecord }).authSession = {
          sid: `sid-${roleHeader}`,
          user: {
            userId: `${roleHeader}-1`,
            username: roleHeader,
            email: `${roleHeader}@example.com`,
            displayName: roleHeader,
            role: roleHeader,
          },
          createdAtMs: Date.now(),
          expiresAtMs: Date.now() + 60_000,
        };
        next();
      },
      requireAdmin: (req: Request, res: Response, next: NextFunction) => {
        const roleHeader = String(req.headers["x-test-role"] || "");
        if (roleHeader !== "admin") {
          res.status(403).json({ ok: false, error: "Admin required" });
          return;
        }
        (req as Request & { authSession?: StoredSessionRecord }).authSession = {
          sid: "sid-admin",
          user: {
            userId: "admin-1",
            username: "admin",
            email: "admin@example.com",
            displayName: "Admin",
            role: "admin",
          },
          createdAtMs: Date.now(),
          expiresAtMs: Date.now() + 60_000,
        };
        next();
      },
      listActiveSessions: async () => [],
      revokeSession: async () => {},
      revokeOtherSessions: async () => 0,
      revokeUserSessions: async () => 0,
      setAuditHook: () => {},
    },
    arenaService: {
      listProfilesOverview: async () => [],
      getStatePayload: async () => {
        throw new Error("not used");
      },
      runTick: async () => ({}),
      runAllProfilesTick: async () => ({}),
      runWarmStart: async () => ({}),
      evolveNow: async () => ({}),
      updateConfig: async () => ({}),
      resetArena: async () => ({}),
    } as unknown as AdminDeps["arenaService"],
    aatService: {
      getConfiguredSchedulerAccountIds: () => [],
      getDirtyAccountIds: () => [],
      getGlobalKillSwitchState: () => ({ engaged: false, reason: null, updatedAtUtc: null }),
    } as unknown as AdminDeps["aatService"],
    fvgService: {
      getConfiguredSchedulerAccountIds: () => [],
      getDirtyAccountIds: () => [],
    } as unknown as AdminDeps["fvgService"],
    marketBrainService: {
      listSpecialists: async () => ({
        summaries: [],
        busyScopes: [],
        storageBackend: "local-fallback",
      }),
    } as unknown as AdminDeps["marketBrainService"],
    checkpointCoordinator: {
      getStatus: () => ({
        intervalMs: 600_000,
        lastFlushAtUtc: null,
        inFlight: false,
        totalFlushes: 0,
        isDirty: { ml: false, arena: false, aat: false, fvg: false },
        dirtyCounts: { ml: 0, aat: 0, fvg: 0 },
      }),
      flushNow: async () => ({ ok: true }),
    } as unknown as AdminDeps["checkpointCoordinator"],
  };
}

test("AdminControlService: sanitizes site config, enforces module access levels, and persists across restarts", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "admin-ctrl-test-"));
  const storePath = path.join(tmpDir, "store.json");
  try {
    const store = new AuthAndSyncStore(storePath);
    const service = new AdminControlService(createMockDeps(store));

    const defaults = createDefaultSiteAdminConfig();
    assert.equal(defaults.modules.overview, "enabled");
    assert.equal(defaults.maintenance.enabled, false);
    assert.equal(defaults.email.categories.arena_alert, false);
    assert.equal(defaults.email.categories.fvg_signal, false);
    assert.equal(defaults.email.categories.admin_login_notice, false);
    assert.equal(defaults.notifications.emailAlertsEnabled, false);

    const updated = await service.updateSiteConfig(
      {
        ...defaults,
        branding: {
          ...defaults.branding,
          siteNameFa: "رادار اختصاصی",
          siteNameEn: "Custom Radar",
        },
        modules: {
          ...defaults.modules,
          arena: "admin_only",
          research: "disabled",
        },
        maintenance: {
          ...defaults.maintenance,
          enabled: true,
        },
        email: {
          ...defaults.email,
          categories: {
            ...defaults.email.categories,
            arena_alert: true,
          },
          templates: {
            ...defaults.email.templates,
            arena_alert: {
              ...defaults.email.templates.arena_alert,
              enabled: true,
            },
          },
        },
        notifications: {
          ...defaults.notifications,
          emailAlertsEnabled: true,
          defaultCooldownMinutes: 9999,
          fvgMinConfidencePct: 120,
        },
      },
      "master"
    );

    assert.equal(updated.branding.siteNameFa, "رادار اختصاصی");
    assert.equal(updated.modules.arena, "admin_only");
    assert.equal(updated.modules.research, "disabled");
    assert.equal(updated.notifications.defaultCooldownMinutes <= 240, true);
    assert.equal(updated.notifications.fvgMinConfidencePct <= 99, true);

    assert.equal(service.isModuleAccessible("arena", "admin"), true);
    assert.equal(service.isModuleAccessible("arena", "member"), false);
    assert.equal(service.isModuleAccessible("research", "admin"), false);
    assert.equal(service.isModuleAccessible("overview", "member"), true);

    await service.flushAdminDocs();

    // Verify persistence across fresh instance (including explicit admin opt-in for arena_alert)
    const store2 = new AuthAndSyncStore(storePath);
    const service2 = new AdminControlService(createMockDeps(store2));
    await service2.ensureHydrated();
    const reloaded = service2.getSiteConfigSync();
    assert.equal(reloaded.branding.siteNameEn, "Custom Radar");
    assert.equal(reloaded.maintenance.enabled, true);
    assert.equal(reloaded.modules.arena, "admin_only");
    assert.equal(reloaded.email.categories.arena_alert, true);
    assert.equal(reloaded.notifications.emailAlertsEnabled, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("AdminControlService HTTP routes: enforce admin RBAC, filter announcements by audience, and record audit logs", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "admin-ctrl-http-"));
  const storePath = path.join(tmpDir, "store.json");
  const store = new AuthAndSyncStore(storePath);
  const app = express();
  app.use(express.json());
  registerAdminControlRoutes(app, createMockDeps(store));

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // Non-admin member cannot access /api/admin/site-config -> 403
    const forbiddenRes = await fetch(`${baseUrl}/api/admin/site-config`, {
      headers: { "x-test-role": "member" },
    });
    assert.equal(forbiddenRes.status, 403);

    // Admin creates 2 announcements: one for all, one for admins only
    const ann1Res = await fetch(`${baseUrl}/api/admin/notifications`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-test-role": "admin" },
      body: JSON.stringify({
        titleFa: "اعلان همگانی",
        titleEn: "All Users Notice",
        bodyFa: "متن همگانی",
        bodyEn: "All body",
        severity: "info",
        audience: "all",
        pinned: true,
        active: true,
        pushToNotificationCenter: true,
        playSound: false,
      }),
    });
    assert.equal(ann1Res.status, 201);

    const ann2Res = await fetch(`${baseUrl}/api/admin/notifications`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-test-role": "admin" },
      body: JSON.stringify({
        titleFa: "فقط ادمین‌ها",
        titleEn: "Admins Only Notice",
        bodyFa: "متن ادمین",
        bodyEn: "Admin body",
        severity: "warning",
        audience: "admins",
        pinned: true,
        active: true,
        pushToNotificationCenter: true,
        playSound: false,
      }),
    });
    assert.equal(ann2Res.status, 201);

    // Member runtime-config sees only the "all" announcement and NO private email/security fields
    const memberRtRes = await fetch(`${baseUrl}/api/site/runtime-config`, {
      headers: { "x-test-role": "member" },
    });
    assert.equal(memberRtRes.status, 200);
    const memberRtBody = (await memberRtRes.json()) as {
      ok: boolean;
      runtime: Record<string, unknown> & { announcements: Array<{ titleEn: string }> };
    };
    assert.equal(memberRtBody.runtime.announcements.length, 1);
    assert.equal(memberRtBody.runtime.announcements[0]?.titleEn, "All Users Notice");
    assert.equal("email" in memberRtBody.runtime, false);
    assert.equal("security" in memberRtBody.runtime, false);

    // Admin runtime-config sees both announcements
    const adminRtRes = await fetch(`${baseUrl}/api/site/runtime-config`, {
      headers: { "x-test-role": "admin" },
    });
    assert.equal(adminRtRes.status, 200);
    const adminRtBody = (await adminRtRes.json()) as {
      ok: boolean;
      runtime: { announcements: Array<{ titleEn: string }> };
    };
    assert.equal(adminRtBody.runtime.announcements.length, 2);

    // Audit log recorded the 2 announcement creations
    const auditRes = await fetch(`${baseUrl}/api/admin/audit-logs`, {
      headers: { "x-test-role": "admin" },
    });
    assert.equal(auditRes.status, 200);
    const auditBody = (await auditRes.json()) as {
      ok: boolean;
      logs: Array<{ category: string; action: string }>;
    };
    assert.equal(auditBody.logs.length >= 2, true);
    assert.equal(auditBody.logs[0]?.category, "notifications");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
