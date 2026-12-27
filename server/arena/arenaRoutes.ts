/**
 * Protected Express API routes for the Multi-Profile Autonomous Real-Market Trading Arena (`/api/sim-arena/*`).
 *
 * Every profile (`gold`, `crypto`, `forex`) runs its own 7-bot TradingArenaEngine independently in parallel.
 */

import type { Express, Request, Response } from "express";
import type { AuthMiddlewareBundle } from "../authRoutes";
import type { MlPersistenceAdapter } from "../ml/mlStore";
import {
  normalizeArenaProfileId,
  type ArenaConfig,
  type ArenaProfileId,
} from "../../src/quant/arenaTypes";
import type { ArenaAatEvaluator } from "../../src/quant/arenaEngine";
import { ArenaStore } from "./arenaStore";
import { ArenaService } from "./arenaService";

function extractProfileId(req: Request): ArenaProfileId {
  const fromQuery = typeof req.query?.profile === "string" ? req.query.profile : undefined;
  const fromBody =
    req.body && typeof req.body === "object" && typeof (req.body as { profileId?: unknown }).profileId === "string"
      ? (req.body as { profileId: string }).profileId
      : undefined;
  return normalizeArenaProfileId(fromQuery ?? fromBody ?? "gold");
}

export function registerArenaRoutes(
  app: Express,
  authGate: AuthMiddlewareBundle,
  sharedStore: MlPersistenceAdapter,
  getAatEvaluator?: () => ArenaAatEvaluator
): ArenaService {
  const store = new ArenaStore(sharedStore);
  const service = new ArenaService(store, getAatEvaluator);
  service.startBackgroundBackupLoop();

  app.get("/api/sim-arena/profiles", authGate.requireFullAuth, async (_req: Request, res: Response) => {
    try {
      const profiles = await service.listProfilesOverview();
      res.json({ ok: true, profiles });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : "Failed to list arena profiles.",
      });
    }
  });

  app.get("/api/sim-arena/state", authGate.requireFullAuth, async (req: Request, res: Response) => {
    try {
      const profileId = extractProfileId(req);
      const state = await service.getStatePayload(profileId);
      res.json({ ok: true, profileId, state });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : "Failed to load arena state.",
      });
    }
  });

  app.post(
    "/api/sim-arena/tick",
    authGate.requireCsrfOrigin,
    authGate.requireFullAuth,
    async (req: Request, res: Response) => {
      try {
        const profileId = extractProfileId(req);
        const result = await service.runTick({ source: "manual", force: true, profileId });
        if (result.busy) {
          res.status(409).json({ ok: false, error: "An arena tick is already running for this profile.", state: result.state });
          return;
        }
        res.json(result);
      } catch (err) {
        res.status(500).json({
          ok: false,
          error: err instanceof Error ? err.message : "Arena tick failed.",
        });
      }
    }
  );

  app.post(
    "/api/sim-arena/tick-all",
    authGate.requireCsrfOrigin,
    authGate.requireFullAuth,
    async (req: Request, res: Response) => {
      try {
        const activeProfileId = extractProfileId(req);
        const result = await service.runAllProfilesTick({
          source: "manual",
          force: true,
          activeProfileId,
        });
        res.json(result);
      } catch (err) {
        res.status(500).json({
          ok: false,
          error: err instanceof Error ? err.message : "Parallel multi-profile tick failed.",
        });
      }
    }
  );

  app.post(
    "/api/sim-arena/warm-start",
    authGate.requireCsrfOrigin,
    authGate.requireFullAuth,
    async (req: Request, res: Response) => {
      try {
        const profileId = extractProfileId(req);
        const result = await service.runWarmStart(profileId);
        if (result.busy) {
          res.status(409).json({ ok: false, error: "Profile is busy — wait for the current tick to finish." });
          return;
        }
        res.json(result);
      } catch (err) {
        res.status(500).json({
          ok: false,
          error: err instanceof Error ? err.message : "Real-history warm-start failed.",
        });
      }
    }
  );

  app.post(
    "/api/sim-arena/evolve",
    authGate.requireCsrfOrigin,
    authGate.requireFullAuth,
    async (req: Request, res: Response) => {
      try {
        const profileId = extractProfileId(req);
        const { state } = await service.evolveNow(profileId);
        res.json({ ok: true, profileId, state });
      } catch (err) {
        res.status(500).json({
          ok: false,
          error: err instanceof Error ? err.message : "Generation evolution failed.",
        });
      }
    }
  );

  app.post(
    "/api/sim-arena/config",
    authGate.requireCsrfOrigin,
    authGate.requireFullAuth,
    async (req: Request, res: Response) => {
      try {
        const profileId = extractProfileId(req);
        const body = (req.body ?? {}) as Partial<ArenaConfig> & { profileId?: ArenaProfileId };
        const { profileId: _ignored, ...configPatch } = body;
        const { state } = await service.updateConfig(configPatch, profileId);
        res.json({ ok: true, profileId, state });
      } catch (err) {
        res.status(400).json({
          ok: false,
          error: err instanceof Error ? err.message : "Invalid arena configuration.",
        });
      }
    }
  );

  app.post(
    "/api/sim-arena/reset",
    authGate.requireCsrfOrigin,
    authGate.requireFullAuth,
    async (req: Request, res: Response) => {
      try {
        const profileId = extractProfileId(req);
        const keepBrains = Boolean(req.body?.keepBrains !== false);
        const { state } = await service.resetArena(keepBrains, profileId);
        res.json({ ok: true, profileId, state });
      } catch (err) {
        res.status(500).json({
          ok: false,
          error: err instanceof Error ? err.message : "Failed to reset arena profile.",
        });
      }
    }
  );

  app.get(
    "/api/sim-arena/alerts/status",
    authGate.requireFullAuth,
    (_req: Request, res: Response) => {
      res.json({ ok: true, status: service.getAlertsStatus() });
    }
  );

  app.post(
    "/api/sim-arena/alerts/test",
    authGate.requireCsrfOrigin,
    authGate.requireFullAuth,
    async (req: Request, res: Response) => {
      try {
        const profileId = extractProfileId(req);
        const result = await service.testAlerts(profileId);
        res.json({ ok: true, result });
      } catch (err) {
        res.status(500).json({
          ok: false,
          error: err instanceof Error ? err.message : "Failed to send test alert.",
        });
      }
    }
  );

  return service;
}
