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

/** The slice of AuthAndSyncStore the ML store actually needs (owner sub-docs + status). */
export interface MlPersistenceAdapter {
  getUserSubDoc(userId: string, sub: string, docId: string): Promise<Record<string, unknown> | null>;
  setUserSubDoc(userId: string, sub: string, docId: string, data: Record<string, unknown>): Promise<void>;
  deleteUserSubDoc(userId: string, sub: string, docId: string): Promise<void>;
  listUserSubCollection(userId: string, sub: string): Promise<Array<{ id: string; data: Record<string, unknown> }>>;
  getStatus(): Promise<{ storageBackend: "firestore" | "local-fallback"; storageNotice: string | null }>;
}

const MODELS_SUB = "ml_models";
const SAMPLES_SUB = "ml_sample_batches";
const RUNS_SUB = "ml_runs";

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
  doc: MlModelsDoc;
  loadedAtMs: number;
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
  private readonly inflight = new Map<string, Promise<unknown>>();
  private lastPruneAtMs = 0;
  private lastBatchWriteAtMs = 0;

  constructor(private readonly store: MlPersistenceAdapter) {}

  async backendStatus() {
    return this.store.getStatus();
  }

  /** Synchronous RAM read of a champion (no Firestore). Null if not yet loaded. */
  getChampionCached(owner: string, symbol: string, tf: string): MlChampionEntry | null {
    const k = `${owner}::${mlScopeKey(symbol, tf)}`;
    const e = this.ramChampion.get(k);
    if (!e) return null;
    if (Date.now() - e.loadedAtMs > 10 * 60_000) {
      // Stale after 10 min — treat as cache miss so the next await refreshes.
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
    const key = `${owner}::${mlScopeKey(symbol, tf)}`;
    if (!force) {
      const cached = this.getChampionCached(owner, symbol, tf);
      if (cached) return cached.doc;
    }
    const run = this.inflight.get(key);
    if (run) return (await run) as MlModelsDoc;

    const task = (async () => {
      try {
        const scope = mlScopeKey(symbol, tf);
        const raw = await this.store.getUserSubDoc(owner, MODELS_SUB, scope);
        const doc = normScopeDoc(raw, symbol, tf);
        this.ramChampion.set(key, { doc, loadedAtMs: Date.now() });
        return doc;
      } finally {
        this.inflight.delete(key);
      }
    })();
    this.inflight.set(key, task);
    return task;
  }

  /**
   * Installs a new champion, pushing the previous champion into `history`
   * (capped at `ML_MAX_PRIOR_CHECKPOINTS`). Writes are idempotent per doc.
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
    await this.store.setUserSubDoc(owner, MODELS_SUB, scope, {
      symbol: doc.symbol,
      timeframe: doc.timeframe,
      champion: doc.champion,
      history: doc.history,
      updatedAt: doc.updatedAt,
    });
    this.ramChampion.set(`${owner}::${scope}`, { doc, loadedAtMs: Date.now() });
    return doc;
  }

  /** Rolls the champion back to a prior checkpoint from `history` (by index or modelVersion). */
  async rollback(owner: string, symbol: string, tf: string, target: number | "newest"): Promise<MlModelsDoc> {
    const scope = mlScopeKey(symbol, tf);
    const cur = await this.loadModels(owner, symbol, tf);
    if (!cur.history.length) return cur;
    const pick =
      target === "newest"
        ? cur.history[cur.history.length - 1]
        : cur.history.find((h) => h.modelVersion === target) ?? cur.history[cur.history.length - 1];
    if (!(pick && verifyMlCheckpoint(pick))) return cur;
    // The restored checkpoint becomes the champion again; its own checksum is
    // recomputed so the stored doc stays self-consistent.
    const restored = sanitizeMlCheckpoint({ ...pick }) ?? pick;
    return this.saveChampion(owner, symbol, tf, restored);
  }

  /**
   * Merges new sample rows into the daily batch doc with deterministic dedup
   * (by `key`) and rolling retention. Writes are debounced (250 ms) so a
   * burst of appends produces at most one Firestore write per window.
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
    const now = Date.now();
    const throttled = now - this.lastBatchWriteAtMs < 250;

    const docId = `${scope}__${day}`;
    const existingRaw = await this.store.getUserSubDoc(owner, SAMPLES_SUB, docId);
    const rows: Record<string, MlSampleRow> =
      existingRaw && typeof existingRaw.rows === "object" && existingRaw.rows
        ? (existingRaw.rows as Record<string, MlSampleRow>)
        : {};
    let inserted = 0;
    for (const raw of rawRows) {
      const clean = sanitizeMlSampleRow(raw);
      if (!clean) continue;
      const prev = rows[clean.key];
      if (prev && prev.closeTs === clean.closeTs && prev.y === clean.y) continue;
      if (!rows[clean.key]) inserted++;
      rows[clean.key] = clean;
    }
    // Cap the day doc so it stays well under Firestore's 1 MiB document limit.
    const keys = Object.keys(rows);
    if (keys.length > ML_MAX_ROWS_PER_DAY_DOC) {
      keys.sort();
      for (let i = 0; i < keys.length - ML_MAX_ROWS_PER_DAY_DOC; i++) delete rows[keys[i]];
    }

    const prunedDays = await this.pruneSampleBatches(owner, scope);

    if (!throttled || inserted > 0 || keys.length !== (existingRaw?.count ?? 0)) {
      const count = Object.keys(rows).length;
      await this.store.setUserSubDoc(owner, SAMPLES_SUB, docId, {
        day,
        symbol: scope.split("__")[0],
        timeframe: scope.split("__")[1],
        horizonBars,
        rows,
        count,
        updatedAt: new Date().toISOString(),
      } satisfies Record<string, unknown>);
      this.lastBatchWriteAtMs = now;
    }
    return { inserted, totalDay: Object.keys(rows).length, prunedDays };
  }

  /**
   * Lists all sample-batch days for a scope and deletes those older than the
   * rolling retention window (runs at most once every 6 h per process).
   */
  private async pruneSampleBatches(owner: string, scope: string): Promise<number> {
    const now = Date.now();
    if (now - this.lastPruneAtMs < 6 * 3600_000) return 0;
    this.lastPruneAtMs = now;
    const cutoff = new Date(now - ML_SAMPLE_BATCH_RETENTION_DAYS * 86_400_000).toISOString().slice(0, 10);
    const all = await this.store.listUserSubCollection(owner, SAMPLES_SUB);
    let pruned = 0;
    for (const item of all) {
      if (!item.id.startsWith(`${scope}__`)) continue;
      const day = item.id.slice(scope.length + 2);
      if (day && day < cutoff) {
        await this.store.deleteUserSubDoc(owner, SAMPLES_SUB, item.id);
        pruned++;
      }
    }
    return pruned;
  }

  /** Loads every stored day for a scope, deduped by key, as a flat row list. */
  async readSampleRows(owner: string, symbol: string, tf: string): Promise<MlSampleRow[]> {
    const scope = mlScopeKey(symbol, tf);
    const all = await this.store.listUserSubCollection(owner, SAMPLES_SUB);
    const byKey = new Map<string, MlSampleRow>();
    for (const item of all) {
      if (!item.id.startsWith(`${scope}__`)) continue;
      const rows = (item.data.rows as Record<string, MlSampleRow> | undefined) ?? {};
      for (const r of Object.values(rows)) byKey.set(r.key, r);
    }
    return [...byKey.values()];
  }

  /** Appends a training run to the capped ring buffer (last 30). */
  async appendRun(owner: string, symbol: string, tf: string, run: MlRunRecord): Promise<MlRunsDoc> {
    const scope = mlScopeKey(symbol, tf);
    const raw = await this.store.getUserSubDoc(owner, RUNS_SUB, scope);
    const runs: MlRunRecord[] = Array.isArray(raw?.runs) ? (raw!.runs as MlRunRecord[]) : [];
    runs.push(run);
    const capped = runs.slice(-ML_RUNS_RING_SIZE);
    const doc: MlRunsDoc = {
      symbol: scope.split("__")[0],
      timeframe: scope.split("__")[1],
      runs: capped,
      updatedAt: new Date().toISOString(),
    };
    await this.store.setUserSubDoc(owner, RUNS_SUB, scope, {
      symbol: doc.symbol,
      timeframe: doc.timeframe,
      runs: doc.runs,
      updatedAt: doc.updatedAt,
    });
    return doc;
  }

  async readRuns(owner: string, symbol: string, tf: string): Promise<MlRunsDoc> {
    const scope = mlScopeKey(symbol, tf);
    const raw = await this.store.getUserSubDoc(owner, RUNS_SUB, scope);
    const runs = Array.isArray(raw?.runs) ? (raw!.runs as MlRunRecord[]) : [];
    return {
      symbol: scope.split("__")[0],
      timeframe: scope.split("__")[1],
      runs: runs.slice(-ML_RUNS_RING_SIZE),
      updatedAt: typeof raw?.updatedAt === "string" ? raw.updatedAt : new Date().toISOString(),
    };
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
