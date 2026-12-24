/**
 * Durable ML/NN persistence layer for Gold Market Radar.
 *
 * Reuses the SINGLE `firebase-admin` Firestore instance + the `.market-radar-store.json`
 * local fallback owned by `AuthAndSyncStore` — it never creates a second Admin app.
 *
 * Firestore layout (owner-scoped under the existing `users/{owner}` doc so the
 * current rules, which deny all client access, stay untouched):
 *   users/{owner}/ml_models/{SYM__tf}            → champion + up to 3 prior checkpoints
 *   users/{owner}/ml_sample_batches/{SYM__tf__YYYY-MM-DD} → daily deduped sample batch
 *   users/{owner}/ml_runs/{SYM__tf}             → capped ring buffer (last 30 runs)
 *
 * The public `GET /api/health` makes ZERO Firestore calls: the champion is
 * lazy-loaded into RAM on first read, and reads served from the RAM cache
 * are synchronous (no I/O).
 */

import {
  ML_FEATURE_DIM,
  ML_PIPELINE_SCHEMA_VERSION,
  sanitizeMlCheckpoint,
  sanitizeMlSampleRow,
  verifyMlCheckpoint,
  type MlCheckpoint,
  type MlSampleRow,
} from "../../src/quant/mlPipeline";
import { logger } from "../logger";

/** The slice of AuthAndSyncStore the ML store actually needs (owner sub-docs + status). */
export interface MlPersistenceAdapter {
  getUserSubDoc(userId: string, sub: string, docId: string): Promise<Record<string, unknown> | null>;
  setUserSubDoc(userId: string, sub: string, docId: string, data: Record<string, unknown>): Promise<void>;
  setUserSubDocsBatch?: (
    userId: string,
    subCollection: string,
    docs: Array<{ docId: string; data: Record<string, unknown> }>
  ) => Promise<void>;
  deleteUserSubDoc(userId: string, sub: string, docId: string): Promise<void>;
  listUserSubCollection(userId: string, sub: string): Promise<Array<{ id: string; data: Record<string, unknown> }>>;
  getStatus(): Promise<{ storageBackend: "turso" | "firestore" | "local-fallback"; storageNotice: string | null }>;
}

const MODELS_SUB = "ml_models";
const SAMPLES_SUB = "ml_sample_batches";
const RUNS_SUB = "ml_runs";

export const ML_CHECKPOINT_INTERVAL_MS = 30 * 60_000;

/** Max prior checkpoints kept for rollback (champion + 3 = 4 total, well under 1 MiB). */
export const ML_MAX_PRIOR_CHECKPOINTS = 3;
/** Capped ring buffer of training runs. */
export const ML_RUNS_RING_SIZE = 30;
/** Rolling retention for daily sample batches (days). */
export const ML_SAMPLE_BATCH_RETENTION_DAYS = 30;
/** Hard cap on rows stored in a single daily sample-batch doc (Firestore 1 MiB safe). */
export const ML_MAX_ROWS_PER_DAY_DOC = 500;

/** Scope key for a model/sample/run: `${SYM}__${tf}` (upper symbol, lower tf). */
export function mlScopeKey(symbol: string, tf: string): string {
  const sym = String(symbol || "XAUUSD").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 16) || "XAUUSD";
  const t = String(tf || "1h").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 8) || "1h";
  return `${sym}__${t}`;
}

/** UTC day key `YYYY-MM-DD` from an epoch-ms close timestamp. */
export function mlDayKey(closeTsMs: number): string {
  const d = new Date(Number.isFinite(closeTsMs) ? closeTsMs : Date.now());
  return d.toISOString().slice(0, 10);
}

export interface MlModelsDoc {
  symbol: string;
  timeframe: string;
  champion: MlCheckpoint | null;
  /** Oldest → newest; the most recent prior is the last element. */
  history: MlCheckpoint[];
  updatedAt: string;
}

export interface MlSampleBatchDoc {
  day: string;
  symbol: string;
  timeframe: string;
  horizonBars: number;
  /** Dedup-keyed rows: `key` → { key, closeTs, x, y, regime? }. */
  rows: Record<string, MlSampleRow>;
  count: number;
  updatedAt: string;
}

export interface MlRunRecord {
  ts: string;
  durationMs: number;
  sampleCount: number;
  champion: { modelVersion: number; oosBrier: number; oosAccuracyPct: number; status: string } | null;
  challenger: { modelVersion: number; oosBrier: number; oosAccuracyPct: number; status: string } | null;
  promoted: boolean;
  reason: string;
}

export interface MlRunsDoc {
  symbol: string;
  timeframe: string;
  runs: MlRunRecord[];
  updatedAt: string;
}

/** A loaded champion cached in RAM (no Firestore calls on subsequent reads). */
export interface MlChampionEntry {
  owner: string;
  scope: string;
  doc: MlModelsDoc;
  loadedAtMs: number;
  dirty: boolean;
}

interface MlSampleBatchEntry {
  owner: string;
  scope: string;
  docId: string;
  doc: MlSampleBatchDoc;
  dirty: boolean;
}

interface MlRunsEntry {
  owner: string;
  scope: string;
  doc: MlRunsDoc;
  dirty: boolean;
}

function normScopeDoc(raw: Record<string, unknown> | null, symbol: string, tf: string): MlModelsDoc {
  if (!raw) {
    return { symbol, timeframe: tf, champion: null, history: [], updatedAt: new Date().toISOString() };
  }
  const champion = sanitizeMlCheckpoint(raw.champion);
  const rawHistory = Array.isArray(raw.history) ? raw.history : [];
  const history: MlCheckpoint[] = [];
  for (const item of rawHistory) {
    const cp = sanitizeMlCheckpoint(item);
    // Only keep checkpoints whose checksum verifies — silently drop the rest.
    if (cp && verifyMlCheckpoint(cp)) history.push(cp);
  }
  return {
    symbol: String(raw.symbol || symbol).toUpperCase().slice(0, 16),
    timeframe: String(raw.timeframe || tf).slice(0, 8),
    champion: champion && verifyMlCheckpoint(champion) ? champion : null,
    history: history.slice(-ML_MAX_PRIOR_CHECKPOINTS),
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : new Date().toISOString(),
  };
}

export class MlStore {
  private readonly ramChampion = new Map<string, MlChampionEntry>();
  private readonly ramSampleBatches = new Map<string, MlSampleBatchEntry>();
  private readonly ramRuns = new Map<string, MlRunsEntry>();
  private readonly scopePruneCandidates = new Map<string, { owner: string; scope: string }>();
  private readonly inflight = new Map<string, Promise<unknown>>();
  private lastPruneAtMs = 0;
  private lastFlushAtMs = 0;

  constructor(private readonly store: MlPersistenceAdapter) {}

  async backendStatus() {
    return this.store.getStatus();
  }

  hasDirtyState(): boolean {
    for (const e of this.ramChampion.values()) if (e.dirty) return true;
    for (const e of this.ramSampleBatches.values()) if (e.dirty) return true;
    for (const e of this.ramRuns.values()) if (e.dirty) return true;
    return false;
  }

  getDirtyCount(): number {
    let count = 0;
    for (const e of this.ramChampion.values()) if (e.dirty) count++;
    for (const e of this.ramSampleBatches.values()) if (e.dirty) count++;
    for (const e of this.ramRuns.values()) if (e.dirty) count++;
    return count;
  }

  /** Synchronous RAM read of a champion (no Firestore). Null if not yet loaded. */
  getChampionCached(owner: string, symbol: string, tf: string): MlChampionEntry | null {
    const k = `${owner}::${mlScopeKey(symbol, tf)}`;
    const e = this.ramChampion.get(k);
    if (!e) return null;
    if (!e.dirty && Date.now() - e.loadedAtMs > 10 * 60_000) {
      // Stale clean entry after 10 min — refresh lazily on next await; never discard dirty RAM!
      return null;
    }
    return e;
  }

  /**
   * Loads the champion + history for a scope, single-flight, and caches it in RAM.
   * Rejects / drops any checkpoint that fails `verifyMlCheckpoint` (tamper or
   * corruption) and never overwrites a valid stored checkpoint from a bad load.
   */
  async loadModels(owner: string, symbol: string, tf: string, force = false): Promise<MlModelsDoc> {
    const scope = mlScopeKey(symbol, tf);
    const key = `${owner}::${scope}`;
    const existing = this.ramChampion.get(key);
    if (existing?.dirty) {
      // Never overwrite uncommitted RAM changes with stale storage state
      return existing.doc;
    }
    if (!force) {
      const cached = this.getChampionCached(owner, symbol, tf);
      if (cached) return cached.doc;
    }
    const run = this.inflight.get(key);
    if (run) return (await run) as MlModelsDoc;

    const task = (async () => {
      try {
        const raw = await this.store.getUserSubDoc(owner, MODELS_SUB, scope);
        const doc = normScopeDoc(raw, symbol, tf);
        this.ramChampion.set(key, { owner, scope, doc, loadedAtMs: Date.now(), dirty: false });
        return doc;
      } finally {
        this.inflight.delete(key);
      }
    })();
    this.inflight.set(key, task);
    return task;
  }

  /**
   * Installs a new champion in RAM (`dirty = true`), pushing the previous champion into `history`
   * (capped at `ML_MAX_PRIOR_CHECKPOINTS`). Persists to Firestore on checkpoint/manual flush/shutdown.
   */
  async saveChampion(owner: string, symbol: string, tf: string, next: MlCheckpoint): Promise<MlModelsDoc> {
    const scope = mlScopeKey(symbol, tf);
    if (!verifyMlCheckpoint(next)) throw new Error("Challenger checkpoint failed checksum verification.");
    const prev = await this.loadModels(owner, symbol, tf);
    const history = prev.champion ? [...prev.history, prev.champion] : [...prev.history];
    const doc: MlModelsDoc = {
      symbol: scope.split("__")[0],
      timeframe: scope.split("__")[1],
      champion: next,
      history: history.slice(-ML_MAX_PRIOR_CHECKPOINTS),
      updatedAt: new Date().toISOString(),
    };
    this.ramChampion.set(`${owner}::${scope}`, {
      owner,
      scope,
      doc,
      loadedAtMs: Date.now(),
      dirty: true,
    });
    logger.learnCycle("ML champion model updated", {
      owner,
      symbol: doc.symbol,
      timeframe: doc.timeframe,
      modelVersion: next.modelVersion,
      oosBrier: next.oosMetrics?.oosBrier,
      dirty: true,
    });
    return doc;
  }

  /** Rolls the champion back to a prior checkpoint from `history` (by index or modelVersion). */
  async rollback(owner: string, symbol: string, tf: string, target: number | "newest"): Promise<MlModelsDoc> {
    const cur = await this.loadModels(owner, symbol, tf);
    if (!cur.history.length) return cur;
    const pick =
      target === "newest"
        ? cur.history[cur.history.length - 1]
        : cur.history.find((h) => h.modelVersion === target) ?? cur.history[cur.history.length - 1];
    if (!(pick && verifyMlCheckpoint(pick))) return cur;
    const restored = sanitizeMlCheckpoint({ ...pick }) ?? pick;
    return this.saveChampion(owner, symbol, tf, restored);
  }

  /**
   * Merges new sample rows into the daily RAM batch (`dirty = true`) with deterministic dedup
   * (by `key`). Zero Firestore writes on sample ingestion — flushed via `flushDirtyToStorage`.
   */
  async addSampleBatch(
    owner: string,
    symbol: string,
    tf: string,
    day: string,
    rawRows: MlSampleRow[],
    horizonBars: number
  ): Promise<{ inserted: number; totalDay: number; prunedDays: number }> {
    const scope = mlScopeKey(symbol, tf);
    const docId = `${scope}__${day}`;
    const cacheKey = `${owner}::${docId}`;
    this.scopePruneCandidates.set(`${owner}::${scope}`, { owner, scope });

    let entry = this.ramSampleBatches.get(cacheKey);
    if (!entry) {
      const existingRaw = await this.store.getUserSubDoc(owner, SAMPLES_SUB, docId);
      const rows: Record<string, MlSampleRow> =
        existingRaw && typeof existingRaw.rows === "object" && existingRaw.rows
          ? { ...(existingRaw.rows as Record<string, MlSampleRow>) }
          : {};
      entry = {
        owner,
        scope,
        docId,
        dirty: false,
        doc: {
          day,
          symbol: scope.split("__")[0],
          timeframe: scope.split("__")[1],
          horizonBars,
          rows,
          count: Object.keys(rows).length,
          updatedAt: typeof existingRaw?.updatedAt === "string" ? existingRaw.updatedAt : new Date().toISOString(),
        },
      };
      this.ramSampleBatches.set(cacheKey, entry);
    }

    const rows = entry.doc.rows;
    let inserted = 0;
    let changed = false;
    for (const raw of rawRows) {
      const clean = sanitizeMlSampleRow(raw);
      if (!clean) continue;
      const prev = rows[clean.key];
      if (prev && prev.closeTs === clean.closeTs && prev.y === clean.y) continue;
      if (!rows[clean.key]) inserted++;
      rows[clean.key] = clean;
      changed = true;
    }

    const keys = Object.keys(rows);
    if (keys.length > ML_MAX_ROWS_PER_DAY_DOC) {
      keys.sort();
      for (let i = 0; i < keys.length - ML_MAX_ROWS_PER_DAY_DOC; i++) {
        delete rows[keys[i]];
        changed = true;
      }
    }

    if (changed) {
      entry.doc.count = Object.keys(rows).length;
      entry.doc.horizonBars = horizonBars;
      entry.doc.updatedAt = new Date().toISOString();
      entry.dirty = true;
      if (inserted > 0) {
        logger.learnCycle("ML sample batch ingested", {
          owner,
          symbol,
          tf,
          day,
          inserted,
          totalDay: entry.doc.count,
          dirty: true,
        });
      }
    }

    return { inserted, totalDay: entry.doc.count, prunedDays: 0 };
  }

  private async pruneSampleBatches(owner: string, scope: string): Promise<number> {
    const now = Date.now();
    const cutoff = new Date(now - ML_SAMPLE_BATCH_RETENTION_DAYS * 86_400_000).toISOString().slice(0, 10);
    const all = await this.store.listUserSubCollection(owner, SAMPLES_SUB);
    let pruned = 0;
    for (const item of all) {
      if (!item.id.startsWith(`${scope}__`)) continue;
      const day = item.id.slice(scope.length + 2);
      if (day && day < cutoff) {
        await this.store.deleteUserSubDoc(owner, SAMPLES_SUB, item.id);
        this.ramSampleBatches.delete(`${owner}::${item.id}`);
        pruned++;
      }
    }
    return pruned;
  }

  /** Loads every stored day for a scope + uncommitted RAM batches, deduped by key, as a flat row list. */
  async readSampleRows(owner: string, symbol: string, tf: string): Promise<MlSampleRow[]> {
    const scope = mlScopeKey(symbol, tf);
    const all = await this.store.listUserSubCollection(owner, SAMPLES_SUB);
    const byKey = new Map<string, MlSampleRow>();
    for (const item of all) {
      if (!item.id.startsWith(`${scope}__`)) continue;
      const rows = (item.data.rows as Record<string, MlSampleRow> | undefined) ?? {};
      for (const r of Object.values(rows)) byKey.set(r.key, r);
    }
    // Overlay RAM entries (including dirty uncommitted rows)
    const prefix = `${owner}::${scope}__`;
    for (const [k, entry] of this.ramSampleBatches.entries()) {
      if (!k.startsWith(prefix)) continue;
      for (const r of Object.values(entry.doc.rows)) byKey.set(r.key, r);
    }
    return [...byKey.values()];
  }

  /** Appends a training run to the capped ring buffer (last 30) in RAM (`dirty = true`). */
  async appendRun(owner: string, symbol: string, tf: string, run: MlRunRecord): Promise<MlRunsDoc> {
    const scope = mlScopeKey(symbol, tf);
    const cur = await this.readRuns(owner, symbol, tf);
    const runs = [...cur.runs, run].slice(-ML_RUNS_RING_SIZE);
    const doc: MlRunsDoc = {
      symbol: scope.split("__")[0],
      timeframe: scope.split("__")[1],
      runs,
      updatedAt: new Date().toISOString(),
    };
    this.ramRuns.set(`${owner}::${scope}`, {
      owner,
      scope,
      doc,
      dirty: true,
    });
    logger.learnCycle("ML training run recorded", {
      owner,
      symbol: doc.symbol,
      timeframe: doc.timeframe,
      promoted: run.promoted,
      durationMs: run.durationMs,
      sampleCount: run.sampleCount,
      dirty: true,
    });
    return doc;
  }

  async readRuns(owner: string, symbol: string, tf: string): Promise<MlRunsDoc> {
    const scope = mlScopeKey(symbol, tf);
    const cacheKey = `${owner}::${scope}`;
    const cached = this.ramRuns.get(cacheKey);
    if (cached) return cached.doc;

    const raw = await this.store.getUserSubDoc(owner, RUNS_SUB, scope);
    const runs = Array.isArray(raw?.runs) ? (raw!.runs as MlRunRecord[]) : [];
    const doc: MlRunsDoc = {
      symbol: scope.split("__")[0],
      timeframe: scope.split("__")[1],
      runs: runs.slice(-ML_RUNS_RING_SIZE),
      updatedAt: typeof raw?.updatedAt === "string" ? raw.updatedAt : new Date().toISOString(),
    };
    this.ramRuns.set(cacheKey, { owner, scope, doc, dirty: false });
    return doc;
  }

  /**
   * Flushes all dirty ML checkpoints, sample batches, and run logs to storage,
   * throttled to at most once per 30 minutes unless `force === true`.
   */
  async flushDirtyToStorage(force = false): Promise<{
    flushedDocs: number;
    skippedClean?: boolean;
    throttled?: boolean;
  }> {
    if (!this.hasDirtyState()) {
      return { flushedDocs: 0, skippedClean: true };
    }
    const nowMs = Date.now();
    if (!force && this.lastFlushAtMs > 0 && nowMs - this.lastFlushAtMs < ML_CHECKPOINT_INTERVAL_MS) {
      return { flushedDocs: 0, throttled: true };
    }

    const grouped = new Map<string, {
      owner: string;
      sub: string;
      docs: Array<{ docId: string; data: Record<string, unknown>; onSuccess: () => void }>;
    }>();

    const enqueue = (
      owner: string,
      sub: string,
      docId: string,
      data: Record<string, unknown>,
      onSuccess: () => void
    ) => {
      const gk = `${owner}::${sub}`;
      let bucket = grouped.get(gk);
      if (!bucket) {
        bucket = { owner, sub, docs: [] };
        grouped.set(gk, bucket);
      }
      bucket.docs.push({ docId, data, onSuccess });
    };

    for (const entry of this.ramChampion.values()) {
      if (!entry.dirty) continue;
      enqueue(
        entry.owner,
        MODELS_SUB,
        entry.scope,
        {
          symbol: entry.doc.symbol,
          timeframe: entry.doc.timeframe,
          champion: entry.doc.champion,
          history: entry.doc.history,
          updatedAt: entry.doc.updatedAt,
        },
        () => {
          entry.dirty = false;
        }
      );
    }

    for (const entry of this.ramSampleBatches.values()) {
      if (!entry.dirty) continue;
      enqueue(
        entry.owner,
        SAMPLES_SUB,
        entry.docId,
        {
          day: entry.doc.day,
          symbol: entry.doc.symbol,
          timeframe: entry.doc.timeframe,
          horizonBars: entry.doc.horizonBars,
          rows: entry.doc.rows,
          count: entry.doc.count,
          updatedAt: entry.doc.updatedAt,
        },
        () => {
          entry.dirty = false;
        }
      );
    }

    for (const entry of this.ramRuns.values()) {
      if (!entry.dirty) continue;
      enqueue(
        entry.owner,
        RUNS_SUB,
        entry.scope,
        {
          symbol: entry.doc.symbol,
          timeframe: entry.doc.timeframe,
          runs: entry.doc.runs,
          updatedAt: entry.doc.updatedAt,
        },
        () => {
          entry.dirty = false;
        }
      );
    }

    let flushedDocs = 0;
    for (const group of grouped.values()) {
      if (typeof this.store.setUserSubDocsBatch === "function") {
        await this.store.setUserSubDocsBatch(
          group.owner,
          group.sub,
          group.docs.map((d) => ({ docId: d.docId, data: d.data }))
        );
      } else {
        for (const d of group.docs) {
          await this.store.setUserSubDoc(group.owner, group.sub, d.docId, d.data);
        }
      }
      for (const d of group.docs) {
        d.onSuccess();
        flushedDocs++;
      }
    }

    if (nowMs - this.lastPruneAtMs >= 6 * 3600_000) {
      this.lastPruneAtMs = nowMs;
      for (const item of this.scopePruneCandidates.values()) {
        await this.pruneSampleBatches(item.owner, item.scope).catch(() => 0);
      }
    }

    this.lastFlushAtMs = nowMs;
    return { flushedDocs };
  }

  /** Validates a checkpoint document for import: finite, schema-version + checksum safe. */
  static sanitizeImport(raw: unknown): MlCheckpoint | null {
    const cp = sanitizeMlCheckpoint(raw);
    if (!cp) return null;
    if (!verifyMlCheckpoint(cp)) return null;
    if (cp.schemaVersion !== ML_PIPELINE_SCHEMA_VERSION) return null;
    // Enforce the exact feature dimension so a foreign/old checkpoint can't
    // be loaded against the current scaler shape.
    if (cp.featureNames.length !== ML_FEATURE_DIM) return null;
    return cp;
  }
}
