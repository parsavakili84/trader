/**
 * Protected Express API routes for the Autonomous Real-Market Trading Arena (`/api/sim-arena/*`).
 *
 * Security boundaries:
 * - All endpoints require `requireFullAuth` (authenticated user session cookie).
 * - All state-mutating POST routes additionally require `requireCsrfOrigin`.
 * - `/api/health` NEVER exposes arena positions, balances, or user data — it only wakes the scheduler.
 */

import type { Express, Request, Response } from "express";
import type { AuthMiddlewareBundle } from "../authRoutes";
import type { MlPersistenceAdapter } from "../ml/mlStore";
import type { ArenaConfig } from "../../src/quant/arenaTypes";
import type { ArenaAatEvaluator } from "../../src/quant/arenaEngine";
import { ArenaStore } from "./arenaStore";
import { ArenaService } from "./arenaService";

export function registerArenaRoutes(
  app: Express,
  authGate: AuthMiddlewareBundle,
  sharedStore: MlPersistenceAdapter,
  getAatEvaluator?: () => ArenaAatEvaluator
): ArenaService {
  const store = new ArenaStore(sharedStore);
  const service = new ArenaService(store, getAatEvaluator);
  service.startBackgroundBackupLoop();

  app.get("/api/sim-arena/state", authGate.requireFullAuth, async (_req: Request, res: Response) => {
    try {
      const state = await service.getStatePayload();
      res.json({ ok: true, state });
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
    async (_req: Request, res: Response) => {
      try {
        const result = await service.runTick({ source: "manual", force: true });
        if (result.busy) {
          res.status(409).json({ ok: false, error: "An arena tick is already running.", state: result.state });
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
    "/api/sim-arena/warm-start",
    authGate.requireCsrfOrigin,
    authGate.requireFullAuth,
    async (_req: Request, res: Response) => {
      try {
        const result = await service.runWarmStart();
        if (result.busy) {
          res.status(409).json({ ok: false, error: "Arena is busy — wait for the current tick to finish." });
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
    async (_req: Request, res: Response) => {
      try {
        const { state } = await service.evolveNow();
        res.json({ ok: true, state });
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
        const body = (req.body ?? {}) as Partial<ArenaConfig>;
        const { state } = await service.updateConfig(body);
        res.json({ ok: true, state });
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
        const keepBrains = Boolean(req.body?.keepBrains !== false);
        const { state } = await service.resetArena(keepBrains);
        res.json({ ok: true, state });
      } catch (err) {
        res.status(500).json({
          ok: false,
          error: err instanceof Error ? err.message : "Failed to reset arena.",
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
    async (_req: Request, res: Response) => {
      try {
        const result = await service.testAlerts();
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
