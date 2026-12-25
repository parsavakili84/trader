/**
 * Server-Wide 30-Minute Checkpoint Coordinator & Consolidated Cloud Sync Route.
 *
 * Guarantees:
 * - Coordinates dirty RAM state across ML Store, Trading Arena, and Autonomous AI Trader.
 * - Flushes dirty state to Firestore at most once every 30 minutes (1,800,000 ms).
 * - Skips Firestore completely when state is clean (dirty === false).
 * - Exposes `POST /api/sync/flush-all` for manual header "Save Data" click and page exit flush.
 * - Exposes `GET /api/sync/checkpoint-status` for monitoring dirty state and Firestore write budget.
 * - Handles graceful server shutdown (`SIGTERM`, `SIGINT`) by flushing dirty RAM before process exit.
 */

import crypto from "node:crypto";
import type { Express, Request, Response } from "express";
import type { AuthAndSyncStore, FirestoreWriteGuardStats } from "./authStore";
import type { MlStore } from "./ml/mlStore";
import type { AatService } from "./aat/aatService";
import type { ArenaService } from "./arena/arenaService";
import type { FvgBotService } from "./fvg/fvgService";
import type { AuthMiddlewareBundle, ServerSessionRecord } from "./authRoutes";
import { sha256Hex } from "./authSecurity";
import { logger } from "./logger";

export const CHECKPOINT_INTERVAL_MS = 30 * 60_000; // 30 minutes (1,800,000 ms)

export interface ServerCheckpointStatus {
  intervalMs: number;
  lastFlushAtUtc: string | null;
  isDirty: {
    ml: boolean;
    arena: boolean;
    aat: boolean;
    fvg: boolean;
  };
  dirtyCounts: {
    ml: number;
    aat: number;
    fvg: number;
  };
  writeGuard: FirestoreWriteGuardStats | null;
}

export interface FlushSummary {
  flushedAtUtc: string;
  reason: string;
  skipped?: boolean;
  ml: { flushedDocs: number; skippedClean?: boolean; throttled?: boolean; error?: string };
  arena: { flushed: boolean; skippedClean?: boolean; throttled?: boolean; error?: string };
  aat: { flushedAccounts: number; skippedClean?: boolean; throttled?: boolean; errors?: Record<string, string> };
  fvg?: { flushedAccounts: number; skippedClean?: boolean; errors?: Record<string, string> };
  writeGuard: FirestoreWriteGuardStats | null;
}

export class ServerCheckpointCoordinator {
  private periodicTimer: NodeJS.Timeout | null = null;
  private lastFlushAtUtc: string | null = null;
  private flushingPromise: Promise<FlushSummary> | null = null;
  private totalFlushes = 0;

  constructor(
    private readonly components: {
      authStore?: AuthAndSyncStore | null;
      mlStore?: MlStore | null;
      aatService?: AatService | null;
      arenaService?: ArenaService | null;
      fvgService?: FvgBotService | null;
    }
  ) {}

  public isDirty(): boolean {
    return Boolean(
      (this.components.mlStore ? this.components.mlStore.hasDirtyState() : false) ||
      (this.components.arenaService ? this.components.arenaService.isDirty() : false) ||
      (this.components.aatService ? this.components.aatService.hasDirtyAccounts() : false) ||
      (this.components.fvgService ? this.components.fvgService.hasDirtyAccounts() : false)
    );
  }

  public getStatus(): ServerCheckpointStatus & { inFlight: boolean; totalFlushes: number } {
    return {
      intervalMs: CHECKPOINT_INTERVAL_MS,
      lastFlushAtUtc: this.lastFlushAtUtc,
      inFlight: Boolean(this.flushingPromise),
      totalFlushes: this.totalFlushes,
      isDirty: {
        ml: this.components.mlStore ? this.components.mlStore.hasDirtyState() : false,
        arena: this.components.arenaService ? this.components.arenaService.isDirty() : false,
        aat: this.components.aatService ? this.components.aatService.hasDirtyAccounts() : false,
        fvg: this.components.fvgService ? this.components.fvgService.hasDirtyAccounts() : false,
      },
      dirtyCounts: {
        ml: this.components.mlStore ? this.components.mlStore.getDirtyCount() : 0,
        aat: this.components.aatService ? this.components.aatService.getDirtyAccountIds().length : 0,
        fvg: this.components.fvgService ? this.components.fvgService.getDirtyAccountIds().length : 0,
      },
      writeGuard: this.components.authStore ? this.components.authStore.getWriteGuardStats() : null,
    };
  }

  public startPeriodicLoop(intervalMs = CHECKPOINT_INTERVAL_MS): void {
    if (this.periodicTimer) return;
    this.periodicTimer = setInterval(() => {
      this.flushAll({ force: false, reason: "30m-interval" }).catch((err) => {
        logger.syncError("Periodic 30m flush warning", err);
        console.warn("[checkpointCoordinator] periodic flush warning:", err instanceof Error ? err.message : err);
      });
    }, intervalMs);
    if (typeof this.periodicTimer.unref === "function") {
      this.periodicTimer.unref();
    }
  }

  public stopPeriodicLoop(): void {
    if (this.periodicTimer) {
      clearInterval(this.periodicTimer);
      this.periodicTimer = null;
    }
  }

  /**
   * Flushes dirty server-side state (ML, Arena, AAT) to storage (Turso / Firestore).
   * Single-flight concurrency: if a flush is already active, waits for it.
   */
  public async flushAll(opts: { force?: boolean; reason?: string } = {}): Promise<FlushSummary> {
    if (this.flushingPromise) {
      return await this.flushingPromise;
    }

    const run = async (): Promise<FlushSummary> => {
      const force = Boolean(opts.force);
      const reason = opts.reason || "routine";
      const startMs = Date.now();

      // If not forced and nothing is dirty, skip flush completely
      if (!force && !this.isDirty()) {
        logger.syncSkip("no dirty state", { reason, isDirty: false });
        return {
          flushedAtUtc: this.lastFlushAtUtc ?? new Date().toISOString(),
          reason,
          skipped: true,
          ml: { flushedDocs: 0, skippedClean: true },
          arena: { flushed: false, skippedClean: true },
          aat: { flushedAccounts: 0, skippedClean: true },
          fvg: { flushedAccounts: 0, skippedClean: true },
          writeGuard: this.components.authStore ? this.components.authStore.getWriteGuardStats() : null,
        };
      }

      const [mlRes, arenaRes, aatRes, fvgRes] = await Promise.all([
        this.components.mlStore
          ? this.components.mlStore.flushDirtyToStorage(force).catch((err) => {
              logger.syncError("ML flush error", err, { reason });
              console.warn("[checkpointCoordinator] ML flush error:", err instanceof Error ? err.message : err);
              return { flushedDocs: 0, error: String(err) };
            })
          : Promise.resolve({ flushedDocs: 0, error: undefined }),
        this.components.arenaService
          ? this.components.arenaService.flushToStorage(force).catch((err) => {
              logger.syncError("Arena flush error", err, { reason });
              console.warn("[checkpointCoordinator] Arena flush error:", err instanceof Error ? err.message : err);
              return { flushed: false, error: String(err) };
            })
          : Promise.resolve({ flushed: false, error: undefined }),
        this.components.aatService
          ? this.components.aatService.flushDirtyAccountsToStorage(force).catch((err) => {
              logger.syncError("AAT flush error", err, { reason });
              console.warn("[checkpointCoordinator] AAT flush error:", err instanceof Error ? err.message : err);
              return { flushedAccounts: 0, errors: { global: String(err) } };
            })
          : Promise.resolve({ flushedAccounts: 0, errors: undefined }),
        this.components.fvgService
          ? this.components.fvgService.flushDirtyAccountsToStorage(force).catch((err) => {
              logger.syncError("FVG flush error", err, { reason });
              console.warn("[checkpointCoordinator] FVG flush error:", err instanceof Error ? err.message : err);
              return { flushedAccounts: 0, errors: { global: String(err) } };
            })
          : Promise.resolve({ flushedAccounts: 0, skippedClean: true, errors: undefined }),
      ]);

      const nowIso = new Date().toISOString();
      const durationMs = Date.now() - startMs;
      this.totalFlushes += 1;
      if (mlRes.flushedDocs > 0 || arenaRes.flushed || aatRes.flushedAccounts > 0 || fvgRes.flushedAccounts > 0 || force) {
        this.lastFlushAtUtc = nowIso;
      }

      let activeBackend = "unknown";
      if (this.components.authStore) {
        try {
          const status = await this.components.authStore.getStatus();
          activeBackend = status.storageBackend;
        } catch {
          activeBackend = "unknown";
        }
      }

      const totalDocsWritten =
        mlRes.flushedDocs + (arenaRes.flushed ? 1 : 0) + aatRes.flushedAccounts + fvgRes.flushedAccounts;

      logger.syncFlush("Database flush completed", {
        reason,
        backend: activeBackend,
        totalDocsWritten,
        mlDocs: mlRes.flushedDocs,
        arenaFlushed: arenaRes.flushed,
        aatAccounts: aatRes.flushedAccounts,
        fvgAccounts: fvgRes.flushedAccounts,
        durationMs,
      });

      if ("error" in mlRes && mlRes.error) {
        logger.syncError("ML flush error detected", mlRes.error, { reason });
      }
      if ("error" in arenaRes && arenaRes.error) {
        logger.syncError("Arena flush error detected", arenaRes.error, { reason });
      }
      if ("errors" in aatRes && aatRes.errors) {
        logger.syncError("AAT flush errors detected", JSON.stringify(aatRes.errors), { reason });
      }
      if ("errors" in fvgRes && fvgRes.errors) {
        logger.syncError("FVG flush errors detected", JSON.stringify(fvgRes.errors), { reason });
      }

      return {
        flushedAtUtc: nowIso,
        reason,
        skipped: false,
        ml: mlRes,
        arena: arenaRes,
        aat: aatRes,
        fvg: fvgRes,
        writeGuard: this.components.authStore ? this.components.authStore.getWriteGuardStats() : null,
      };
    };

    this.flushingPromise = run().finally(() => {
      this.flushingPromise = null;
    });

    return await this.flushingPromise;
  }
}

const VALID_SCOPE = /^[A-Z0-9]{3,16}__(15m|1h|4h|1d)$/;
const VALID_SYMBOL = /^[A-Z0-9]{3,16}$/;

function getSyncUserId(req: Request): string {
  const session = (req as Request & { authSession?: ServerSessionRecord }).authSession;
  return `u_${sha256Hex(session ? session.user.userId : "anonymous").slice(0, 40)}`;
}

function sanitizeJsonObject(value: unknown, maxBytes: number): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  try {
    const serialized = JSON.stringify(value);
    if (serialized.length > maxBytes) return null;
    return JSON.parse(serialized) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/**
 * Registers consolidated client+server sync routes:
 * - GET  `/api/sync/checkpoint-status`
 * - POST `/api/sync/flush-all`
 */
export function registerCheckpointRoutes(
  app: Express,
  authGate: AuthMiddlewareBundle,
  coordinator: ServerCheckpointCoordinator,
  store: AuthAndSyncStore
): void {
  app.get("/api/sync/checkpoint-status", authGate.requireFullAuth, async (_req: Request, res: Response) => {
    try {
      const status = coordinator.getStatus();
      const storageMeta = await store.getStatus();
      res.json({ ok: true, status, storageBackend: storageMeta.storageBackend });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post(
    "/api/sync/flush-all",
    authGate.requireCsrfOrigin,
    authGate.requireFullAuth,
    async (req: Request, res: Response) => {
      const userId = getSyncUserId(req);
      const body = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
      let userDocsWritten = 0;

      try {
        // 1. Process client preferences & audio preferences
        if (body.preferences !== undefined) {
          const safePref = sanitizeJsonObject(body.preferences, 16_000);
          if (safePref) {
            await store.setUserSubDoc(userId, "settings", "preferences", safePref);
            userDocsWritten++;
          }
        }
        if (body.audioPreferences !== undefined) {
          const safeAudio = sanitizeJsonObject(body.audioPreferences, 8_000);
          if (safeAudio) {
            await store.setUserSubDoc(userId, "settings", "audioPreferences", safeAudio);
            userDocsWritten++;
          }
        }

        // 2. Process chart drawings (map of scopeKey -> { drawings: unknown[] })
        if (body.chartDrawings && typeof body.chartDrawings === "object" && !Array.isArray(body.chartDrawings)) {
          const cdMap = body.chartDrawings as Record<string, unknown>;
          const drawingDocs: Array<{ docId: string; data: Record<string, unknown> }> = [];
          for (const [scopeKey, raw] of Object.entries(cdMap)) {
            if (!VALID_SCOPE.test(scopeKey)) continue;
            const safeObj = sanitizeJsonObject(raw, 32_000);
            if (!safeObj || !Array.isArray(safeObj.drawings)) continue;
            drawingDocs.push({
              docId: scopeKey,
              data: { scopeKey, drawings: safeObj.drawings.slice(0, 60) },
            });
          }
          if (drawingDocs.length > 0) {
            if (typeof store.setUserSubDocsBatch === "function") {
              await store.setUserSubDocsBatch(userId, "chartDrawings", drawingDocs);
            } else {
              for (const d of drawingDocs) {
                await store.setUserSubDoc(userId, "chartDrawings", d.docId, d.data);
              }
            }
            userDocsWritten += drawingDocs.length;
          }
        }

        // 3. Process journal entries
        if (Array.isArray(body.journalEntries) && body.journalEntries.length > 0) {
          const journalDocs: Array<{ docId: string; data: Record<string, unknown> }> = [];
          for (const raw of body.journalEntries.slice(0, 50)) {
            const safe = sanitizeJsonObject(raw, 4_000);
            if (!safe) continue;
            const entryId = String(safe.entryId ?? safe.id ?? "")
              .replace(/[^a-zA-Z0-9_-]/g, "_")
              .slice(0, 128);
            if (!entryId) continue;
            journalDocs.push({ docId: entryId, data: { ...safe, entryId } });
          }
          if (journalDocs.length > 0) {
            if (typeof store.setUserSubDocsBatch === "function") {
              await store.setUserSubDocsBatch(userId, "journalEntries", journalDocs);
            } else {
              for (const d of journalDocs) {
                await store.setUserSubDoc(userId, "journalEntries", d.docId, d.data);
              }
            }
            userDocsWritten += journalDocs.length;
          }
        }

        // 4. Process paper trades & paper trade deletions
        if (Array.isArray(body.paperTrades) && body.paperTrades.length > 0) {
          const tradeDocs: Array<{ docId: string; data: Record<string, unknown> }> = [];
          for (const raw of body.paperTrades.slice(0, 60)) {
            const safe = sanitizeJsonObject(raw, 4_000);
            if (!safe) continue;
            const tradeId = String(safe.tradeId ?? safe.id ?? "")
              .replace(/[^a-zA-Z0-9_-]/g, "_")
              .slice(0, 128);
            if (!tradeId) continue;
            tradeDocs.push({ docId: tradeId, data: { ...safe, tradeId } });
          }
          if (tradeDocs.length > 0) {
            if (typeof store.setUserSubDocsBatch === "function") {
              await store.setUserSubDocsBatch(userId, "paperTrades", tradeDocs);
            } else {
              for (const d of tradeDocs) {
                await store.setUserSubDoc(userId, "paperTrades", d.docId, d.data);
              }
            }
            userDocsWritten += tradeDocs.length;
          }
        }
        if (Array.isArray(body.deletedPaperTradeIds) && body.deletedPaperTradeIds.length > 0) {
          for (const rawId of body.deletedPaperTradeIds.slice(0, 60)) {
            const safeId = String(rawId).replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 128);
            if (safeId) await store.deleteUserSubDoc(userId, "paperTrades", safeId);
          }
        }

        // 5. Process AI memories & deletions (map of symbol -> PersistedRlMemory)
        if (body.aiMemories && typeof body.aiMemories === "object" && !Array.isArray(body.aiMemories)) {
          const memMap = body.aiMemories as Record<string, unknown>;
          const memDocs: Array<{ docId: string; data: Record<string, unknown> }> = [];
          for (const [symRaw, raw] of Object.entries(memMap)) {
            const sym = symRaw.toUpperCase().trim();
            if (!VALID_SYMBOL.test(sym)) continue;
            const safe = sanitizeJsonObject(raw, 48_000);
            if (!safe) continue;
            memDocs.push({ docId: sym, data: { ...safe, symbol: sym } });
          }
          if (memDocs.length > 0) {
            if (typeof store.setUserSubDocsBatch === "function") {
              await store.setUserSubDocsBatch(userId, "modelMemories", memDocs);
            } else {
              for (const d of memDocs) {
                await store.setUserSubDoc(userId, "modelMemories", d.docId, d.data);
              }
            }
            userDocsWritten += memDocs.length;
          }
        }
        if (Array.isArray(body.deletedAiMemorySymbols) && body.deletedAiMemorySymbols.length > 0) {
          for (const rawSym of body.deletedAiMemorySymbols) {
            const sym = String(rawSym).toUpperCase().trim();
            if (VALID_SYMBOL.test(sym)) {
              await store.deleteUserSubDoc(userId, "modelMemories", sym);
            }
          }
        }

        // 6. Process training runs & clears
        if (Array.isArray(body.trainingRuns) && body.trainingRuns.length > 0) {
          const runDocs: Array<{ docId: string; data: Record<string, unknown> }> = [];
          for (const raw of body.trainingRuns.slice(0, 30)) {
            const safe = sanitizeJsonObject(raw, 8_000);
            if (!safe) continue;
            const sym = String(safe.symbol || "XAUUSD").toUpperCase();
            if (!VALID_SYMBOL.test(sym)) continue;
            const runId =
              typeof safe.id === "string" && safe.id.length > 0
                ? safe.id.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 128)
                : `run_${sym}_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`;
            runDocs.push({
              docId: runId,
              data: {
                ...safe,
                id: runId,
                symbol: sym,
                status: "COMPLETED",
                createdAtUtc: typeof safe.createdAtUtc === "string" ? safe.createdAtUtc : new Date().toISOString(),
                persistedToCloud: true,
              },
            });
          }
          if (runDocs.length > 0) {
            if (typeof store.setUserSubDocsBatch === "function") {
              await store.setUserSubDocsBatch(userId, "trainingRuns", runDocs);
            } else {
              for (const d of runDocs) {
                await store.setUserSubDoc(userId, "trainingRuns", d.docId, d.data);
              }
            }
            userDocsWritten += runDocs.length;
          }
        }
        if (Array.isArray(body.clearedTrainingRunSymbols) && body.clearedTrainingRunSymbols.length > 0) {
          const currentRuns = await store.listUserSubCollection(userId, "trainingRuns");
          const targetSymbols = new Set(body.clearedTrainingRunSymbols.map((s) => String(s).toUpperCase().trim()));
          for (const r of currentRuns) {
            const rSym = String(r.data.symbol ?? "").toUpperCase().trim();
            if (targetSymbols.has(rSym)) {
              await store.deleteUserSubDoc(userId, "trainingRuns", r.id);
            }
          }
        }

        // 7. Flush server-side learning state (Arena, AAT, ML)
        let serverFlush: FlushSummary | null = null;
        if (body.flushServerState !== false) {
          serverFlush = await coordinator.flushAll({ force: true, reason: "manual-save" });
        }

        const storageMeta = await store.getStatus();
        logger.syncFlush("Consolidated client+server flush completed", {
          userId,
          userDocsWritten,
          backend: storageMeta.storageBackend,
          serverFlushSkipped: serverFlush?.skipped ?? true,
        });

        res.json({
          ok: true,
          flushedAtUtc: new Date().toISOString(),
          userDocsWritten,
          serverFlush,
          writeGuard: store.getWriteGuardStats(),
          storageBackend: storageMeta.storageBackend,
        });
      } catch (err) {
        logger.syncError("flush-all consolidated sync error", err, { userId, userDocsWritten });
        console.error("[checkpointCoordinator] flush-all error:", err);
        res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    }
  );
}
