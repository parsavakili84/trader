/**
 * Protected ML/NN durable-persistence routes.
 *
 * All routes are behind `requireFullAuth`; mutations also run
 * `requireCsrfOrigin`. Writes go through a single `MlStore` (which reuses the
 * single `firebase-admin` app + local fallback owned by `AuthAndSyncStore`).
 *
 * Safety: single-flight busy lock + 5-min cooldown per owner+scope, payload
 * limits (max 250 sample rows/request, checkpoint <= 48 KB), and strict
 * schema validation via the pure-TS helpers in `src/quant/mlPipeline`.
 */

import type { Express, Request, Response } from "express";
import { sha256Hex } from "../authSecurity";
import { AuthAndSyncStore } from "../authStore";
import type { AuthMiddlewareBundle, ServerSessionRecord } from "../authRoutes";
import {
  trainMlPipeline,
  sanitizeMlCheckpoint,
  sanitizeMlSampleRow,
  verifyMlCheckpoint,
  type MlCheckpoint,
  type MlSampleRow,
} from "../../src/quant/mlPipeline";
import { MlStore, mlScopeKey, mlDayKey, type MlRunRecord } from "./mlStore";

const MAX_SAMPLE_ROWS_PER_REQUEST = 250;
const MAX_IMPORT_CHECKPOINT_BYTES = 48 * 1024;
const TRAIN_COOLDOWN_MS = 5 * 60_000;

let sharedMlStore: AuthAndSyncStore | null = null;
function getOrCreateMlStore(): AuthAndSyncStore {
  // One shared instance per process: the local-fallback file state is held in
  // the instance, so multiple instances would diverge.
  if (!sharedMlStore) sharedMlStore = new AuthAndSyncStore();
  return sharedMlStore;
}

/** Per-process single-flight + cooldown for ML training (owner+scope keyed). */
const mlBusy = new Set<string>();
const mlLastTrainAt = new Map<string, number>();

function getMlUserId(req: Request): string {
  const session = (req as Request & { authSession?: ServerSessionRecord }).authSession;
  // Same hashed-user-doc-id scheme as the cloud-sync routes (u_<sha256[0..40]>).
  return `u_${sha256Hex(session ? session.user.userId : "anonymous").slice(0, 40)}`;
}

function parseMlScope(req: Request): { symbol: string; tf: string } | null {
  const symbol = String(req.query.symbol || req.body?.symbol || "XAUUSD").toUpperCase().slice(0, 16);
  const tf = String(req.query.timeframe || req.body?.timeframe || "1h").toLowerCase().slice(0, 8);
  if (!/^[A-Z0-9]{3,16}$/.test(symbol)) return null;
  if (!/^[a-z0-9]{1,8}$/.test(tf)) return null;
  return { symbol, tf };
}

export function registerMlRoutes(app: Express, authGate: AuthMiddlewareBundle, sharedStore?: AuthAndSyncStore): MlStore {
  // Reuse a shared AuthAndSyncStore when provided (single in-memory fallback
  // copy + single firebase-admin app); otherwise memoize one per module.
  const store = sharedStore ?? getOrCreateMlStore();
  const ml = new MlStore(store);

  const busyKey = (owner: string, symbol: string, tf: string): string =>
    `${owner}::${mlScopeKey(symbol, tf)}`;

  /* ------------------------------- GET /api/ml/status ------------------------------ */

  app.get("/api/ml/status", authGate.requireFullAuth, async (req: Request, res: Response) => {
    const scope = parseMlScope(req);
    if (!scope) {
      res.status(400).json({ ok: false, error: "Invalid symbol or timeframe." });
      return;
    }
    const owner = getMlUserId(req);
    const [models, status, rows, runs] = await Promise.all([
      ml.loadModels(owner, scope.symbol, scope.tf),
      ml.backendStatus(),
      ml.readSampleRows(owner, scope.symbol, scope.tf),
      ml.readRuns(owner, scope.symbol, scope.tf),
    ]);
    res.json({
      ok: true,
      storageBackend: status.storageBackend,
      storageNotice: status.storageNotice,
      model: models.champion
        ? {
            status: models.champion.status,
            modelVersion: models.champion.modelVersion,
            symbol: models.champion.symbol,
            timeframe: models.champion.timeframe,
            sampleCount: models.champion.sampleCount,
            oosAccuracyPct: models.champion.oosMetrics.oosAccuracyPct,
            oosBrier: models.champion.oosMetrics.oosBrier,
            trainedThroughTs: models.champion.trainedThroughTs,
            updatedAt: models.champion.updatedAt,
            historyLen: models.history.length,
            rollbackTargets: models.history.map((h) => h.modelVersion),
          }
        : null,
      sampleCount: rows.length,
      lastRuns: runs.runs.slice(-5),
    });
  });

  /* ---------------------------- POST /api/ml/samples ----------------------------- */

  app.post(
    "/api/ml/samples",
    authGate.requireCsrfOrigin,
    authGate.requireFullAuth,
    async (req: Request, res: Response) => {
      const scope = parseMlScope(req);
      if (!scope) {
        res.status(400).json({ ok: false, error: "Invalid symbol or timeframe." });
        return;
      }
      const body = (req.body ?? {}) as Record<string, unknown>;
      const rawRows = Array.isArray(body.samples) ? body.samples.slice(0, MAX_SAMPLE_ROWS_PER_REQUEST) : [];
      const horizonBars = Math.max(2, Math.min(48, Math.round(Number(body.horizonBars) || 8)));
      const owner = getMlUserId(req);

      // Deterministic dedup: keep only rows that pass the pure-TS sanitizer.
      const clean: MlSampleRow[] = [];
      for (const raw of rawRows) {
        const row = sanitizeMlSampleRow(raw);
        if (row) clean.push(row);
      }
      if (clean.length === 0) {
        res.json({ ok: true, inserted: 0, totalDay: 0, accepted: 0, of: rawRows.length });
        return;
      }
      // All rows in one request share the same day bucket (label close time).
      const day = mlDayKey(clean[clean.length - 1].closeTs);
      const result = await ml.addSampleBatch(owner, scope.symbol, scope.tf, day, clean, horizonBars);
      res.json({
        ok: true,
        ...result,
        accepted: clean.length,
        of: rawRows.length,
      });
    }
  );

  /* ----------------------------- POST /api/ml/train ----------------------------- */

  app.post(
    "/api/ml/train",
    authGate.requireCsrfOrigin,
    authGate.requireFullAuth,
    async (req: Request, res: Response) => {
      const scope = parseMlScope(req);
      if (!scope) {
        res.status(400).json({ ok: false, error: "Invalid symbol or timeframe." });
        return;
      }
      const owner = getMlUserId(req);
      const key = busyKey(owner, scope.symbol, scope.tf);

      // Single-flight busy lock.
      if (mlBusy.has(key)) {
        res.status(409).json({ ok: false, code: "BUSY", error: "An ML training run is already in progress." });
        return;
      }
      // Cooldown between training runs.
      const last = mlLastTrainAt.get(key) ?? 0;
      if (Date.now() - last < TRAIN_COOLDOWN_MS) {
        res.status(429).json({
          ok: false,
          code: "COOLDOWN",
          error: `Please wait ${Math.ceil((TRAIN_COOLDOWN_MS - (Date.now() - last)) / 1000)}s before retraining.`,
        });
        return;
      }

      const body = (req.body ?? {}) as Record<string, unknown>;
      const horizonBars = Math.max(2, Math.min(48, Math.round(Number(body.horizonBars) || 8)));
      const seed = Math.abs(Math.round(Number(body.seed) || 42)) >>> 0;
      const maxEpochs = Math.max(40, Math.min(150, Math.round(Number(body.maxEpochs) || 100)));
      const frictionR = Number.isFinite(Number(body.frictionR)) ? Number(body.frictionR) : undefined;

      // Ingest any fresh samples supplied with this call (deduped daily).
      const inlineRows = Array.isArray(body.samples) ? body.samples.slice(0, MAX_SAMPLE_ROWS_PER_REQUEST) : [];
      const cleanInline: MlSampleRow[] = [];
      for (const raw of inlineRows) {
        const row = sanitizeMlSampleRow(raw);
        if (row) cleanInline.push(row);
      }
      if (cleanInline.length > 0) {
        await ml.addSampleBatch(owner, scope.symbol, scope.tf, mlDayKey(cleanInline[cleanInline.length - 1].closeTs), cleanInline, horizonBars);
      }

      mlBusy.add(key);
      mlLastTrainAt.set(key, Date.now());
      const startedAt = Date.now();
      try {
        const [allRows, status, prevModels] = await Promise.all([
          ml.readSampleRows(owner, scope.symbol, scope.tf),
          ml.backendStatus(),
          ml.loadModels(owner, scope.symbol, scope.tf),
        ]);

        const result = trainMlPipeline({
          rows: allRows,
          horizonBars,
          seed,
          maxEpochs,
          symbol: scope.symbol,
          timeframe: scope.tf,
          frictionR,
          champion: prevModels.champion,
        });
        const cp = result.checkpoint;
        const promoted = result.decision.promoted;

        if (promoted && cp.status !== "warmup") {
          await ml.saveChampion(owner, scope.symbol, scope.tf, cp);
        }

        const run: MlRunRecord = {
          ts: new Date().toISOString(),
          durationMs: Date.now() - startedAt,
          sampleCount: cp.sampleCount,
          champion: prevModels.champion
            ? {
                modelVersion: prevModels.champion.modelVersion,
                oosBrier: prevModels.champion.oosMetrics.oosBrier,
                oosAccuracyPct: prevModels.champion.oosMetrics.oosAccuracyPct,
                status: prevModels.champion.status,
              }
            : null,
          challenger: {
            modelVersion: cp.modelVersion,
            oosBrier: cp.oosMetrics.oosBrier,
            oosAccuracyPct: cp.oosMetrics.oosAccuracyPct,
            status: cp.status,
          },
          promoted,
          reason: result.decision.reason,
        };
        await ml.appendRun(owner, scope.symbol, scope.tf, run);

        res.json({
          ok: true,
          promoted,
          reason: result.decision.reason,
          statusBackend: status.storageBackend,
          sampleCount: cp.sampleCount,
          totalRowsFed: result.totalRows,
          oosAccuracyPct: cp.oosMetrics.oosAccuracyPct,
          oosBrier: cp.oosMetrics.oosBrier,
          modelVersion: cp.modelVersion,
          modelStatus: cp.status,
        });
      } catch (err) {
        res.status(500).json({
          ok: false,
          code: "TRAIN_FAILED",
          error: err instanceof Error ? err.message : "Training failed.",
        });
      } finally {
        mlBusy.delete(key);
      }
    }
  );

  /* ---------------------------- POST /api/ml/rollback ---------------------------- */

  app.post(
    "/api/ml/rollback",
    authGate.requireCsrfOrigin,
    authGate.requireFullAuth,
    async (req: Request, res: Response) => {
      const scope = parseMlScope(req);
      if (!scope) {
        res.status(400).json({ ok: false, error: "Invalid symbol or timeframe." });
        return;
      }
      const body = (req.body ?? {}) as Record<string, unknown>;
      const target = body.target === "newest" ? "newest" : Number(body.target);
      const owner = getMlUserId(req);
      const key = busyKey(owner, scope.symbol, scope.tf);
      if (mlBusy.has(key)) {
        res.status(409).json({ ok: false, code: "BUSY", error: "An ML operation is already in progress." });
        return;
      }
      mlBusy.add(key);
      try {
        const doc = await ml.rollback(owner, scope.symbol, scope.tf, Number.isFinite(target) ? target : "newest");
        res.json({
          ok: true,
          modelVersion: doc.champion?.modelVersion ?? null,
          modelStatus: doc.champion?.status ?? null,
          historyLen: doc.history.length,
        });
      } finally {
        mlBusy.delete(key);
      }
    }
  );

  /* ----------------------------- GET /api/ml/export ----------------------------- */

  app.get("/api/ml/export", authGate.requireFullAuth, async (req: Request, res: Response) => {
    const scope = parseMlScope(req);
    if (!scope) {
      res.status(400).json({ ok: false, error: "Invalid symbol or timeframe." });
      return;
    }
    const owner = getMlUserId(req);
    const doc = await ml.loadModels(owner, scope.symbol, scope.tf);
    const version = Number(req.query.version) || 0;
    const target: MlCheckpoint | null =
      version > 0
        ? doc.history.find((h) => h.modelVersion === version) ?? null
        : doc.champion;
    if (!target || !verifyMlCheckpoint(target)) {
      res.status(404).json({ ok: false, error: "No valid checkpoint found to export." });
      return;
    }
    res.json({ ok: true, checkpoint: target, modelVersion: target.modelVersion });
  });

  /* ---------------------------- POST /api/ml/import ---------------------------- */

  app.post(
    "/api/ml/import",
    authGate.requireCsrfOrigin,
    authGate.requireFullAuth,
    async (req: Request, res: Response) => {
      const scope = parseMlScope(req);
      if (!scope) {
        res.status(400).json({ ok: false, error: "Invalid symbol or timeframe." });
        return;
      }
      const owner = getMlUserId(req);
      const key = busyKey(owner, scope.symbol, scope.tf);
      if (mlBusy.has(key)) {
        res.status(409).json({ ok: false, code: "BUSY", error: "An ML operation is already in progress." });
        return;
      }

      // Payload limit: a raw checkpoint doc must stay under 48 KB.
      let raw: unknown;
      try {
        raw = JSON.parse(
          typeof req.body?.checkpoint === "string"
            ? (req.body.checkpoint as string)
            : JSON.stringify(req.body?.checkpoint ?? null)
        );
      } catch {
        res.status(400).json({ ok: false, error: "Invalid checkpoint payload." });
        return;
      }
      const payloadBytes = Buffer.byteLength(JSON.stringify(raw) || "null", "utf8");
      if (payloadBytes > MAX_IMPORT_CHECKPOINT_BYTES) {
        res.status(400).json({ ok: false, error: "Checkpoint exceeds the 48 KB import limit." });
        return;
      }

      // Strict schema + checksum + version validation (pure-TS helpers).
      const imported = MlStore.sanitizeImport(raw);
      if (!imported) {
        res.status(400).json({ ok: false, error: "Checkpoint failed schema / checksum validation." });
        return;
      }
      if (imported.status === "warmup") {
        res.status(400).json({ ok: false, error: "Refusing to install a WARMUP checkpoint as champion." });
        return;
      }

      mlBusy.add(key);
      try {
        // Bump the imported version past any existing history to keep ordering honest.
        const models = await ml.loadModels(owner, scope.symbol, scope.tf);
        const maxVersion = Math.max(
          models.champion?.modelVersion ?? 0,
          ...models.history.map((h) => h.modelVersion),
          0
        );
        const bumped = sanitizeMlCheckpoint({ ...imported, modelVersion: maxVersion + 1 }) ?? imported;
        const doc = await ml.saveChampion(owner, scope.symbol, scope.tf, bumped);
        res.json({
          ok: true,
          installed: true,
          modelVersion: doc.champion?.modelVersion ?? null,
          modelStatus: doc.champion?.status ?? null,
        });
      } finally {
        mlBusy.delete(key);
      }
    }
  );

  return ml;
}
