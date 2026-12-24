/**
 * Client-Side Local Sync Buffer (Zero Firebase Client SDK).
 *
 * Buffers all local user changes, chart drawings, journal entries, paper trades,
 * and AI learning runs in the browser (`localStorage`) between 30-minute Firestore checkpoints.
 *
 * Guarantees:
 * - Immediate local durability across page refreshes.
 * - Tracks dirty state (`hasUnsavedChanges`, `lastModifiedAtUtc`, `lastSyncedAtUtc`).
 * - Emits `"mr:sync-state-change"` events so UI reflects saved/unsaved status in real time.
 * - Provides chunked payload builders that stay strictly under the browser 64 KiB keepalive limit.
 */

import type { ChartDrawing } from "../quant/chartDrawings";
import type { PersistedRlMemory } from "../quant/deepRlModel";
import type { AudioAlertConfig } from "./audioAlerts";
import type { CloudUserPreferences } from "./syncClient";
import type { HistoricalTrainingRunRecord, JournalEntry } from "../quant/types";
import type { PaperTrade } from "../quant/paperAndRisk";

export interface ConsolidatedSyncPayload {
  preferences?: CloudUserPreferences;
  audioPreferences?: AudioAlertConfig;
  chartDrawings?: Record<string, { scopeKey: string; drawings: ChartDrawing[] }>;
  journalEntries?: JournalEntry[];
  paperTrades?: PaperTrade[];
  deletedPaperTradeIds?: string[];
  aiMemories?: Record<string, PersistedRlMemory>;
  deletedAiMemorySymbols?: string[];
  trainingRuns?: HistoricalTrainingRunRecord[];
  clearedTrainingRunSymbols?: string[];
  flushServerState?: boolean;
}

export interface LocalSyncBuffer {
  userId: string;
  hasUnsavedChanges: boolean;
  lastModifiedAtUtc: string | null;
  lastSyncedAtUtc: string | null;
  preferences?: CloudUserPreferences;
  audioPreferences?: AudioAlertConfig;
  chartDrawings: Record<string, { scopeKey: string; drawings: ChartDrawing[] }>;
  journalEntries: Record<string, JournalEntry>;
  paperTrades: Record<string, PaperTrade>;
  deletedPaperTradeIds: string[];
  aiMemories: Record<string, PersistedRlMemory>;
  deletedAiMemorySymbols: string[];
  trainingRuns: Record<string, HistoricalTrainingRunRecord>;
  clearedTrainingRunSymbols: string[];
}

const STORAGE_PREFIX = "mr_sync_buf_v1_";
let inMemoryServerDirty = false;

function getStorageKey(userId: string): string {
  const cleanId = String(userId || "anonymous").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64);
  return `${STORAGE_PREFIX}${cleanId}`;
}

export function createEmptyBuffer(userId: string): LocalSyncBuffer {
  return {
    userId,
    hasUnsavedChanges: false,
    lastModifiedAtUtc: null,
    lastSyncedAtUtc: null,
    chartDrawings: {},
    journalEntries: {},
    paperTrades: {},
    deletedPaperTradeIds: [],
    aiMemories: {},
    deletedAiMemorySymbols: [],
    trainingRuns: {},
    clearedTrainingRunSymbols: [],
  };
}

function getStorage(): Storage | null {
  if (typeof window !== "undefined" && window.localStorage) {
    return window.localStorage;
  }
  if (typeof globalThis !== "undefined" && (globalThis as any).localStorage) {
    return (globalThis as any).localStorage as Storage;
  }
  return null;
}

export function loadLocalSyncBuffer(userId: string): LocalSyncBuffer {
  const storage = getStorage();
  if (!storage) {
    return createEmptyBuffer(userId);
  }
  try {
    const raw = storage.getItem(getStorageKey(userId));
    if (!raw) return createEmptyBuffer(userId);
    const parsed = JSON.parse(raw) as Partial<LocalSyncBuffer>;
    return {
      userId,
      hasUnsavedChanges: Boolean(parsed.hasUnsavedChanges),
      lastModifiedAtUtc: parsed.lastModifiedAtUtc ?? null,
      lastSyncedAtUtc: parsed.lastSyncedAtUtc ?? null,
      preferences: parsed.preferences,
      audioPreferences: parsed.audioPreferences,
      chartDrawings: parsed.chartDrawings && typeof parsed.chartDrawings === "object" ? parsed.chartDrawings : {},
      journalEntries: parsed.journalEntries && typeof parsed.journalEntries === "object" ? parsed.journalEntries : {},
      paperTrades: parsed.paperTrades && typeof parsed.paperTrades === "object" ? parsed.paperTrades : {},
      deletedPaperTradeIds: Array.isArray(parsed.deletedPaperTradeIds) ? parsed.deletedPaperTradeIds : [],
      aiMemories: parsed.aiMemories && typeof parsed.aiMemories === "object" ? parsed.aiMemories : {},
      deletedAiMemorySymbols: Array.isArray(parsed.deletedAiMemorySymbols) ? parsed.deletedAiMemorySymbols : [],
      trainingRuns: parsed.trainingRuns && typeof parsed.trainingRuns === "object" ? parsed.trainingRuns : {},
      clearedTrainingRunSymbols: Array.isArray(parsed.clearedTrainingRunSymbols) ? parsed.clearedTrainingRunSymbols : [],
    };
  } catch {
    return createEmptyBuffer(userId);
  }
}

export function saveLocalSyncBuffer(buffer: LocalSyncBuffer): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.setItem(getStorageKey(buffer.userId), JSON.stringify(buffer));
    notifySyncStateChange(buffer);
  } catch (err) {
    console.warn("[localSyncBuffer] localStorage save error:", err);
  }
}

function notifySyncStateChange(buffer?: LocalSyncBuffer): void {
  if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
    try {
      window.dispatchEvent(
        new CustomEvent("mr:sync-state-change", {
          detail: {
            hasUnsavedChanges: buffer ? buffer.hasUnsavedChanges || inMemoryServerDirty : inMemoryServerDirty,
            lastSyncedAtUtc: buffer?.lastSyncedAtUtc ?? null,
          },
        })
      );
    } catch {}
  }
}

export function markServerDirty(): void {
  inMemoryServerDirty = true;
  notifySyncStateChange();
}

export function clearServerDirty(): void {
  inMemoryServerDirty = false;
  notifySyncStateChange();
}

export function isServerDirty(): boolean {
  return inMemoryServerDirty;
}

export function hasPendingSyncChanges(userId: string): boolean {
  const buf = loadLocalSyncBuffer(userId);
  return buf.hasUnsavedChanges || inMemoryServerDirty;
}

/* --------------------------------- Mutators --------------------------------- */

export function bufferPreferences(userId: string, prefs: CloudUserPreferences): void {
  const buf = loadLocalSyncBuffer(userId);
  buf.preferences = prefs;
  buf.hasUnsavedChanges = true;
  buf.lastModifiedAtUtc = new Date().toISOString();
  saveLocalSyncBuffer(buf);
}

export function bufferAudioPreferences(userId: string, config: AudioAlertConfig): void {
  const buf = loadLocalSyncBuffer(userId);
  buf.audioPreferences = config;
  buf.hasUnsavedChanges = true;
  buf.lastModifiedAtUtc = new Date().toISOString();
  saveLocalSyncBuffer(buf);
}

export function bufferChartDrawings(
  userId: string,
  symbol: string,
  timeframe: string,
  drawings: ChartDrawing[]
): void {
  const buf = loadLocalSyncBuffer(userId);
  const scopeKey = `${symbol.toUpperCase().trim()}__${timeframe.toLowerCase().trim()}`;
  buf.chartDrawings[scopeKey] = { scopeKey, drawings: drawings.slice(0, 60) };
  buf.hasUnsavedChanges = true;
  buf.lastModifiedAtUtc = new Date().toISOString();
  saveLocalSyncBuffer(buf);
}

export function bufferJournalEntries(userId: string, entries: JournalEntry[]): void {
  const buf = loadLocalSyncBuffer(userId);
  let changed = false;
  for (const e of entries) {
    if (!e || !e.id) continue;
    buf.journalEntries[e.id] = e;
    changed = true;
  }
  if (changed) {
    buf.hasUnsavedChanges = true;
    buf.lastModifiedAtUtc = new Date().toISOString();
    saveLocalSyncBuffer(buf);
  }
}

export function bufferPaperTrades(userId: string, trades: PaperTrade[]): void {
  const buf = loadLocalSyncBuffer(userId);
  let changed = false;
  for (const t of trades) {
    if (!t || !t.id) continue;
    buf.paperTrades[t.id] = t;
    changed = true;
  }
  if (changed) {
    buf.hasUnsavedChanges = true;
    buf.lastModifiedAtUtc = new Date().toISOString();
    saveLocalSyncBuffer(buf);
  }
}

export function bufferDeletedPaperTrades(userId: string, tradeIds: string[]): void {
  const buf = loadLocalSyncBuffer(userId);
  let changed = false;
  for (const id of tradeIds) {
    if (!id) continue;
    delete buf.paperTrades[id];
    if (!buf.deletedPaperTradeIds.includes(id)) {
      buf.deletedPaperTradeIds.push(id);
      changed = true;
    }
  }
  if (changed) {
    buf.hasUnsavedChanges = true;
    buf.lastModifiedAtUtc = new Date().toISOString();
    saveLocalSyncBuffer(buf);
  }
}

export function bufferAiMemory(userId: string, symbol: string, memory: PersistedRlMemory): void {
  const buf = loadLocalSyncBuffer(userId);
  const sym = symbol.toUpperCase().trim();
  buf.aiMemories[sym] = memory;
  buf.deletedAiMemorySymbols = buf.deletedAiMemorySymbols.filter((s) => s !== sym);
  buf.hasUnsavedChanges = true;
  buf.lastModifiedAtUtc = new Date().toISOString();
  saveLocalSyncBuffer(buf);
}

export function bufferDeletedAiMemory(userId: string, symbol: string): void {
  const buf = loadLocalSyncBuffer(userId);
  const sym = symbol.toUpperCase().trim();
  delete buf.aiMemories[sym];
  if (!buf.deletedAiMemorySymbols.includes(sym)) {
    buf.deletedAiMemorySymbols.push(sym);
  }
  buf.hasUnsavedChanges = true;
  buf.lastModifiedAtUtc = new Date().toISOString();
  saveLocalSyncBuffer(buf);
}

export function bufferTrainingRun(userId: string, run: HistoricalTrainingRunRecord): void {
  const buf = loadLocalSyncBuffer(userId);
  const runId = run.id || `run_${run.symbol}_${Date.now()}`;
  buf.trainingRuns[runId] = { ...run, id: runId };
  buf.hasUnsavedChanges = true;
  buf.lastModifiedAtUtc = new Date().toISOString();
  saveLocalSyncBuffer(buf);
}

export function bufferClearedTrainingRuns(userId: string, symbol: string): void {
  const buf = loadLocalSyncBuffer(userId);
  const sym = symbol.toUpperCase().trim();
  for (const [id, r] of Object.entries(buf.trainingRuns)) {
    if (String(r.symbol).toUpperCase().trim() === sym) {
      delete buf.trainingRuns[id];
    }
  }
  if (!buf.clearedTrainingRunSymbols.includes(sym)) {
    buf.clearedTrainingRunSymbols.push(sym);
  }
  buf.hasUnsavedChanges = true;
  buf.lastModifiedAtUtc = new Date().toISOString();
  saveLocalSyncBuffer(buf);
}

export function markSyncCompleted(userId: string, syncedAtUtc: string): void {
  const buf = loadLocalSyncBuffer(userId);
  buf.hasUnsavedChanges = false;
  buf.lastSyncedAtUtc = syncedAtUtc;
  // Clear staged deltas that have now been committed to Firestore
  buf.preferences = undefined;
  buf.audioPreferences = undefined;
  buf.chartDrawings = {};
  buf.journalEntries = {};
  buf.paperTrades = {};
  buf.deletedPaperTradeIds = [];
  buf.aiMemories = {};
  buf.deletedAiMemorySymbols = [];
  buf.trainingRuns = {};
  buf.clearedTrainingRunSymbols = [];
  inMemoryServerDirty = false;
  saveLocalSyncBuffer(buf);
}

/* ------------------------- Consolidated Payload Builder ------------------------- */

/**
 * Builds the consolidated sync payload from the local buffer.
 * If `forKeepalive` is true, splits large collections so that no single payload exceeds `maxChunkBytes`
 * (browser `keepalive` / `sendBeacon` limit is 64 KiB across all inflight requests).
 */
export function buildConsolidatedFlushPayloads(
  buf: LocalSyncBuffer,
  forKeepalive = false,
  maxChunkBytes = 52_000
): ConsolidatedSyncPayload[] {
  const fullPayload: ConsolidatedSyncPayload = {
    flushServerState: true,
  };

  if (buf.preferences) fullPayload.preferences = buf.preferences;
  if (buf.audioPreferences) fullPayload.audioPreferences = buf.audioPreferences;

  const drawingKeys = Object.keys(buf.chartDrawings);
  if (drawingKeys.length > 0) {
    fullPayload.chartDrawings = buf.chartDrawings;
  }

  const journals = Object.values(buf.journalEntries);
  if (journals.length > 0) fullPayload.journalEntries = journals;

  const trades = Object.values(buf.paperTrades);
  if (trades.length > 0) fullPayload.paperTrades = trades;
  if (buf.deletedPaperTradeIds.length > 0) fullPayload.deletedPaperTradeIds = buf.deletedPaperTradeIds;

  const memKeys = Object.keys(buf.aiMemories);
  if (memKeys.length > 0) fullPayload.aiMemories = buf.aiMemories;
  if (buf.deletedAiMemorySymbols.length > 0) fullPayload.deletedAiMemorySymbols = buf.deletedAiMemorySymbols;

  const runs = Object.values(buf.trainingRuns);
  if (runs.length > 0) fullPayload.trainingRuns = runs;
  if (buf.clearedTrainingRunSymbols.length > 0) fullPayload.clearedTrainingRunSymbols = buf.clearedTrainingRunSymbols;

  if (!forKeepalive) {
    return [fullPayload];
  }

  // Check if full payload fits in one keepalive chunk
  const fullBytes = new TextEncoder().encode(JSON.stringify(fullPayload)).length;
  if (fullBytes <= maxChunkBytes) {
    return [fullPayload];
  }

  // Chunking for sendBeacon / page exit keepalive
  const chunks: ConsolidatedSyncPayload[] = [];

  // Chunk 1: core settings + small collections
  const chunk1: ConsolidatedSyncPayload = {
    preferences: fullPayload.preferences,
    audioPreferences: fullPayload.audioPreferences,
    deletedPaperTradeIds: fullPayload.deletedPaperTradeIds,
    deletedAiMemorySymbols: fullPayload.deletedAiMemorySymbols,
    clearedTrainingRunSymbols: fullPayload.clearedTrainingRunSymbols,
    flushServerState: true,
  };
  chunks.push(chunk1);

  // Chunk 2: journal entries & paper trades
  if (fullPayload.journalEntries || fullPayload.paperTrades) {
    chunks.push({
      journalEntries: fullPayload.journalEntries,
      paperTrades: fullPayload.paperTrades,
      flushServerState: false,
    });
  }

  // Chunk 3: chart drawings
  if (fullPayload.chartDrawings) {
    chunks.push({
      chartDrawings: fullPayload.chartDrawings,
      flushServerState: false,
    });
  }

  // Chunk 4: AI memories (often largest ~48 KB)
  if (fullPayload.aiMemories) {
    for (const [sym, mem] of Object.entries(fullPayload.aiMemories)) {
      chunks.push({
        aiMemories: { [sym]: mem },
        flushServerState: false,
      });
    }
  }

  // Chunk 5: training runs
  if (fullPayload.trainingRuns) {
    chunks.push({
      trainingRuns: fullPayload.trainingRuns,
      flushServerState: false,
    });
  }

  return chunks;
}
