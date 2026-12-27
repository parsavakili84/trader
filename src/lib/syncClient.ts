/**
 * Unified Server-Authenticated Cloud Sync Client (Zero Firebase Client SDK).
 * Routes AI model memory, training runs, preferences, audio chimes, chart drawings,
 * alert journal entries, and paper trades strictly through Express `/api/sync/*`
 * authenticated by the verified Direct Google OAuth 2.0 HttpOnly session cookie.
 */

import {
  normalizeMemorySymbol,
  normalizePersistedRlMemory,
  type PersistedRlMemory,
} from "../quant/deepRlModel";
import type { ChartDrawing } from "../quant/chartDrawings";
import { sanitizeAudioAlertConfig, type AudioAlertConfig } from "./audioAlerts";
import type { PaperTrade, PaperTradeStatus } from "../quant/paperAndRisk";
import type {
  HistoricalTrainingRunRecord,
  JournalEntry,
  NotificationSettings,
  UserConfig,
  WorkspaceTab,
} from "../quant/types";
import { apiFetch } from "./authApi";

export interface CloudUserPreferences {
  lang: "en" | "fa";
  watchlistPreset: UserConfig["watchlistPreset"];
  symbols: string[];
  primaryVenue: UserConfig["primaryVenue"];
  timeframeProfile: UserConfig["timeframeProfile"];
  scanIntervalSec: number;
  preferredMode: UserConfig["preferredMode"];
  wizardCompleted: boolean;
  auditorSpreadUsd: number;
  blackoutWindowMin: number;
  activeWorkspaceTab: WorkspaceTab;
  notifSettings: NotificationSettings;
}

const VALID_TABS: WorkspaceTab[] = ["overview", "aat", "fvg", "mirza", "arena", "ai_history", "smc_macro", "research"];
const VALID_PRESETS: UserConfig["watchlistPreset"][] = ["gold_focus", "crypto_majors", "custom"];
const VALID_PROFILES: UserConfig["timeframeProfile"][] = ["swing", "intraday", "position"];
const VALID_PAPER_STATUS = new Set<PaperTradeStatus>([
  "OPEN",
  "HIT_2R",
  "HIT_1_5R",
  "HIT_SL",
  "CLOSED_MANUAL",
]);

function normalizeTimeframeScope(timeframe: string): string {
  const clean = timeframe.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 8);
  return clean.length >= 2 ? clean : "1h";
}

function clampNum(v: unknown, min: number, max: number, fallback: number): number {
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function sanitizePreferences(raw: Partial<CloudUserPreferences>): CloudUserPreferences {
  const cleanSymbols = Array.isArray(raw.symbols)
    ? raw.symbols
        .map((s) => normalizeMemorySymbol(String(s)))
        .filter((s, idx, arr) => s.length >= 3 && s.length <= 16 && arr.indexOf(s) === idx)
        .slice(0, 12)
    : [];
  const symbols = cleanSymbols.length > 0 ? cleanSymbols : ["XAUUSD", "PAXGUSDT", "BTCUSDT"];
  const notif = raw.notifSettings;

  return {
    lang: raw.lang === "fa" ? "fa" : "en",
    watchlistPreset: VALID_PRESETS.includes(raw.watchlistPreset as UserConfig["watchlistPreset"])
      ? (raw.watchlistPreset as UserConfig["watchlistPreset"])
      : "gold_focus",
    symbols,
    primaryVenue: raw.primaryVenue === "bybit" ? "bybit" : "binance",
    timeframeProfile: VALID_PROFILES.includes(raw.timeframeProfile as UserConfig["timeframeProfile"])
      ? (raw.timeframeProfile as UserConfig["timeframeProfile"])
      : "swing",
    scanIntervalSec: Math.round(clampNum(raw.scanIntervalSec, 60, 86400, 300)),
    preferredMode: raw.preferredMode === "demo" ? "demo" : "live",
    wizardCompleted: Boolean(raw.wizardCompleted),
    auditorSpreadUsd: Math.round(clampNum(raw.auditorSpreadUsd, 0, 20, 0.35) * 100) / 100,
    blackoutWindowMin: Math.round(clampNum(raw.blackoutWindowMin, 5, 180, 45)),
    activeWorkspaceTab: VALID_TABS.includes(raw.activeWorkspaceTab as WorkspaceTab)
      ? (raw.activeWorkspaceTab as WorkspaceTab)
      : "overview",
    notifSettings: {
      minTier: notif?.minTier === "TIER_1_ONLY" ? "TIER_1_ONLY" : "TIER_1_AND_2",
      bearishReversalOverride:
        typeof notif?.bearishReversalOverride === "boolean" ? notif.bearishReversalOverride : true,
      sessionFilter: notif?.sessionFilter === "LONDON_NY_ONLY" ? "LONDON_NY_ONLY" : "ALL_HOURS",
      cooldownMinutes: Math.round(clampNum(notif?.cooldownMinutes, 1, 1440, 30)),
    },
  };
}

export async function loadCloudBootstrap(): Promise<{
  preferences: CloudUserPreferences | null;
  audioPreferences: AudioAlertConfig | null;
  journalEntries: JournalEntry[];
  paperTrades: PaperTrade[];
  storageBackend: "firestore" | "local-fallback";
}> {
  const res = await apiFetch("/api/sync/bootstrap", { method: "GET" });
  const data = (await res.json().catch(() => null)) as {
    ok?: boolean;
    preferences?: Partial<CloudUserPreferences> | null;
    audioPreferences?: unknown;
    journalEntries?: JournalEntry[];
    paperTrades?: PaperTrade[];
    storageBackend?: "firestore" | "local-fallback";
  } | null;

  if (!res.ok || !data?.ok) {
    throw new Error("Could not load synced workspace data.");
  }

  return {
    preferences: data.preferences ? sanitizePreferences(data.preferences) : null,
    audioPreferences: data.audioPreferences ? sanitizeAudioAlertConfig(data.audioPreferences) : null,
    journalEntries: Array.isArray(data.journalEntries) ? data.journalEntries : [],
    paperTrades: Array.isArray(data.paperTrades)
      ? data.paperTrades.filter((p) => p && typeof p === "object").map((p) => ({
          ...p,
          status: VALID_PAPER_STATUS.has(p.status) ? p.status : "OPEN",
        }))
      : [],
    storageBackend: data.storageBackend || "local-fallback",
  };
}

export async function saveCloudUserPreferences(prefs: CloudUserPreferences): Promise<void> {
  const res = await apiFetch("/api/sync/preferences", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(sanitizePreferences(prefs)),
  });
  if (!res.ok) throw new Error("Failed to save preferences.");
}

export async function saveCloudAudioPreferences(config: AudioAlertConfig): Promise<void> {
  const res = await apiFetch("/api/sync/audio-preferences", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(sanitizeAudioAlertConfig(config)),
  });
  if (!res.ok) throw new Error("Failed to save audio preferences.");
}

export async function loadCloudChartDrawings(
  symbol: string,
  timeframe: string
): Promise<ChartDrawing[] | null> {
  const scopeKey = `${normalizeMemorySymbol(symbol)}__${normalizeTimeframeScope(timeframe)}`;
  const res = await apiFetch(`/api/sync/chart-drawings/${encodeURIComponent(scopeKey)}`);
  const data = (await res.json().catch(() => null)) as {
    ok?: boolean;
    drawings?: ChartDrawing[] | null;
  } | null;
  if (!res.ok || !data?.ok) throw new Error("Failed to load drawings.");
  return Array.isArray(data.drawings) ? data.drawings : null;
}

export async function saveCloudChartDrawings(
  symbol: string,
  timeframe: string,
  drawings: ChartDrawing[]
): Promise<void> {
  const scopeKey = `${normalizeMemorySymbol(symbol)}__${normalizeTimeframeScope(timeframe)}`;
  const res = await apiFetch(`/api/sync/chart-drawings/${encodeURIComponent(scopeKey)}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ drawings: drawings.slice(0, 60) }),
  });
  if (!res.ok) throw new Error("Failed to save drawings.");
}

export async function saveCloudJournalEntries(
  entries: JournalEntry[],
  alreadySyncedSigs?: Map<string, string>
): Promise<number> {
  const toSend: JournalEntry[] = [];
  for (const entry of entries.slice(0, 20)) {
    const safeId = entry.id.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 128);
    const sig = `${entry.outcomeStatus}:${entry.netR ?? "n"}:${entry.mfeR ?? "n"}:${entry.maeR ?? "n"}`;
    if (alreadySyncedSigs?.get(safeId) === sig) continue;
    toSend.push(entry);
  }
  if (toSend.length === 0) return 0;

  const res = await apiFetch("/api/sync/journal-entries", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ entries: toSend }),
  });
  if (!res.ok) throw new Error("Failed to sync journal entries.");
  for (const entry of toSend) {
    const safeId = entry.id.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 128);
    alreadySyncedSigs?.set(
      safeId,
      `${entry.outcomeStatus}:${entry.netR ?? "n"}:${entry.mfeR ?? "n"}:${entry.maeR ?? "n"}`
    );
  }
  return toSend.length;
}

export async function saveCloudPaperTrades(
  trades: PaperTrade[],
  alreadySyncedSigs?: Map<string, string>
): Promise<number> {
  const toSend: PaperTrade[] = [];
  for (const t of trades.slice(0, 30)) {
    const safeId = t.id.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 128);
    const sig =
      t.status === "OPEN"
        ? `OPEN:${Math.round(t.unrealizedR * 4) / 4}`
        : `${t.status}:${t.realizedR ?? "n"}:${t.realizedUsd ?? "n"}:${t.closedAtUtc ?? "n"}`;
    if (alreadySyncedSigs?.get(safeId) === sig) continue;
    toSend.push(t);
  }
  if (toSend.length === 0) return 0;

  const res = await apiFetch("/api/sync/paper-trades", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ trades: toSend }),
  });
  if (!res.ok) throw new Error("Failed to sync paper trades.");
  for (const t of toSend) {
    const safeId = t.id.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 128);
    alreadySyncedSigs?.set(
      safeId,
      t.status === "OPEN"
        ? `OPEN:${Math.round(t.unrealizedR * 4) / 4}`
        : `${t.status}:${t.realizedR ?? "n"}:${t.realizedUsd ?? "n"}:${t.closedAtUtc ?? "n"}`
    );
  }
  return toSend.length;
}

export async function deleteCloudPaperTradesByIds(tradeIds: string[]): Promise<void> {
  const res = await apiFetch("/api/sync/paper-trades/delete", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ tradeIds }),
  });
  if (!res.ok) throw new Error("Failed to delete paper trades.");
}

export async function loadCloudModelMemory(symbol: string): Promise<PersistedRlMemory | null> {
  const safeSym = normalizeMemorySymbol(symbol);
  const res = await apiFetch(`/api/sync/ai-memory/${encodeURIComponent(safeSym)}`);
  const data = (await res.json().catch(() => null)) as {
    ok?: boolean;
    memory?: Record<string, unknown> | null;
  } | null;
  if (!res.ok || !data?.ok) throw new Error("Failed to load AI model memory.");
  return data.memory ? normalizePersistedRlMemory(data.memory, safeSym) : null;
}

export async function saveCloudModelMemory(
  symbol: string,
  memory: PersistedRlMemory
): Promise<void> {
  const safeSym = normalizeMemorySymbol(symbol);
  const clean = normalizePersistedRlMemory({ ...memory, symbol: safeSym }, safeSym);
  const res = await apiFetch(`/api/sync/ai-memory/${encodeURIComponent(safeSym)}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(clean),
  });
  if (!res.ok) throw new Error("Failed to save AI model memory.");
}

export async function deleteCloudModelMemory(symbol: string): Promise<void> {
  const safeSym = normalizeMemorySymbol(symbol);
  const res = await apiFetch(`/api/sync/ai-memory/${encodeURIComponent(safeSym)}`, {
    method: "DELETE",
  });
  if (!res.ok) throw new Error("Failed to delete AI model memory.");
}

export async function loadCloudTrainingRuns(
  symbol?: string
): Promise<HistoricalTrainingRunRecord[]> {
  const q = symbol ? `?symbol=${encodeURIComponent(normalizeMemorySymbol(symbol))}` : "";
  const res = await apiFetch(`/api/sync/training-runs${q}`);
  const data = (await res.json().catch(() => null)) as {
    ok?: boolean;
    runs?: HistoricalTrainingRunRecord[];
  } | null;
  if (!res.ok || !data?.ok) throw new Error("Failed to load training runs.");
  return Array.isArray(data.runs) ? data.runs : [];
}

export async function saveCloudTrainingRun(
  run: Omit<HistoricalTrainingRunRecord, "id" | "createdAtUtc" | "persistedToCloud">
): Promise<HistoricalTrainingRunRecord> {
  const res = await apiFetch("/api/sync/training-runs", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(run),
  });
  const data = (await res.json().catch(() => null)) as {
    ok?: boolean;
    run?: HistoricalTrainingRunRecord;
  } | null;
  if (!res.ok || !data?.ok || !data.run) throw new Error("Failed to save training run.");
  return data.run;
}

export async function clearCloudTrainingRuns(symbol: string): Promise<void> {
  const safeSym = normalizeMemorySymbol(symbol);
  const res = await apiFetch(`/api/sync/training-runs/${encodeURIComponent(safeSym)}`, {
    method: "DELETE",
  });
  if (!res.ok) throw new Error("Failed to clear training runs.");
}

export interface CheckpointStatusResponse {
  ok: boolean;
  status: {
    intervalMs: number;
    lastFlushAtUtc: string | null;
    isDirty: {
      ml: boolean;
      arena: boolean;
      aat: boolean;
    };
    dirtyCounts: {
      ml: number;
      aat: number;
    };
    writeGuard: {
      dayUtc: string;
      dailyWrites: number;
      dailyCheckpointWrites: number;
      dailyHardLimit: number;
      dailyCheckpointLimit: number;
      minuteWrites: number;
      minuteBurstLimit: number;
      throttledCount: number;
      cooldownUntilMs: number | null;
      lastWriteAtUtc: string | null;
    };
  };
  storageBackend: "firestore" | "local-fallback";
}

export async function fetchCheckpointStatus(): Promise<CheckpointStatusResponse> {
  const res = await apiFetch("/api/sync/checkpoint-status", { method: "GET" });
  const data = (await res.json().catch(() => null)) as CheckpointStatusResponse | null;
  if (!res.ok || !data?.ok) {
    throw new Error("Failed to fetch checkpoint status.");
  }
  return data;
}

export interface FlushAllResponse {
  ok: boolean;
  flushedAtUtc: string;
  userDocsWritten: number;
  serverFlush: {
    flushedAtUtc: string;
    reason: string;
    ml: { flushedDocs: number; skippedClean?: boolean; throttled?: boolean };
    arena: { flushed: boolean; skippedClean?: boolean; throttled?: boolean; error?: string };
    aat: { flushedAccounts: number; skippedClean?: boolean; throttled?: boolean; errors?: Record<string, string> };
  } | null;
  storageBackend: "firestore" | "local-fallback";
}

export async function flushAllToCloud(
  payload: import("./localSyncBuffer").ConsolidatedSyncPayload,
  opts?: { keepalive?: boolean; useBeacon?: boolean }
): Promise<FlushAllResponse> {
  const json = JSON.stringify(payload);

  if (opts?.useBeacon && typeof navigator !== "undefined" && typeof navigator.sendBeacon === "function") {
    const blob = new Blob([json], { type: "application/json" });
    const queued = navigator.sendBeacon("/api/sync/flush-all", blob);
    if (queued) {
      return {
        ok: true,
        flushedAtUtc: new Date().toISOString(),
        userDocsWritten: 0,
        serverFlush: null,
        storageBackend: "firestore",
      };
    }
  }

  const res = await apiFetch("/api/sync/flush-all", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: json,
    keepalive: opts?.keepalive ?? false,
  });

  const data = (await res.json().catch(() => null)) as FlushAllResponse | null;
  if (!res.ok || !data?.ok) {
    throw new Error("Failed to flush data to cloud.");
  }
  return data;
}
